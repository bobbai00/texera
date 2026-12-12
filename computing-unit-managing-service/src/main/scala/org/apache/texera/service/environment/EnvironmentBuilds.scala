/*
 * Licensed to the Apache Software Foundation (ASF) under one
 * or more contributor license agreements.  See the NOTICE file
 * distributed with this work for additional information
 * regarding copyright ownership.  The ASF licenses this file
 * to you under the Apache License, Version 2.0 (the
 * "License"); you may not use this file except in compliance
 * with the License.  You may obtain a copy of the License at
 *
 *   http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing,
 * software distributed under the License is distributed on an
 * "AS IS" BASIS, WITHOUT WARRANTIES OR CONDITIONS OF ANY
 * KIND, either express or implied.  See the License for the
 * specific language governing permissions and limitations
 * under the License.
 */

package org.apache.texera.service.environment

import com.typesafe.scalalogging.LazyLogging
import org.apache.texera.amber.core.workflow.EnvironmentBuildManifest
import org.apache.texera.common.python.PythonRuntime
import org.apache.texera.dao.SqlServer
import org.apache.texera.dao.jooq.generated.Tables.{ENVIRONMENT_BUILD, ENVIRONMENT_VERSION}
import org.apache.texera.dao.jooq.generated.enums.{
  EnvironmentBuildStatusEnum,
  EnvironmentHardwareEnum
}
import org.apache.texera.dao.jooq.generated.tables.records.EnvironmentBuildRecord
import org.jooq.DSLContext
import org.jooq.impl.DSL

import java.sql.Timestamp
import java.time.{Duration, Instant}
import scala.jdk.CollectionConverters._
import scala.util.control.NonFatal

/** Signs the links a builder reads the builds under its build with, and writes its build with. */
trait BuildLinks {
  def read(buildKey: String): String
  def write(buildKey: String): String
}

/**
  * Writes what came of a build beside its archive ([[EnvironmentBuildManifest]]), where a
  * computing unit that waits for the build reads it: units read no database.
  */
trait BuildManifests {
  def write(buildKey: String, manifest: EnvironmentBuildManifest): Unit
}

/**
  * Makes the builds the catalog asks for (environment_build), one round at a time:
  *
  *  1. each build that is being made is looked at where it runs: one that succeeded is READY,
  *     with what it holds; one that failed is FAILED, with why; one its builder lost is started
  *     again, up to `attempts` times in all; one that runs past `timeout` is stopped and failed.
  *     What came of a build is written beside its archive first, for the units that wait for it,
  *     and a build whose manifest cannot be written is looked at again in the next round;
  *  2. a build that waits on a build that failed fails too, as it cannot be made;
  *  3. builds of this runtime and processor that wait, and whose base is READY, are started,
  *     oldest first, while fewer than `maxRunning` are being made.
  *
  * The rows are the state: any manager of this Texera may take a round, and a manager that
  * restarts picks up where the rounds left off. Starting is serialized by an advisory lock, so
  * managers that start at once count the same builds.
  */
class EnvironmentBuilds(
    runner: BuildRunner,
    links: BuildLinks,
    manifests: BuildManifests,
    settings: EnvironmentBuilds.Settings,
    context: () => DSLContext = () => SqlServer.getInstance().createDSLContext(),
    clock: () => Instant = () => Instant.now()
) extends LazyLogging {
  import EnvironmentBuilds._

  private val B = ENVIRONMENT_BUILD
  private val Under = ENVIRONMENT_BUILD.as("under")
  private val V = ENVIRONMENT_VERSION

  // Starting is held back for a while after the builder could not be reached.
  @volatile private var startsResumeAt: Instant = Instant.EPOCH

  /** One round: record what was made, fail what now cannot be, start what can be. */
  def tick(): Unit = {
    watch()
    failAboveFailed()
    if (!clock().isBefore(startsResumeAt)) {
      val claimed = claim()
      // Once the builder cannot be reached, the others wait too, untried.
      val refused = claimed.indexWhere(build => !start(build))
      if (refused >= 0) claimed.drop(refused + 1).foreach(putBack)
    }
  }

  /** Fails the builds that wait on a build that failed, and those that wait on them. */
  private[environment] def failAboveFailed(): Int = {
    val ctx = context()
    Iterator
      .continually(
        ctx
          .update(B)
          .set(B.STATUS, EnvironmentBuildStatusEnum.FAILED)
          .set(B.ERROR, StacksOnFailed)
          .set(B.FINISHED_AT, now)
          .where(B.STATUS.eq(EnvironmentBuildStatusEnum.PENDING))
          .and(
            B.BASE_BID.in(
              DSL
                .select(Under.BID)
                .from(Under)
                .where(Under.STATUS.eq(EnvironmentBuildStatusEnum.FAILED))
            )
          )
          .execute()
      )
      .takeWhile(_ > 0)
      .sum
  }

  /** Looks at each build being made, where it runs, and records what came of it. */
  private[environment] def watch(): Unit = {
    val ctx = context()
    ctx
      .selectFrom(B)
      .where(B.STATUS.eq(EnvironmentBuildStatusEnum.BUILDING))
      .fetch()
      .asScala
      .foreach { build =>
        val bid = build.getBid.intValue
        val attempt = build.getAttempt.intValue
        val started = Option(build.getStartedAt).map(_.toInstant).getOrElse(Instant.EPOCH)
        // None when the place it runs in cannot be asked: the build waits for an answer.
        val state =
          try Some(runner.state(bid, attempt))
          catch {
            case NonFatal(e) =>
              logger.warn(s"Could not ask how build $bid is going: ${e.getMessage}")
              None
          }
        state match {
          case Some(RunState.Succeeded(result)) =>
            if (recordReady(ctx, build, result)) releaseQuietly(bid, attempt)
          case Some(RunState.Failed(reason)) =>
            if (recordFailed(ctx, build, reason)) releaseQuietly(bid, attempt)
          case Some(RunState.Absent) if started.plus(settings.grace).isBefore(clock()) =>
            if (attempt < settings.attempts) {
              logger.info(s"Build $bid was lost by its builder; it waits to be started again.")
              requeue(ctx, build)
            } else recordFailed(ctx, build, lost(attempt))
          case _ if started.plus(settings.timeout).isBefore(clock()) =>
            if (recordFailed(ctx, build, tookTooLong(settings.timeout)))
              releaseQuietly(bid, attempt)
          case _ => ()
        }
      }
  }

  /**
    * Marks as being made the builds that are started next, and returns them: fewer than
    * `maxRunning` are made at once, and only a build whose base is READY can be.
    */
  private[environment] def claim(): Seq[EnvironmentBuildRecord] =
    SqlServer.withTransaction(context()) { tx =>
      tx.fetch("SELECT pg_advisory_xact_lock(?)", java.lang.Long.valueOf(ClaimLock))
      val free = settings.maxRunning - tx.fetchCount(
        B,
        B.STATUS.eq(EnvironmentBuildStatusEnum.BUILDING)
      )
      if (free <= 0) Seq.empty
      else
        tx.selectFrom(B)
          .where(B.STATUS.eq(EnvironmentBuildStatusEnum.PENDING))
          .and(B.RUNTIME_DIGEST.eq(settings.runtime))
          .and(B.ARCH.eq(settings.arch))
          .and(
            B.BASE_BID.isNull.or(
              B.BASE_BID.in(
                DSL
                  .select(Under.BID)
                  .from(Under)
                  .where(Under.STATUS.eq(EnvironmentBuildStatusEnum.READY))
              )
            )
          )
          .orderBy(B.CREATED_AT, B.BID)
          .limit(free)
          .forUpdate()
          .skipLocked()
          .fetch()
          .asScala
          .toSeq
          .map { build =>
            tx.update(B)
              .set(B.STATUS, EnvironmentBuildStatusEnum.BUILDING)
              .set(B.ATTEMPT, Integer.valueOf(build.getAttempt + 1))
              .set(B.STARTED_AT, now)
              .setNull(B.ERROR)
              .where(B.BID.eq(build.getBid))
              .returning()
              .fetchOne()
          }
    }

  /** What the builder is sent for `build`: what it installs on what, and the links it uses. */
  private[environment] def taskOf(ctx: DSLContext, build: EnvironmentBuildRecord): BuildTask = {
    val version = ctx.selectFrom(V).where(V.EVID.eq(build.getEvid)).fetchOne()
    val under = Iterator
      .iterate(Option(build.getBaseBid).map(buildOf(ctx, _)))(
        _.flatMap(found => Option(found.getBaseBid).map(buildOf(ctx, _)))
      )
      .takeWhile(_.isDefined)
      .take(MaxChain)
      .flatten
      .toSeq
    val own = version.getRequirements.toSeq
    BuildTask(
      bid = build.getBid.intValue,
      attempt = build.getAttempt.intValue,
      buildKey = build.getBuildKey.trim,
      root = settings.root,
      arch = build.getArch,
      // Default brings Python and what pyamber runs with; every other build runs Default's.
      python = if (under.isEmpty) Option(version.getPython) else None,
      requirements = if (under.isEmpty) (settings.runtimeRequirements ++ own).distinct else own,
      constraints = under.headOption.flatMap(b => Option(b.getPackages)).toSeq.flatten,
      bases = under.map(b =>
        BaseBuild(b.getBuildKey.trim, links.read(b.getBuildKey.trim), b.getArchiveSha256.trim)
      ),
      uploadUrl = links.write(build.getBuildKey.trim),
      torchBackend =
        if (build.getHardware == EnvironmentHardwareEnum.GPU) settings.gpuTorchBackend else "cpu",
      indexUrl = settings.indexUrl,
      pythonMirror = settings.pythonMirror
    )
  }

  /** Starts a build just claimed; one it could not start waits again, and false is returned. */
  private def start(build: EnvironmentBuildRecord): Boolean = {
    val bid = build.getBid.intValue
    try {
      runner.start(taskOf(context(), build))
      logger.info(s"Started build $bid, attempt ${build.getAttempt}.")
      true
    } catch {
      case NonFatal(e) =>
        startsResumeAt = clock().plus(settings.pauseAfterStartFailure)
        logger.warn(
          s"Could not start build $bid: ${e.getMessage}. It waits, and builds start again in " +
            s"${settings.pauseAfterStartFailure.getSeconds} seconds."
        )
        putBack(build)
        false
    }
  }

  // A claimed build goes back to waiting as it was: the attempt it was not given is not counted.
  private def putBack(build: EnvironmentBuildRecord): Unit =
    context()
      .update(B)
      .set(B.STATUS, EnvironmentBuildStatusEnum.PENDING)
      .set(B.ATTEMPT, Integer.valueOf(build.getAttempt - 1))
      .setNull(B.STARTED_AT)
      .where(current(build))
      .execute()

  private def recordReady(ctx: DSLContext, build: EnvironmentBuildRecord, made: BuildResult) =
    wrote(
      build,
      EnvironmentBuildManifest.Made(made.sha256, made.bytes, made.python, made.packages)
    ) && ctx
      .update(B)
      .set(B.STATUS, EnvironmentBuildStatusEnum.READY)
      .set(B.PYTHON_FULL, made.python)
      .set(B.PACKAGES, made.packages.toArray)
      .set(B.ARCHIVE_SHA256, made.sha256)
      .set(B.ARCHIVE_BYTES, java.lang.Long.valueOf(made.bytes))
      .set(B.FINISHED_AT, now)
      .setNull(B.ERROR)
      .where(current(build))
      .execute() == 1

  private def recordFailed(ctx: DSLContext, build: EnvironmentBuildRecord, reason: String) = {
    logger.info(s"Build ${build.getBid} failed: ${reason.linesIterator.toSeq.lastOption.orNull}")
    wrote(build, EnvironmentBuildManifest.Failed(reason)) && ctx
      .update(B)
      .set(B.STATUS, EnvironmentBuildStatusEnum.FAILED)
      .set(B.ERROR, reason)
      .set(B.FINISHED_AT, now)
      .where(current(build))
      .execute() == 1
  }

  // Whether what came of `build` is written where units read it. A build stacked on one that
  // failed gets none: a unit fetches a build's chain from Default up, and stops at the failure.
  private def wrote(build: EnvironmentBuildRecord, manifest: EnvironmentBuildManifest): Boolean =
    try {
      manifests.write(build.getBuildKey.trim, manifest)
      true
    } catch {
      case NonFatal(e) =>
        logger.warn(s"Could not write what came of build ${build.getBid}: ${e.getMessage}")
        false
    }

  private def requeue(ctx: DSLContext, build: EnvironmentBuildRecord): Unit =
    ctx
      .update(B)
      .set(B.STATUS, EnvironmentBuildStatusEnum.PENDING)
      .setNull(B.STARTED_AT)
      .where(current(build))
      .execute()

  // The attempt that was looked at, still being made: another round may have recorded it.
  private def current(build: EnvironmentBuildRecord) =
    B.BID
      .eq(build.getBid)
      .and(B.STATUS.eq(EnvironmentBuildStatusEnum.BUILDING))
      .and(B.ATTEMPT.eq(build.getAttempt))

  private def buildOf(ctx: DSLContext, bid: Integer): EnvironmentBuildRecord =
    ctx.selectFrom(B).where(B.BID.eq(bid)).fetchOne()

  private def releaseQuietly(bid: Int, attempt: Int): Unit =
    try runner.release(bid, attempt)
    catch {
      case NonFatal(e) => logger.warn(s"Could not let go of build $bid: ${e.getMessage}")
    }

  private def now: Timestamp = Timestamp.from(clock())
}

object EnvironmentBuilds {

  /**
    * @param grace how long a build just started may go unseen where it runs before it counts as
    *              lost: the row is marked before the builder is asked
    */
  final case class Settings(
      maxRunning: Int,
      timeout: Duration,
      attempts: Int,
      root: String,
      gpuTorchBackend: String,
      indexUrl: Option[String] = None,
      pythonMirror: Option[String] = None,
      runtime: String = PythonRuntime.digest,
      runtimeRequirements: Seq[String] = PythonRuntime.requirements,
      arch: String = PythonRuntime.arch,
      grace: Duration = Duration.ofMinutes(1),
      pauseAfterStartFailure: Duration = Duration.ofMinutes(1)
  )

  /** The lock that serializes starting builds across managers. */
  val ClaimLock: Long = 0x7465786572610002L

  // More builds than a chain can hold: a bound on following bases, whatever the rows say.
  private val MaxChain = 16

  val StacksOnFailed: String =
    "The build it stacks on failed, so this one cannot be made. See why that one failed."

  def lost(attempts: Int): String =
    s"The builder lost this build $attempts times (it restarted, or the machine it ran on " +
      "went away), so it is given up."

  def tookTooLong(timeout: Duration): String =
    s"The build took longer than ${timeout.toMinutes} minutes, so it was stopped."
}
