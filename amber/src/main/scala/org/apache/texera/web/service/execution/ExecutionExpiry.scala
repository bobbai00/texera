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

package org.apache.texera.web.service.execution

import com.typesafe.scalalogging.LazyLogging
import org.apache.texera.amber.core.storage.{
  ExecutionNamespace,
  ExecutionTables,
  VFSResourceType,
  VFSURIFactory,
  WarehouseReadGuard
}
import org.apache.texera.amber.engine.architecture.logreplay.ReplayLogRecord
import org.apache.texera.amber.engine.common.storage.SequentialRecordStorage
import org.apache.texera.common.config.StorageConfig
import org.apache.texera.service.util.LargeBinaryManager

import java.net.URI
import scala.annotation.tailrec
import scala.util.control.NonFatal

object ExecutionExpiry {

  /** How many executions a pass by age reads at a time, unless told otherwise. */
  val BatchSize = 200

  /** The Dashboard service's own, shared by its routes and its jobs. */
  lazy val forDeployment: ExecutionExpiry = new ExecutionExpiry()

  def deleteReplayLog(location: String): Unit =
    SequentialRecordStorage.getStorage[ReplayLogRecord](Some(new URI(location))).deleteStorage()
}

/**
  * Drops what executions keep outside their rows once it is no longer wanted, at the Dashboard
  * service. A computing unit drops nothing.
  *
  * A result an execution keeps is a row that names a table ([[KeptResults]]), and a later
  * execution that reuses the result names the same table. So a result table, with the state
  * table of its port, is dropped when the last row that names it is let go of ([[release]]),
  * and never before: whatever becomes of the execution that wrote it.
  *
  * Results are let go of in three ways. Of the results that the closed executions of a workflow
  * by one user keep for a port, the newest execution's stays: when an execution closes, the
  * others of its ports give way ([[releaseReplaced]]), and what their executions keep for other
  * ports stays. When an execution is older than results are kept ([[expirePast]]), all it keeps
  * goes ([[expire]]): its results, whatever else it produced, which is the tables of ports it
  * stored without keeping them, its console table and its large binaries, and its replay log.
  * Its log and its statistics stay, so the history still tells what it did, and its row is
  * marked with when its results went and what it still holds; what its token can do ends
  * ([[ExecutionCatalogAccess.revoke]]). Deleting an execution drops everything it keeps
  * ([[dropAll]]): its namespace with every table in it, its large binaries and its replay log.
  *
  * A table of an execution that another execution still names outlives all of that: it stays
  * in its namespace, with the large binaries its rows may point to, when the execution that
  * wrote it expires or is deleted, and goes, with the namespace if nothing else is left in it,
  * when the last row that names it does.
  *
  * Any number of Dashboard replicas may let go of the same results: dropping a table that is
  * gone does nothing, and of several that mark a row, one does. Tables in a per-user warehouse
  * are left alone while those are disabled (#6930), and such an execution is not marked.
  *
  * A lake call that throws is thrown on by [[release]], [[expire]] and [[dropAll]], never
  * taken for "nothing there": the rows that named a table then stay, offered to nobody, and the
  * execution is not marked, so whoever asked can ask again.
  *
  * @param now    the Dashboard service's clock, in epoch milliseconds
  * @param access drops an execution's namespace, and ends what its token can do
  */
class ExecutionExpiry(
    warehousesEnabled: Boolean = StorageConfig.warehouseEnabled,
    deleteBinaries: Long => Unit = LargeBinaryManager.deleteByExecution,
    deleteReplayLog: String => Unit = ExecutionExpiry.deleteReplayLog,
    now: () => Long = () => System.currentTimeMillis(),
    batchSize: Int = ExecutionExpiry.BatchSize,
    access: ExecutionCatalogAccess = ExecutionCatalogAccess.forDeployment
) extends LazyLogging {

  /**
    * Lets go of `results`, rows of executions of workflow `wid`: they are offered to no later
    * execution from then on, each of their tables that no other row names is dropped, with the
    * state table of its port, and the rows are deleted. A table another row names stays: that
    * row's execution reuses it.
    *
    * With the last table an expired or deleted execution wrote, its large binaries go, which a
    * row of the table may have pointed to, and the namespace of a deleted one.
    *
    * @return the results let go of: all of `results` but those in a per-user warehouse while
    *         those are disabled, which stay as they are
    */
  def release(wid: Long, results: Seq[KeptResult]): Seq[KeptResult] = {
    val reachable = results.filterNot(result =>
      WarehouseReadGuard.skipWhileDisabled(result.uri, warehousesEnabled)
    )
    KeptResults.withdraw(wid, reachable).foreach(dropResult)
    KeptResults.delete(reachable)
    reachable
  }

  /**
    * Lets go of the results that give way now that `execution` is closed
    * ([[KeptResults.replacedBy]]): of the results its user's closed executions of the workflow
    * keep for its ports, each one that a later of them keeps too. The table of a result that
    * later one reuses stays where it is: its row names it.
    *
    * Nothing is thrown here: what fails is logged, and the rows it was about stay, offered to
    * nobody, until their executions' results expire.
    *
    * @return false when something failed
    */
  def releaseReplaced(execution: ExecutionRecord): Boolean =
    try {
      val released = release(execution.wid, KeptResults.replacedBy(execution))
      if (released.nonEmpty) {
        logger.info(
          s"Execution ${execution.eid} of workflow ${execution.wid} is closed: let go of the " +
            s"results that a later execution keeps too, ${released.size} of them, of " +
            s"executions ${released.map(_.eid).distinct.sorted.mkString(", ")}."
        )
      }
      true
    } catch {
      case NonFatal(failure) =>
        logger.warn(
          s"The results that give way now that execution ${execution.eid} of workflow " +
            s"${execution.wid} is closed could not all be let go of, so some are kept until " +
            "they expire.",
          failure
        )
        false
    }

  /**
    * Expires the results of execution `eid`, unless it is open or they are expired already.
    *
    * @param withReplayLog whether its replay log is deleted as well, and no longer named by its
    *                      row; a replay log that cannot be deleted is logged, and stays named
    * @return whether this call marked the row
    */
  def expire(eid: Long, withReplayLog: Boolean = false): Boolean =
    expire(eid, withReplayLog, pastAge = None, why = "")

  /**
    * Expires the results that are past `pastAge`, with their executions' replay logs, in the
    * order the executions were made. The age counts from the ending the row holds. An
    * execution closed by a verdict keeps its results for as long as the ending in its log may
    * replace the verdict, however short results are kept: its unit may only be cut off from the
    * lake, and still be writing them. Once its results are expired, a verdict stands.
    *
    * An execution that cannot be expired is logged and passed over, to be found again by a
    * later call.
    *
    * @return how many executions this call expired
    */
  def expirePast(pastAge: PastAge): Int = {
    @tailrec def from(afterEid: Long, expired: Int): Int = {
      val batch = ExecutionRecords.unexpiredPast(pastAge, afterEid, batchSize, warehousesEnabled)
      val expiredSoFar = expired + batch.count { execution =>
        tryExpire(execution.eid, withReplayLog = true, Some(pastAge), " by age").contains(true)
      }
      if (batch.size < batchSize) expiredSoFar
      else from(batch.last.eid, expiredSoFar)
    }
    from(afterEid = 0L, expired = 0)
  }

  /**
    * Drops everything execution `eid` keeps outside its row, whether it is open or closed: its
    * results ([[release]]), its namespace with every table in it, which ends what its token can
    * do ([[ExecutionCatalogAccess.drop]]), its large binaries and its replay log. For when the
    * execution is deleted: its row is left to the caller. Nothing happens for an execution with
    * no row. A replay log that cannot be deleted is logged and left.
    *
    * A table of its namespace that another execution names as its result stays, alone in the
    * namespace, with the execution's large binaries, until that execution lets go of it.
    */
  def dropAll(eid: Long): Unit =
    ExecutionRecords.find(eid).foreach { execution =>
      val disabled = inDisabledWarehouse(execution)
      val reused =
        if (disabled) Set.empty[URI]
        else {
          release(execution.wid, KeptResults.of(eid))
          reusedOf(execution)
        }
      // Its token loses what it can do either way: that takes the catalog, not the warehouse.
      if (disabled) access.revoke(eid)
      else access.drop(eid, execution.warehouse, reused.flatMap(ExecutionTables.tablesOfResult))
      if (reused.isEmpty) deleteBinaries(eid)
      deleteReplayLogOf(eid)
      logger.info(
        s"Dropped what execution $eid of workflow ${execution.wid} kept: " +
          (if (disabled) "its tables are left where they are, as per-user warehouses are disabled"
           else if (reused.isEmpty)
             s"its namespace ${ExecutionNamespace.of(eid)}, with every table in it"
           else
             s"every table of its namespace ${ExecutionNamespace.of(eid)} but those of the " +
               s"results that later executions reuse, ${reused.size} of them") + "."
      )
    }

  /**
    * [[expire]], logging what fails instead of throwing it.
    *
    * @return whether the row was marked; None when the expiry failed
    */
  private def tryExpire(
      eid: Long,
      withReplayLog: Boolean,
      pastAge: Option[PastAge],
      why: String
  ): Option[Boolean] =
    try Some(expire(eid, withReplayLog, pastAge, why))
    catch {
      case NonFatal(failure) =>
        logger.warn(
          s"The results of execution $eid could not be expired, so it keeps them.",
          failure
        )
        None
    }

  /**
    * Lets go of the results execution `eid` keeps, drops what else it produced and ends
    * what its token can do, then marks its row, which is read again for that: an execution is
    * expired only while it is closed, holds results, and, with `pastAge`, they are past that
    * age.
    *
    * @param why why they are expired, as the log line goes on to say
    */
  private def expire(
      eid: Long,
      withReplayLog: Boolean,
      pastAge: Option[PastAge],
      why: String
  ): Boolean =
    ExecutionRecords.unexpired(eid, pastAge).exists { execution =>
      if (inDisabledWarehouse(execution)) {
        access.revoke(eid)
        logger.info(
          s"Leaving the results of execution $eid where they are: per-user warehouses are " +
            "disabled. Its token can no longer reach them."
        )
        false
      } else {
        release(execution.wid, KeptResults.of(eid))
        val reused = dropProduced(execution)
        access.revoke(eid)
        if (withReplayLog) deleteReplayLogOf(eid)
        val kept = keptBytes(execution, reused)
        val expired = ExecutionRecords.expire(eid, now(), kept, pastAge)
        if (expired) {
          logger.info(
            s"The results of execution $eid of workflow ${execution.wid} are expired$why; its " +
              (if (reused.isEmpty) s"log and statistics hold $kept bytes."
               else
                 s"log, its statistics and the results that later executions reuse, " +
                   s"${reused.size} of them, hold $kept bytes.")
          )
        }
        expired
      }
    }

  private def inDisabledWarehouse(execution: ExecutionRecord): Boolean =
    WarehouseReadGuard.skipWhileDisabled(execution.logUri, warehousesEnabled)

  /**
    * The result tables in the namespace of `execution` that a row names: once the execution's
    * own rows are let go of, the results other executions reuse.
    */
  private def reusedOf(execution: ExecutionRecord): Set[URI] =
    KeptResults.named(
      ExecutionTables
        .portTables(execution.workflowId, execution.executionId, execution.warehouse)
        .map(ExecutionTables.resultOf)
        .toSet
    )

  /**
    * Drops what `execution` produced and no row names, from its namespace: the
    * result and the state table of each port it stored, its console tables, and its large
    * binaries, unless a result that stays may point to them.
    *
    * @return the results of its that other executions reuse, which stay
    */
  private def dropProduced(execution: ExecutionRecord): Set[URI] = {
    val reused = reusedOf(execution)
    ExecutionTables
      .portTables(execution.workflowId, execution.executionId, execution.warehouse)
      .filterNot(table => reused.contains(ExecutionTables.resultOf(table)))
      .foreach(ExecutionTables.drop)
    ExecutionTables.dropNamed(
      execution.workflowId,
      execution.executionId,
      execution.warehouse,
      Seq(VFSResourceType.CONSOLE_MESSAGES)
    )
    if (reused.isEmpty) deleteBinaries(execution.eid)
    reused
  }

  /**
    * Drops the result table at `uri`, with the state table of its port, once no row names it.
    * If the execution that wrote it is expired or deleted and none of its results is named any
    * more, what was kept for them goes too: its large binaries, and the namespace of a deleted
    * one.
    */
  private def dropResult(uri: URI): Unit = {
    ExecutionTables.tablesOfResult(uri).foreach(ExecutionTables.drop)
    val named = VFSURIFactory.decodeURI(uri)
    val writer = named.executionId.id
    val written = ExecutionRecords.find(writer)
    val over = written.forall(_.resultsExpiredAtMs.nonEmpty)
    lazy val othersNamed = KeptResults.named(
      ExecutionTables
        .portTables(named.workflowId, named.executionId, named.warehouse)
        .map(ExecutionTables.resultOf)
        .toSet
    )
    if (over && othersNamed.isEmpty) {
      deleteBinaries(writer)
      if (written.isEmpty) access.dropEmptied(writer, named.warehouse)
    }
  }

  /**
    * The bytes of what an expired `execution` keeps: its log, its statistics, and the tables of
    * `reused`, its results that other executions reuse.
    */
  private def keptBytes(execution: ExecutionRecord, reused: Set[URI]): Long =
    (Seq(execution.logUri, execution.statisticsUri) ++
      reused.toSeq.flatMap(ExecutionTables.tablesOfResult)).map(ExecutionTables.storedBytes).sum

  /**
    * Deletes the replay log of execution `eid`, if its row names one, which it then no longer
    * does. A log that cannot be deleted is logged, and stays named.
    */
  private def deleteReplayLogOf(eid: Long): Unit =
    ExecutionRecords.replayLogOf(eid).foreach { location =>
      try {
        deleteReplayLog(location)
        ExecutionRecords.forgetReplayLog(eid)
      } catch {
        case NonFatal(failure) =>
          logger.warn(
            s"The replay log of execution $eid at $location could not be deleted, so it is left.",
            failure
          )
      }
    }
}
