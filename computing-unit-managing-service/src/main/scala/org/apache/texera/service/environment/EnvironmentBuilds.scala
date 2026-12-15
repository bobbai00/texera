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
import org.apache.texera.resource.Environments
import org.jooq.DSLContext
import org.jooq.impl.DSL

import java.sql.{Connection, Timestamp}
import java.time.{Duration, Instant}
import java.util.concurrent.{ConcurrentHashMap, Executor, ExecutorService, Executors}
import scala.jdk.CollectionConverters._
import scala.util.control.NonFatal

/** Signs the links a builder reads the builds under its build with, and writes its build with. */
trait BuildLinks {
  def read(buildKey: String): String
  def write(buildKey: String): String
}

/**
  * Makes the builds the catalog asks for (environment_build), one round at a time:
  *
  *  1. each build that is being made is looked at. One whose manifest is in the file space is
  *     recorded as the manifest says: READY, with what it holds, or FAILED, with why. Of the
  *     others, one its builder made is put into the file space ([[BuildImporter]]), off the
  *     round's thread, where it is said to be made once it is whole; one that failed is said
  *     to have failed; one its builder lost is started again, up to `attempts` times in all;
  *     one that runs past `timeout` is stopped and failed. What came of a build is said in
  *     the file space first, where the units that wait for it read it, and its row follows;
  *  2. a build that waits on a build that failed fails too, as it cannot be made;
  *  3. builds of this runtime and processor that wait, and whose base is READY, are started,
  *     oldest first, while fewer than `maxRunning` are being made.
  *
  * The rows are the state: any manager of this Texera may take a round, and a manager that
  * restarts picks up where the rounds left off. Starting is serialized by an advisory lock, so
  * managers that start at once count the same builds. A build being made is looked at by one
  * manager at a time, under an advisory lock of its own, which the manager that puts it into
  * the file space holds for as long as that takes: no other unpacks it, starts it again or
  * fails it meanwhile.
  *
  * A build that cannot be put into the file space because the object store or the file space
  * cannot be reached stays as it is, and is tried again: only what is wrong with the build
  * itself fails it, as a build that failed is not made again.
  *
  * @param imports runs what puts a build into the file space, which takes as long as its
  *                archive is large
  */
class EnvironmentBuilds(
    runner: BuildRunner,
    links: BuildLinks,
    importer: BuildImporter,
    settings: EnvironmentBuilds.Settings,
    imports: Executor,
    context: () => DSLContext = () => SqlServer.getInstance().createDSLContext(),
    clock: () => Instant = () => Instant.now()
) extends LazyLogging {
  import EnvironmentBuilds._

  private val B = ENVIRONMENT_BUILD
  private val Under = ENVIRONMENT_BUILD.as("under")
  private val V = ENVIRONMENT_VERSION

  // Starting is held back for a while after the builder could not be reached.
  @volatile private var startsResumeAt: Instant = Instant.EPOCH

  // The builds this manager is putting into the file space, and when a build that could not be
  // put there is tried again.
  private val importing = ConcurrentHashMap.newKeySet[Int]()
  private val importsResumeAt = new ConcurrentHashMap[Int, Instant]()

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

  /** Looks at each build being made, and records what came of it. */
  private[environment] def watch(): Unit = {
    val made = context()
      .select(B.BID)
      .from(B)
      .where(B.STATUS.eq(EnvironmentBuildStatusEnum.BUILDING))
      .fetch(B.BID)
      .asScala
      .map(_.intValue)
      .toSeq
    // A pause is kept for a build that is still being made.
    importsResumeAt.keySet.retainAll(made.map(Integer.valueOf).asJava)
    // One this manager is putting into the file space is left to that.
    made.filterNot(bid => importing.contains(bid)).foreach(lookAt)
  }

  /**
    * Looks at build `bid` if it is being made and nobody else looks at it. What goes wrong is
    * this build's alone: the round goes on to the next, and looks at this one again next time.
    */
  private def lookAt(bid: Int): Unit =
    try alone(bid) { ctx =>
      Option(
        ctx
          .selectFrom(B)
          .where(B.BID.eq(Integer.valueOf(bid)))
          .and(B.STATUS.eq(EnvironmentBuildStatusEnum.BUILDING))
          .fetchOne()
      ).map(look(ctx, _))
    }.flatten.foreach(after => after())
    catch {
      case NonFatal(e) => logger.warn(s"Could not look at build $bid: ${reasonOf(e)}")
    }

  /**
    * Runs `body` while no other round and no import looks at build `bid`, in a transaction:
    * None when one does, and the build is left to it.
    */
  private def alone[T](bid: Int)(body: DSLContext => T): Option[T] =
    SqlServer.withTransaction(context()) { tx =>
      val held = tx
        .fetchOne(
          "SELECT pg_try_advisory_xact_lock(?, ?)",
          Integer.valueOf(BuildLock),
          Integer.valueOf(bid)
        )
        .get(0, classOf[java.lang.Boolean])
      if (held) Some(body(tx)) else None
    }

  /**
    * Records what a build being made has come to, while it is held ([[alone]]).
    *
    * @return what is left to do once the build is let go of: nothing that takes long is done
    *         while it is held
    */
  private def look(ctx: DSLContext, build: EnvironmentBuildRecord): () => Unit = {
    val bid = build.getBid.intValue
    val attempt = build.getAttempt.intValue
    val place = Environments.placeOf(ctx, build)
    val release = () => releaseQuietly(bid, attempt)
    // Said in the file space first, where units read it: the row says what stands there.
    def fail(reason: String): Unit = record(ctx, build, importer.fail(place, reason))

    importer.manifestAt(place) match {
      case Some(came) =>
        record(ctx, build, came)
        release
      case None =>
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
          // Its builder's time is over: putting it into the file space takes what it takes,
          // for as long as its builder keeps what it said of it.
          case Some(RunState.Succeeded(made)) =>
            if (clock().isBefore(importsResumeAt.getOrDefault(bid, Instant.EPOCH))) Nothing
            else () => putIntoSpace(bid, build.getBuildKey.trim, place, made)
          case Some(RunState.Failed(reason)) =>
            fail(reason)
            release
          case Some(RunState.Absent) if started.plus(settings.grace).isBefore(clock()) =>
            if (attempt < settings.attempts) {
              logger.info(s"Build $bid was lost by its builder; it waits to be started again.")
              requeue(ctx, build)
            } else fail(lost(attempt))
            Nothing
          case _ if started.plus(settings.timeout).isBefore(clock()) =>
            fail(tookTooLong(settings.timeout))
            release
          case _ => Nothing
        }
    }
  }

  /** Makes the row of a build being made say what its manifest says. */
  private def record(
      ctx: DSLContext,
      build: EnvironmentBuildRecord,
      came: EnvironmentBuildManifest
  ): Unit = {
    val row = came match {
      case EnvironmentBuildManifest.Made(sha256, bytes, python, packages) =>
        logger.info(s"Build ${build.getBid} is ready.")
        ctx
          .update(B)
          .set(B.STATUS, EnvironmentBuildStatusEnum.READY)
          .set(B.PYTHON_FULL, python)
          .set(B.PACKAGES, packages.toArray)
          .set(B.ARCHIVE_SHA256, sha256)
          .set(B.ARCHIVE_BYTES, java.lang.Long.valueOf(bytes))
          .set(B.FINISHED_AT, now)
          .setNull(B.ERROR)
      case EnvironmentBuildManifest.Failed(error) =>
        logger.info(s"Build ${build.getBid} failed: ${error.linesIterator.toSeq.lastOption.orNull}")
        ctx
          .update(B)
          .set(B.STATUS, EnvironmentBuildStatusEnum.FAILED)
          .set(B.ERROR, error)
          .set(B.FINISHED_AT, now)
    }
    row.where(current(build)).execute()
  }

  /**
    * Hands a build its builder made to what puts it into the file space, unless this manager
    * is putting it there, and records what came of it as soon as something has.
    */
  private def putIntoSpace(bid: Int, buildKey: String, place: String, made: BuildResult): Unit =
    if (importing.add(bid))
      try imports.execute { () =>
        val came =
          try importAlone(bid, buildKey, place, made)
          finally importing.remove(bid)
        if (came) lookAt(bid)
      } catch {
        case NonFatal(e) =>
          importing.remove(bid)
          logger.warn(s"Could not start putting build $bid into the file space: ${reasonOf(e)}")
      }

  /**
    * Puts a build into the file space while no round and no other import looks at it. The build
    * is held on a connection of its own for as long as that takes, so a manager that stops lets
    * go of it. One that is held is left to whoever holds it.
    *
    * @return whether something came of the build: it is in the file space, or it failed
    */
  private def importAlone(bid: Int, buildKey: String, place: String, made: BuildResult): Boolean =
    try context().connectionResult { connection =>
      if (!ask(connection, "pg_try_advisory_lock", bid)) false
      else
        try {
          val began = System.nanoTime()
          importer.importBuild(buildKey, place, made) match {
            case _: EnvironmentBuildManifest.Made =>
              val seconds = (System.nanoTime() - began) / 1000000000L
              logger.info(s"Build $bid is in the file space, at $place ($seconds s).")
            case EnvironmentBuildManifest.Failed(why) =>
              logger.info(s"Build $bid is not put into the file space. $why")
          }
          true
        } finally ask(connection, "pg_advisory_unlock", bid)
    } catch {
      case NonFatal(e) =>
        importsResumeAt.put(bid, clock().plus(settings.pauseAfterImportFailure))
        logger.warn(
          s"Could not put build $bid into the file space: ${reasonOf(e)} It is tried again in " +
            s"${settings.pauseAfterImportFailure.getSeconds} seconds."
        )
        false
    }

  // Takes or lets go of the lock of build `bid` for the session of `connection`.
  private def ask(connection: Connection, function: String, bid: Int): Boolean = {
    val statement = connection.prepareStatement(s"SELECT $function(?, ?)")
    try {
      statement.setInt(1, BuildLock)
      statement.setInt(2, bid)
      val answer = statement.executeQuery()
      answer.next() && answer.getBoolean(1)
    } finally statement.close()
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
      place = Environments.placeOf(version, build),
      root = settings.root,
      arch = build.getArch,
      // Default brings Python and what pyamber runs with; every other build runs Default's.
      python = if (under.isEmpty) Option(version.getPython) else None,
      requirements = if (under.isEmpty) (settings.runtimeRequirements ++ own).distinct else own,
      constraints = under.headOption.flatMap(b => Option(b.getPackages)).toSeq.flatten,
      bases = under.map(b =>
        BaseBuild(
          b.getBuildKey.trim,
          Environments.placeOf(ctx, b),
          links.read(b.getBuildKey.trim),
          b.getArchiveSha256.trim
        )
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

  // Why something failed: what failed in a transaction or on a connection, not that it did.
  private def reasonOf(failure: Throwable): String = {
    val cause = failure match {
      case wrapped: org.jooq.exception.DataAccessException if wrapped.getCause != null =>
        wrapped.getCause
      case _ => failure
    }
    Option(cause.getMessage).getOrElse(cause.toString)
  }

  private def now: Timestamp = Timestamp.from(clock())
}

object EnvironmentBuilds {

  /**
    * @param root                    where a computing unit has the file space's folder of
    *                                environments, and so where the builder makes a build
    * @param grace                   how long a build just started may go unseen where it runs
    *                                before it counts as lost: the row is marked before the
    *                                builder is asked
    * @param pauseAfterImportFailure how long a build that could not be put into the file space
    *                                waits before it is tried again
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
      pauseAfterStartFailure: Duration = Duration.ofMinutes(1),
      pauseAfterImportFailure: Duration = Duration.ofMinutes(1)
  )

  /** The lock that serializes starting builds across managers. */
  val ClaimLock: Long = 0x7465786572610002L

  /**
    * The first key of the lock of a build being made, whose second is the build's id: whoever
    * holds it is the only one that records what came of the build, or puts it into the file
    * space. Locks of two keys share nothing with [[ClaimLock]]'s, of one.
    */
  val BuildLock: Int = 0x74650003

  // What is left to do for a build once it is let go of, when that is nothing.
  private val Nothing: () => Unit = () => ()

  /**
    * The threads that put builds into the file space: one for each build that may be made at
    * once, as each is put there while it still counts as being made.
    */
  def importThreads(count: Int): ExecutorService = {
    val numbered = new java.util.concurrent.atomic.AtomicInteger()
    Executors.newFixedThreadPool(
      math.max(1, count),
      (runnable: Runnable) => {
        val thread = new Thread(runnable, s"environment-build-import-${numbered.incrementAndGet()}")
        thread.setDaemon(true)
        thread
      }
    )
  }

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
