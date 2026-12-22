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

import org.apache.texera.amber.core.storage.{VFSResourceType, VFSURIFactory}
import org.apache.texera.amber.core.workflow.OutputPort.OutputMode
import org.apache.texera.amber.core.workflow.cache.CacheKeyUtil
import org.apache.texera.amber.core.workflow.{
  CachedResult,
  GlobalPortIdentity,
  PhysicalPlan,
  ResultTable
}
import org.apache.texera.amber.util.serde.GlobalPortIdentitySerde
import org.apache.texera.amber.util.serde.GlobalPortIdentitySerde.SerdeOps
import org.apache.texera.dao.SqlServer
import org.apache.texera.dao.SqlServer.withTransaction
import org.apache.texera.dao.jooq.generated.Tables.{
  OPERATOR_PORT_EXECUTIONS,
  RESULT_VERSION,
  WORKFLOW_EXECUTIONS,
  WORKFLOW_VERSION
}
import org.apache.texera.resource.Results
import org.apache.texera.web.service.ExecutionsMetadataPersistService
import org.jooq.impl.DSL
import org.jooq.{Condition, DSLContext, Record}

import java.net.URI
import scala.jdk.CollectionConverters._
import scala.util.Try

/**
  * A result an execution keeps: its row of `operator_port_executions`.
  *
  * @param eid      the execution that keeps it
  * @param uri      the table that holds it, which is in the namespace of the execution that
  *                 wrote it: another one than `eid` when `eid` reuses the result
  * @param rowCount how many rows it holds, once they are counted: a result with a count is one
  *                 a later execution may reuse
  */
final case class KeptResult(
    eid: Long,
    port: GlobalPortIdentity,
    uri: URI,
    rowCount: Option[Long]
) {

  /** The execution that wrote the table, which the table's URI names. */
  def writer: Long = VFSURIFactory.decodeURI(uri).executionId.id

  /** Whether `eid` reuses the result of another execution for the port. */
  def isReused: Boolean = writer != eid
}

/**
  * A result an earlier execution keeps, or a version of a result the workflow keeps, found for an
  * output port of a plan: what the plan's execution reads in place of computing the port.
  *
  * @param eid     the execution whose row offers it, which may itself reuse it; for a version,
  *                the execution that wrote its table
  * @param uri     its result table
  * @param version the version of a result the workflow keeps that offers it, if a version does
  */
final case class SavedResult(
    eid: Long,
    port: GlobalPortIdentity,
    uri: URI,
    rowCount: Long,
    version: Option[Results.Version] = None
) {

  /** The result as a plan names it, by the location its result and its state hang off. */
  def cached: CachedResult = CachedResult(VFSURIFactory.portBaseOf(uri), Some(rowCount))

  /** The row that offers it. */
  def offeredBy: KeptResult = KeptResult(eid, port, uri, Some(rowCount))
}

/**
  * A result a new execution keeps, as its create records it: one it computes, or a saved one it
  * reads in place of computing the port.
  *
  * @param table   the port, its output mode, and the table that holds its result: the one the
  *                plan has the execution write, or the table of `reused`
  * @param keyHash the key of the port
  *                ([[org.apache.texera.amber.core.workflow.cache.CacheKeyUtil]]); None for a port
  *                whose result is never reused
  * @param reused  the saved result the execution reads for the port, whose table it names
  * @param keptAs  what the result is to the workflow, where the workflow keeps it: what the
  *                execution keeps of it becomes a version of the workflow's result once it is
  *                counted ([[KeptResults.recordVersions]])
  */
final case class ResultToKeep(
    table: ResultTable,
    keyHash: Option[String],
    reused: Option[SavedResult] = None,
    keptAs: Option[Results.KeptAs] = None
) {
  require(
    reused.forall(saved => saved.port == table.port && saved.uri == table.uri),
    s"a result that reuses a saved one names that one's table, got ${table.uri} for $reused"
  )
}

object ResultToKeep {

  /** The saved result `saved`, read by an execution in place of computing its port. */
  def reusing(
      saved: SavedResult,
      mode: OutputMode,
      keyHash: Option[String],
      keptAs: Option[Results.KeptAs] = None
  ): ResultToKeep =
    ResultToKeep(ResultTable(saved.port, saved.uri, mode), keyHash, Some(saved), keptAs)
}

/**
  * The rows of `operator_port_executions` at the Dashboard service: the results executions
  * keep, and with them the saved results a later execution finds to reuse. No computing unit
  * reads or writes a row.
  *
  * A result is found by the key of its output port, among the rows of the same workflow whose
  * executions the same user created, and else among the versions of the results the workflow
  * keeps, whoever made them ([[find]]). An execution names the table of
  * each saved result it reads in a row of its own ([[keep]]), whether or not its plan stores that
  * port: so a table may be named by several rows, every table an execution reads is named by a
  * row of that execution, and a table is dropped only once no row and no version names it. What
  * an execution keeps of a result the workflow keeps becomes a version of it, which never goes
  * ([[recordVersions]]). Whoever lets go of rows first stops offering them ([[withdraw]]), which
  * also says which tables nothing else names, drops those, and then deletes the rows
  * ([[delete]]).
  *
  * What changes which tables the rows and the versions of one workflow name is done one at a
  * time, under a lock of the workflow that a transaction holds: a row that names a saved result
  * is inserted only while a row or a version still offers that result, and a table is found
  * unnamed only while no such insert is under way. So nothing is left naming a table that was
  * dropped.
  */
object KeptResults {

  private def context: DSLContext = SqlServer.getInstance().createDSLContext()

  // The first key of the advisory locks taken here; the second is the workflow's id.
  private val LockClass = 0x6b657074

  /**
    * Takes the lock of workflow `wid` for the rest of `transaction`, waiting for whoever holds
    * it.
    */
  private def lock(transaction: DSLContext, wid: Long): Unit =
    transaction.fetch(
      "select pg_advisory_xact_lock(?, ?)",
      Int.box(LockClass),
      Int.box(Math.toIntExact(wid))
    )

  private def rowOf(eid: Long, port: GlobalPortIdentity): Condition =
    OPERATOR_PORT_EXECUTIONS.WORKFLOW_EXECUTION_ID
      .eq(Integer.valueOf(Math.toIntExact(eid)))
      .and(OPERATOR_PORT_EXECUTIONS.GLOBAL_PORT_ID.eq(port.serializeAsString))

  /** The result a row holds; None for a row that names no table of the lake. */
  private def resultOf(row: Record): Option[KeptResult] =
    Try {
      val result = KeptResult(
        row.get(OPERATOR_PORT_EXECUTIONS.WORKFLOW_EXECUTION_ID).longValue(),
        GlobalPortIdentitySerde.deserializeFromString(
          row.get(OPERATOR_PORT_EXECUTIONS.GLOBAL_PORT_ID)
        ),
        new URI(row.get(OPERATOR_PORT_EXECUTIONS.RESULT_URI)),
        Option(row.get(OPERATOR_PORT_EXECUTIONS.RESULT_COUNT)).map(_.longValue())
      )
      // Names an execution's table, or the row is none to go by.
      result.writer
      result
    }.toOption

  private val resultColumns = Seq(
    OPERATOR_PORT_EXECUTIONS.WORKFLOW_EXECUTION_ID,
    OPERATOR_PORT_EXECUTIONS.GLOBAL_PORT_ID,
    OPERATOR_PORT_EXECUTIONS.RESULT_URI,
    OPERATOR_PORT_EXECUTIONS.RESULT_COUNT
  )

  /** The results execution `eid` keeps. A row that names no table it could have is left out. */
  def of(eid: Long): Seq[KeptResult] =
    context
      .select(resultColumns: _*)
      .from(OPERATOR_PORT_EXECUTIONS)
      .where(
        OPERATOR_PORT_EXECUTIONS.WORKFLOW_EXECUTION_ID.eq(Integer.valueOf(Math.toIntExact(eid)))
      )
      .orderBy(OPERATOR_PORT_EXECUTIONS.GLOBAL_PORT_ID.asc())
      .fetch()
      .asScala
      .toSeq
      .flatMap(resultOf)

  /**
    * The key of each output port of `plan`, as its hash: what a saved result of the port is
    * found by ([[find]]). A plan's keys are those of the plan before its files are linked
    * ([[CacheKeyUtil]]). A plan with a loop has none: it executes regions more than once, each
    * time writing the ports it stores again, so no result of it stands for a port.
    */
  def keysOf(plan: PhysicalPlan): Map[GlobalPortIdentity, String] =
    if (plan.hasLoop) Map.empty
    else CacheKeyUtil.computeCacheKeys(plan).map { case (port, key) => port -> key.hash }

  /**
    * The saved result to reuse for each port of `keys`, where there is one: the newest row of an
    * execution of workflow `wid` that user `uid` created, of the same port and the same key,
    * whose rows are counted, whose execution still holds its results, and whose table is that
    * port's in `warehouse` or a version's; else the newest version of a result the workflow keeps
    * with the same key, whose table is that port's in whichever warehouse the run that made it
    * wrote into. Another user's rows are never found: they hold what that user's access to its
    * data read. A version is found whoever made it: the workflow keeps it for whoever runs it, and
    * a run that has the same key reads the same data. So a row that read a version is found
    * wherever the version's table is, as the version would be.
    *
    * @param before the execution the results are found for, which reads those of the
    *               executions created before it; None for the user's next one, which reads
    *               those of every execution there is
    * @param keys   the hash of each port's key ([[keysOf]])
    */
  def find(
      wid: Long,
      uid: Int,
      warehouse: Option[String],
      before: Option[Long],
      keys: Map[GlobalPortIdentity, String]
  ): Map[GlobalPortIdentity, SavedResult] =
    if (keys.isEmpty) Map.empty
    else {
      val newestFirst = context
        .select(
          OPERATOR_PORT_EXECUTIONS.WORKFLOW_EXECUTION_ID,
          OPERATOR_PORT_EXECUTIONS.GLOBAL_PORT_ID,
          OPERATOR_PORT_EXECUTIONS.RESULT_URI,
          OPERATOR_PORT_EXECUTIONS.RESULT_COUNT,
          OPERATOR_PORT_EXECUTIONS.CACHE_KEY_HASH
        )
        .from(OPERATOR_PORT_EXECUTIONS)
        .join(WORKFLOW_EXECUTIONS)
        .on(WORKFLOW_EXECUTIONS.EID.eq(OPERATOR_PORT_EXECUTIONS.WORKFLOW_EXECUTION_ID))
        .join(WORKFLOW_VERSION)
        .on(WORKFLOW_VERSION.VID.eq(WORKFLOW_EXECUTIONS.VID))
        .where(
          WORKFLOW_VERSION.WID
            .eq(Integer.valueOf(Math.toIntExact(wid)))
            .and(WORKFLOW_EXECUTIONS.UID.eq(Integer.valueOf(uid)))
            .and(
              before.fold(DSL.noCondition())(eid =>
                WORKFLOW_EXECUTIONS.EID.lt(Integer.valueOf(Math.toIntExact(eid)))
              )
            )
            .and(WORKFLOW_EXECUTIONS.RESULTS_EXPIRED_AT.isNull)
            .and(OPERATOR_PORT_EXECUTIONS.RESULT_COUNT.isNotNull)
            .and(OPERATOR_PORT_EXECUTIONS.CACHE_KEY_HASH.in(keys.values.toSet.asJava))
        )
        .orderBy(OPERATOR_PORT_EXECUTIONS.WORKFLOW_EXECUTION_ID.desc())
        .fetch()
        .asScala
        .toSeq
      val versions =
        Results.withKeys(context, Integer.valueOf(Math.toIntExact(wid)), keys.values.toSet)
      val ofVersions = versions.map(_.uri).toSet
      val byRow = keys.flatMap {
        case (port, hash) =>
          val serialized = port.serializeAsString
          newestFirst.iterator
            .filter(row =>
              row.get(OPERATOR_PORT_EXECUTIONS.GLOBAL_PORT_ID) == serialized &&
                row.get(OPERATOR_PORT_EXECUTIONS.CACHE_KEY_HASH) == hash
            )
            .flatMap(resultOf)
            .collectFirst {
              case KeptResult(eid, _, uri, Some(rowCount))
                  if isResultOf(uri, wid, port) && (isIn(uri, warehouse) || ofVersions(uri)) =>
                port -> SavedResult(eid, port, uri, rowCount)
            }
      }
      val rest = keys.filterNot { case (port, _) => byRow.contains(port) }
      byRow ++ rest.flatMap {
        case (port, hash) =>
          versions.iterator
            .filter(version => version.keyHash.contains(hash) && isResultOf(version.uri, wid, port))
            .map(version => version -> VFSURIFactory.decodeURI(version.uri).executionId.id)
            .collectFirst {
              case (version, writer) if before.forall(writer < _) =>
                port -> SavedResult(writer, port, version.uri, version.rowCount, Some(version))
            }
      }
    }

  /**
    * The version of a result workflow `wid` keeps that holds what each port computes under its
    * key: the newest version with the port's key that is a result of the port. A port none has
    * is left out. What a saved result found under the same key holds is that version's.
    *
    * @param keys the hash of each port's key ([[keysOf]])
    */
  def versionsWith(
      wid: Long,
      keys: Map[GlobalPortIdentity, String]
  ): Map[GlobalPortIdentity, Results.Version] = {
    val versions =
      Results.withKeys(context, Integer.valueOf(Math.toIntExact(wid)), keys.values.toSet)
    keys.flatMap {
      case (port, hash) =>
        versions
          .find(version => version.keyHash.contains(hash) && isResultOf(version.uri, wid, port))
          .map(port -> _)
    }
  }

  /** Whether `uri` is the result table of `port` in an execution of `wid`. */
  private def isResultOf(uri: URI, wid: Long, port: GlobalPortIdentity): Boolean =
    Try {
      val named = VFSURIFactory.decodeURI(uri)
      named.workflowId.id == wid && named.globalPortId.contains(port) &&
      named.resourceType == VFSResourceType.RESULT &&
      uri == VFSURIFactory.resultURI(VFSURIFactory.portBaseOf(uri))
    }.getOrElse(false)

  /** Whether `uri` is a table of `warehouse`. */
  private def isIn(uri: URI, warehouse: Option[String]): Boolean =
    Try(VFSURIFactory.decodeURI(uri).warehouse == warehouse).getOrElse(false)

  /**
    * Records the results execution `eid` of workflow `wid` keeps, a row each, in one
    * transaction, unless a saved result one of them reuses is offered no more. A result that
    * reuses a saved one names that one's table, with its row count, and the execution that
    * wrote it while that one has a row.
    *
    * @return false, with no row written, when a saved result is no longer offered by the row or
    *         the version it was found in: whoever let go of it may have dropped its table, so
    *         the execution's plan is to be made again
    */
  def keep(wid: Long, eid: Long, results: Seq[ResultToKeep]): Boolean =
    if (results.isEmpty) true
    else
      withTransaction(context) { transaction =>
        lock(transaction, wid)
        val offered = results.flatMap(_.reused).forall { saved =>
          saved.version match {
            case Some(version) =>
              transaction.fetchExists(
                RESULT_VERSION,
                RESULT_VERSION.RID
                  .eq(version.rid)
                  .and(RESULT_VERSION.VNO.eq(Integer.valueOf(version.vno)))
                  .and(RESULT_VERSION.RESULT_URI.eq(saved.uri.toString))
              )
            case None =>
              transaction.fetchExists(
                OPERATOR_PORT_EXECUTIONS,
                rowOf(saved.eid, saved.port)
                  .and(OPERATOR_PORT_EXECUTIONS.RESULT_URI.eq(saved.uri.toString))
                  .and(OPERATOR_PORT_EXECUTIONS.RESULT_COUNT.isNotNull)
              )
          }
        }
        if (offered) results.foreach(insert(transaction, eid, _))
        offered
      }

  private def insert(transaction: DSLContext, eid: Long, result: ResultToKeep): Unit = {
    val row = transaction
      .insertInto(OPERATOR_PORT_EXECUTIONS)
      .set(
        OPERATOR_PORT_EXECUTIONS.WORKFLOW_EXECUTION_ID,
        Integer.valueOf(Math.toIntExact(eid))
      )
      .set(OPERATOR_PORT_EXECUTIONS.GLOBAL_PORT_ID, result.table.port.serializeAsString)
      .set(
        OPERATOR_PORT_EXECUTIONS.OUTPUT_MODE,
        ExecutionsMetadataPersistService.outputModeEnumOf(result.table.mode)
      )
      .set(OPERATOR_PORT_EXECUTIONS.CACHE_KEY_HASH, result.keyHash.orNull)
      .set(OPERATOR_PORT_EXECUTIONS.RESULT_URI, result.table.uri.toString)
      .set(OPERATOR_PORT_EXECUTIONS.RESULT_NODE, result.keptAs.map(_.node).orNull)
      .set(OPERATOR_PORT_EXECUTIONS.RESULT_NAME, result.keptAs.map(_.name).orNull)
      .set(
        OPERATOR_PORT_EXECUTIONS.RESULT_SOURCES,
        result.keptAs.map(_.sources.toSeq.sorted.toArray).orNull
      )
    result.reused match {
      case None => row.execute()
      case Some(saved) =>
        val writer =
          Integer.valueOf(Math.toIntExact(VFSURIFactory.decodeURI(saved.uri).executionId.id))
        row
          .set(OPERATOR_PORT_EXECUTIONS.RESULT_COUNT, Long.box(saved.rowCount))
          // NULL once the execution that wrote the table has no row.
          .set(
            OPERATOR_PORT_EXECUTIONS.REUSED_FROM,
            DSL
              .select(WORKFLOW_EXECUTIONS.EID)
              .from(WORKFLOW_EXECUTIONS)
              .where(WORKFLOW_EXECUTIONS.EID.eq(writer))
          )
          .execute()
    }
  }

  /**
    * Records how many rows each of `counts`, results execution `eid` keeps, holds: from then on
    * a later execution may reuse them. A result that has a count keeps it.
    *
    * @return how many results were given their count
    */
  def count(eid: Long, counts: Map[GlobalPortIdentity, Long]): Int =
    counts.map {
      case (port, rows) =>
        context
          .update(OPERATOR_PORT_EXECUTIONS)
          .set(OPERATOR_PORT_EXECUTIONS.RESULT_COUNT, Long.box(rows))
          .where(rowOf(eid, port).and(OPERATOR_PORT_EXECUTIONS.RESULT_COUNT.isNull))
          .execute()
    }.sum

  /**
    * The results to let go of now that `execution` is closed. Of the results that the closed
    * executions of a workflow by one user keep for a port, the newest execution's stays: so
    * these are, for each port `execution` keeps a result of, the results of that port that its
    * user's closed executions of its workflow keep and a later closed one of them keeps too.
    * They are those of the executions before it, and its own where a later execution was
    * closed first.
    *
    * A result of another port, another user's, and one of an execution that is still open are
    * not among them: an open execution may be reading what it keeps.
    */
  def replacedBy(execution: ExecutionRecord): Seq[KeptResult] = {
    val wid = Integer.valueOf(Math.toIntExact(execution.wid))
    val uid = Integer.valueOf(execution.uid)
    val ports = context
      .select(OPERATOR_PORT_EXECUTIONS.GLOBAL_PORT_ID)
      .from(OPERATOR_PORT_EXECUTIONS)
      .where(
        OPERATOR_PORT_EXECUTIONS.WORKFLOW_EXECUTION_ID
          .eq(Integer.valueOf(Math.toIntExact(execution.eid)))
      )
    val later = OPERATOR_PORT_EXECUTIONS.as("later")
    val laterExecution = WORKFLOW_EXECUTIONS.as("later_execution")
    val laterVersion = WORKFLOW_VERSION.as("later_version")
    val keptLater = DSL
      .selectOne()
      .from(later)
      .join(laterExecution)
      .on(laterExecution.EID.eq(later.WORKFLOW_EXECUTION_ID))
      .join(laterVersion)
      .on(laterVersion.VID.eq(laterExecution.VID))
      .where(
        laterVersion.WID
          .eq(wid)
          .and(laterExecution.UID.eq(uid))
          .and(laterExecution.ENDED_AT.isNotNull)
          .and(laterExecution.EID.gt(WORKFLOW_EXECUTIONS.EID))
          .and(later.GLOBAL_PORT_ID.eq(OPERATOR_PORT_EXECUTIONS.GLOBAL_PORT_ID))
      )
    context
      .select(resultColumns: _*)
      .from(OPERATOR_PORT_EXECUTIONS)
      .join(WORKFLOW_EXECUTIONS)
      .on(WORKFLOW_EXECUTIONS.EID.eq(OPERATOR_PORT_EXECUTIONS.WORKFLOW_EXECUTION_ID))
      .join(WORKFLOW_VERSION)
      .on(WORKFLOW_VERSION.VID.eq(WORKFLOW_EXECUTIONS.VID))
      .where(
        WORKFLOW_VERSION.WID
          .eq(wid)
          .and(WORKFLOW_EXECUTIONS.UID.eq(uid))
          .and(WORKFLOW_EXECUTIONS.ENDED_AT.isNotNull)
          .and(OPERATOR_PORT_EXECUTIONS.GLOBAL_PORT_ID.in(ports))
          .and(DSL.exists(keptLater))
      )
      .orderBy(
        OPERATOR_PORT_EXECUTIONS.WORKFLOW_EXECUTION_ID.asc(),
        OPERATOR_PORT_EXECUTIONS.GLOBAL_PORT_ID.asc()
      )
      .fetch()
      .asScala
      .toSeq
      .flatMap(resultOf)
  }

  /**
    * Stops offering `results`, rows of executions of workflow `wid`, for reuse: none has a count
    * from then on, so no later execution finds one, and none that found one before keeps it
    * ([[keep]]).
    *
    * @return the tables of `results` that no other row and no version names: with their rows
    *         about to go ([[delete]]), nothing keeps them
    */
  def withdraw(wid: Long, results: Seq[KeptResult]): Set[URI] =
    if (results.isEmpty) Set.empty
    else
      withTransaction(context) { transaction =>
        lock(transaction, wid)
        results.foreach { result =>
          transaction
            .update(OPERATOR_PORT_EXECUTIONS)
            .setNull(OPERATOR_PORT_EXECUTIONS.RESULT_COUNT)
            .where(rowOf(result.eid, result.port))
            .execute()
        }
        val withdrawn = results.map(result => (result.eid, result.port.serializeAsString)).toSet
        val tables = results.map(_.uri).toSet
        val versioned = Results.named(transaction, tables)
        (tables -- versioned).filter { uri =>
          transaction
            .select(
              OPERATOR_PORT_EXECUTIONS.WORKFLOW_EXECUTION_ID,
              OPERATOR_PORT_EXECUTIONS.GLOBAL_PORT_ID
            )
            .from(OPERATOR_PORT_EXECUTIONS)
            .where(OPERATOR_PORT_EXECUTIONS.RESULT_URI.eq(uri.toString))
            .fetch()
            .asScala
            .forall(row => withdrawn.contains((row.value1().longValue(), row.value2())))
        }
      }

  /** Deletes the rows of `results`, once their tables that nothing else names are dropped. */
  def delete(results: Seq[KeptResult]): Unit =
    if (results.nonEmpty) {
      withTransaction(context) { transaction =>
        results.foreach { result =>
          transaction
            .deleteFrom(OPERATOR_PORT_EXECUTIONS)
            .where(rowOf(result.eid, result.port))
            .execute()
        }
      }
    }

  /**
    * Which of `uris`, result tables, a row names as the result an execution keeps, or a version
    * as what a run computed of a result a workflow keeps.
    */
  def named(uris: Set[URI]): Set[URI] =
    if (uris.isEmpty) Set.empty
    else
      context
        .selectDistinct(OPERATOR_PORT_EXECUTIONS.RESULT_URI)
        .from(OPERATOR_PORT_EXECUTIONS)
        .where(OPERATOR_PORT_EXECUTIONS.RESULT_URI.in(uris.map(_.toString).asJava))
        .fetch(OPERATOR_PORT_EXECUTIONS.RESULT_URI)
        .asScala
        .map(new URI(_))
        .toSet ++ Results.named(context, uris)

  /**
    * Makes what `execution` kept of each result its workflow keeps a version of that result
    * ([[Results.keep]]), as its create recorded the result ([[ResultToKeep.keptAs]]): each such
    * result it keeps that is counted, whether it computed or reused it. A version with the same
    * key is not made again; a result whose table has no columns to read is left out.
    *
    * @param columns the columns of the table at a URI, as the result service names them; None
    *                when there is no table there
    * @return the versions that hold what `execution` kept of them
    */
  def recordVersions(
      execution: ExecutionRecord,
      columns: URI => Option[Seq[Results.Column]]
  ): Seq[Results.Version] = {
    val kept = context
      .select(
        OPERATOR_PORT_EXECUTIONS.RESULT_URI,
        OPERATOR_PORT_EXECUTIONS.RESULT_COUNT,
        OPERATOR_PORT_EXECUTIONS.CACHE_KEY_HASH,
        OPERATOR_PORT_EXECUTIONS.RESULT_NODE,
        OPERATOR_PORT_EXECUTIONS.RESULT_NAME,
        OPERATOR_PORT_EXECUTIONS.RESULT_SOURCES,
        OPERATOR_PORT_EXECUTIONS.OUTPUT_MODE
      )
      .from(OPERATOR_PORT_EXECUTIONS)
      .where(
        OPERATOR_PORT_EXECUTIONS.WORKFLOW_EXECUTION_ID
          .eq(Integer.valueOf(Math.toIntExact(execution.eid)))
          .and(OPERATOR_PORT_EXECUTIONS.RESULT_NODE.isNotNull)
          .and(OPERATOR_PORT_EXECUTIONS.RESULT_COUNT.isNotNull)
      )
      .orderBy(OPERATOR_PORT_EXECUTIONS.GLOBAL_PORT_ID.asc())
      .fetch()
      .asScala
      .toSeq
      .flatMap { row =>
        val uri = new URI(row.value1())
        columns(uri).map { found =>
          (
            Results.KeptAs(row.value4(), row.value5(), Option(row.value6()).toSet.flatten),
            Results.Computed(
              Integer.valueOf(Math.toIntExact(execution.eid)),
              Integer.valueOf(execution.uid),
              uri,
              row.value2().longValue(),
              found,
              Option(row.value7()),
              Option(row.value3())
            )
          )
        }
      }
    if (kept.isEmpty) Seq.empty
    else
      withTransaction(context) { transaction =>
        lock(transaction, execution.wid)
        val wid = Integer.valueOf(Math.toIntExact(execution.wid))
        kept.map { case (as, computed) => Results.keep(transaction, wid, as, computed) }
      }
  }
}
