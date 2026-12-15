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

package org.apache.texera.service.util

import com.typesafe.scalalogging.LazyLogging
import io.dropwizard.lifecycle.Managed
import org.apache.texera.dao.SqlServer
import org.apache.texera.dao.jooq.generated.tables.Resource.RESOURCE
import org.apache.texera.filespace.{StagedChange, VersionedFolders}
import org.apache.texera.resource.Versions
import org.apache.texera.service.resource.ResourceStorage
import org.jooq.{DSLContext, Record}

import java.time.{Instant, OffsetDateTime}
import java.util.concurrent.{Executors, ScheduledExecutorService, TimeUnit}
import scala.jdk.CollectionConverters._

/**
  * Summary of one cleanup round.
  *
  * @param sessionsDeleted Number of abandoned upload session rows deleted.
  * @param filesReset      Number of staged (uncommitted) files taken out of staging.
  * @param uploadsRemoved  Number of upload files removed that no session named.
  * @param foldersRemoved  Number of deleted resources whose leftover folders were removed.
  * @param errors          Number of failures encountered (each is retried next round).
  */
case class CleanupReport(
    sessionsDeleted: Int,
    filesReset: Int,
    uploadsRemoved: Int,
    foldersRemoved: Int,
    errors: Int
) {
  def +(other: CleanupReport): CleanupReport =
    CleanupReport(
      sessionsDeleted + other.sessionsDeleted,
      filesReset + other.filesReset,
      uploadsRemoved + other.uploadsRemoved,
      foldersRemoved + other.foldersRemoved,
      errors + other.errors
    )
}

object StagedFileCleanupJob {
  private[util] val DefaultSessionCleanupBatchSize = 500

  // How many ids one query asks for at once: a statement takes a bounded number of values.
  private val IdsPerQuery = 1000

  /** When what is staged at a path of a resource was written, if anything is. */
  private[util] type StagedAt = (VersionedFolders, Int, String) => Option[Instant]
}

/**
  * Periodically cleans up uploaded but uncommitted files of datasets and of models, in the
  * file space (design/file-space.md):
  *   1. Aborts and deletes abandoned multipart upload sessions older than the retention window.
  *   2. Takes out of staging the files that were staged longer ago than the retention window,
  *      skipping those whose path has a still-active upload session.
  *   3. Removes the upload files older than the retention window that no session names: what
  *      an upload left when the service stopped under it.
  *   4. Removes the folders of resources that were deleted, where deleting them failed.
  *
  * @param retentionHours  Age (in hours) after which uncommitted uploads are cleaned up.
  * @param intervalMinutes Delay (in minutes) between cleanup rounds.
  */
class StagedFileCleanupJob(
    retentionHours: Int,
    intervalMinutes: Int,
    sessionCleanupBatchSize: Int = StagedFileCleanupJob.DefaultSessionCleanupBatchSize
) extends Managed
    with LazyLogging {
  import StagedFileCleanupJob._

  require(retentionHours > 0, s"retentionHours must be > 0 (got $retentionHours)")
  require(intervalMinutes > 0, s"intervalMinutes must be > 0 (got $intervalMinutes)")
  require(
    sessionCleanupBatchSize > 0,
    s"sessionCleanupBatchSize must be > 0 (got $sessionCleanupBatchSize)"
  )

  private var executor: ScheduledExecutorService = _

  override def start(): Unit = {
    executor = Executors.newSingleThreadScheduledExecutor((runnable: Runnable) => {
      val thread = new Thread(runnable, "staged-file-cleanup")
      thread.setDaemon(true)
      thread
    })
    executor.scheduleWithFixedDelay(
      () => runScheduledTick(),
      // Small fixed initial delay so a restart doesn't postpone backlog cleanup by up to a
      // full interval.
      1L,
      intervalMinutes.toLong,
      TimeUnit.MINUTES
    )
  }

  /**
    * Runs one cleanup round for the scheduler. Visible for testing. Catches every Throwable
    * because an exception escaping the scheduled task would cancel the fixed-delay schedule and
    * silently stop all future cleanup rounds.
    */
  private[util] def runScheduledTick(): Unit =
    try {
      runCleanupOnce()
    } catch {
      case t: Throwable => logger.error("Staged file cleanup round failed", t)
    }

  override def stop(): Unit = {
    if (executor != null) {
      executor.shutdown()
    }
  }

  /**
    * Runs a single cleanup round. Idempotent: rows/files already cleaned up are not
    * revisited, and failures are retried on the next round.
    *
    * @param now      The reference time used to evaluate the retention window.
    * @param stagedAt When a staged file was written: a spec stands in a file that is staged
    *                 again while the round runs.
    * @return Summary counts for this round.
    */
  private[util] def runCleanupOnce(
      now: OffsetDateTime = OffsetDateTime.now(),
      stagedAt: StagedAt = _.stagedAt(_, _)
  ): CleanupReport = {
    val cutoff = now.minusHours(retentionHours.toLong)
    val ctx = SqlServer.getInstance().createDSLContext()

    val report = Seq(
      cleanUp(ctx, ResourceStorage.Dataset, cutoff, stagedAt),
      cleanUp(ctx, ResourceStorage.Model, cutoff, stagedAt)
    ).reduce(_ + _)

    logger.debug(
      s"Staged file cleanup round finished: sessionsDeleted=${report.sessionsDeleted}, " +
        s"filesReset=${report.filesReset}, uploadsRemoved=${report.uploadsRemoved}, " +
        s"foldersRemoved=${report.foldersRemoved}, errors=${report.errors}"
    )
    report
  }

  // One round for the resources of one kind.
  private def cleanUp[R <: Record, S <: Record, P <: Record](
      ctx: DSLContext,
      s: ResourceStorage[R, S, P],
      cutoff: OffsetDateTime,
      stagedAt: StagedAt
  ): CleanupReport = {
    val label = s.kind.label
    val folders = s.folders
    val uploads = s.uploads
    def old(written: Option[Instant]): Boolean = written.exists(_.isBefore(cutoff.toInstant))

    var sessionsDeleted = 0
    var filesReset = 0
    var uploadsRemoved = 0
    var foldersRemoved = 0
    var errors = 0

    // Path 1: abort and delete abandoned multipart upload sessions.
    val expiredSessions = ctx
      .selectFrom(s.sessionTable)
      .where(s.sessionCreatedAt.lt(cutoff))
      .orderBy(s.sessionCreatedAt.asc())
      .limit(sessionCleanupBatchSize)
      .fetch()
      .asScala
      .toList

    expiredSessions.foreach { session =>
      val id = session.get(s.sessionResourceId)
      val upload = session.get(s.sessionUploadId)
      try {
        // Delete the row and remove the upload's file in one transaction, deleting FIRST. The
        // file space cannot enroll in a DB transaction, but removing a file is idempotent (one
        // that is gone already is no failure), so the only risk is the removal failing AFTER
        // the delete is staged. By staging the delete first and letting a genuine failure roll
        // the whole transaction back, the session row survives and the next round retries —
        // never leaving an upload's file behind that a session still names.
        SqlServer.withTransaction(ctx) { txn =>
          txn.deleteFrom(s.sessionTable).where(s.sessionUploadId.eq(upload)).execute()
          if (!uploads.abort(id, upload))
            logger.debug(s"Upload $upload of $label $id has no file; treating as already aborted")
        }
        sessionsDeleted += 1
      } catch {
        case t: Throwable =>
          logger.warn(
            s"Failed to clean up upload session $upload " +
              s"($label=$id, path=${session.get(s.sessionFilePath)}); will retry next round",
            t
          )
          errors += 1
      }
    }

    // The resources that have folders, and those among them that are still there: a folder is
    // made only for a resource whose row is committed, so a row read after the folders are
    // listed is there for every one that was not deleted.
    val (kept, deleted) =
      try {
        val withFolders = folders.all
        val there = resourcesAmong(ctx, withFolders)
        withFolders.partition(there)
      } catch {
        case t: Throwable =>
          logger.warn(s"Failed to list the folders of ${label}s", t)
          errors += 1
          (Seq.empty[Int], Seq.empty[Int])
      }

    kept.foreach { id =>
      // Path 2: take out of staging the files staged longer ago than the retention window.
      try {
        folders
          .staged(id, s.latestVersion(ctx, id))
          // A staged removal of a published file has no file behind it and takes no storage,
          // so leaving it is correct and cheap.
          .filter(_.change != StagedChange.Removed)
          .foreach { change =>
            val path = change.path
            try {
              if (
                old(stagedAt(folders, id, path)) && !hasActiveUploadSession(
                  ctx,
                  s,
                  id,
                  path,
                  cutoff
                )
              ) {
                // Under the resource's row, as whatever changes what is staged, and looked at
                // again once it is held: a file staged at the path meanwhile is a new one.
                SqlServer.withTransaction(ctx) { txn =>
                  Versions.lock(txn, id)
                  if (old(stagedAt(folders, id, path)) && folders.unstage(id, path)) filesReset += 1
                }
              }
            } catch {
              case t: Throwable =>
                logger.warn(s"Failed to clean up staged file '$path' of $label $id", t)
                errors += 1
            }
          }
      } catch {
        case t: Throwable =>
          logger.warn(s"Failed to clean up the staged files of $label $id", t)
          errors += 1
      }

      // Path 3: remove the upload files no session names. One that is being written has no
      // session yet, or needs none (an upload in one request): it is younger than the window.
      try {
        val unfinished = uploads.list(id)
        if (unfinished.nonEmpty) {
          val named = ctx
            .select(s.sessionUploadId)
            .from(s.sessionTable)
            .where(s.sessionResourceId.eq(id))
            .fetch(s.sessionUploadId)
            .asScala
            .toSet
          unfinished
            .filter(upload => !named(upload.upload) && old(Some(upload.written)))
            .foreach(upload => if (uploads.abort(id, upload.upload)) uploadsRemoved += 1)
        }
      } catch {
        case t: Throwable =>
          logger.warn(s"Failed to clean up the uploads of $label $id", t)
          errors += 1
      }
    }

    // Path 4: remove what a deleted resource left.
    deleted.foreach { id =>
      try {
        folders.delete(id)
        foldersRemoved += 1
      } catch {
        case t: Throwable =>
          logger.warn(s"Failed to remove the folders of deleted $label $id", t)
          errors += 1
      }
    }

    CleanupReport(sessionsDeleted, filesReset, uploadsRemoved, foldersRemoved, errors)
  }

  // Those of `ids` that name a resource. Ids are never given twice, so a folder whose id
  // names none is a deleted resource's.
  private def resourcesAmong(ctx: DSLContext, ids: Seq[Int]): Set[Int] =
    ids
      .grouped(IdsPerQuery)
      .flatMap { some =>
        ctx
          .select(RESOURCE.RID)
          .from(RESOURCE)
          .where(RESOURCE.RID.in(some.map(Integer.valueOf).asJava))
          .fetch(RESOURCE.RID)
          .asScala
          .map(_.intValue)
      }
      .toSet

  private def hasActiveUploadSession[R <: Record, S <: Record, P <: Record](
      ctx: DSLContext,
      s: ResourceStorage[R, S, P],
      id: Int,
      path: String,
      cutoff: OffsetDateTime
  ): Boolean =
    ctx.fetchExists(
      ctx
        .selectOne()
        .from(s.sessionTable)
        .where(
          s.sessionResourceId
            .eq(Integer.valueOf(id))
            .and(s.sessionFilePath.eq(path))
            .and(s.sessionCreatedAt.ge(cutoff))
        )
    )
}
