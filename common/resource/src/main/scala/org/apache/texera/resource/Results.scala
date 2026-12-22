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

package org.apache.texera.resource

import com.fasterxml.jackson.core.`type`.TypeReference
import com.fasterxml.jackson.databind.ObjectMapper
import org.apache.texera.dao.jooq.generated.Tables.{RESULT, RESULT_SOURCE, RESULT_VERSION}
import org.apache.texera.dao.jooq.generated.enums.{OutputModeEnum, ResourceKindEnum}
import org.jooq.{DSLContext, JSONB, Record}

import java.net.URI
import java.sql.Timestamp
import scala.collection.mutable
import scala.jdk.CollectionConverters._

/**
  * The results workflows keep (design/workflow-graph.md, "Step 3"): resources of the kind
  * RESULT. Each is the result of one node of its workflow, and has a version for each run that
  * computed it anew, and the resources it was made from, which say who may read it
  * ([[ResourceAccess]]).
  *
  * A result is made by the first run that computes it, and a version by each later run whose key
  * no version has ([[keep]]). A version never changes, and nothing expires it.
  */
object Results {

  /** A column of a version, as the engine names it and its type. */
  final case class Column(attributeName: String, attributeType: String)

  /**
    * A version of a kept result: what one run computed.
    *
    * @param eid        the run that computed it; None once that run is deleted
    * @param creator    who asked for that run
    * @param uri        the table that holds its rows
    * @param outputMode how the run wrote it, where its row said
    * @param keyHash    the key of the port it was computed for; None for a run of a plan with a
    *                   loop, which has no keys
    */
  final case class Version(
      rid: Integer,
      vno: Int,
      eid: Option[Integer],
      creator: Integer,
      creationTime: Timestamp,
      uri: URI,
      rowCount: Long,
      columns: Seq[Column],
      outputMode: Option[OutputModeEnum],
      keyHash: Option[String]
  )

  /**
    * What a run that computes a result the workflow keeps makes of it, as the run's workflow had
    * it: the result's node, the name a result made from it takes, and the resources it was made
    * from (`result_source`), its workflow among them.
    */
  final case class KeptAs(node: String, name: String, sources: Set[Integer])

  /**
    * What a run computed of a result its workflow keeps, to keep as a version ([[keep]]).
    *
    * @param keyHash the key of its port; None for a run of a plan with a loop
    */
  final case class Computed(
      eid: Integer,
      creator: Integer,
      uri: URI,
      rowCount: Long,
      columns: Seq[Column],
      outputMode: Option[OutputModeEnum],
      keyHash: Option[String]
  )

  private val json = new ObjectMapper()
  private val columnsType = new TypeReference[java.util.List[java.util.Map[String, String]]]() {}

  private def columnsOf(stored: JSONB): Seq[Column] =
    json
      .readValue(stored.data(), columnsType)
      .asScala
      .map(column => Column(column.get("attributeName"), column.get("attributeType")))
      .toSeq

  private def stored(columns: Seq[Column]): JSONB =
    JSONB.jsonb(
      json.writeValueAsString(
        columns
          .map(column =>
            Map(
              "attributeName" -> column.attributeName,
              "attributeType" -> column.attributeType
            ).asJava
          )
          .asJava
      )
    )

  private def versionIn(row: Record): Version =
    Version(
      row.get(RESULT_VERSION.RID),
      row.get(RESULT_VERSION.VNO).intValue,
      Option(row.get(RESULT_VERSION.EID)),
      row.get(RESULT_VERSION.CREATOR_UID),
      row.get(RESULT_VERSION.CREATION_TIME),
      new URI(row.get(RESULT_VERSION.RESULT_URI)),
      row.get(RESULT_VERSION.ROW_COUNT).longValue,
      columnsOf(row.get(RESULT_VERSION.COLUMNS)),
      Option(row.get(RESULT_VERSION.OUTPUT_MODE)),
      Option(row.get(RESULT_VERSION.KEY_HASH))
    )

  /**
    * What a run of workflow `wid` makes of each result its content keeps, by the operation and the
    * output port that make it.
    *
    * A result is named after the operation that makes it, by the name the operation goes by on
    * the workflow, else its operator type, and, where the operation makes several results, its
    * output too ("Filter, output 2"). It was made from the workflow and from each version of a
    * dataset or of a model and each external resource read upstream of its operation, through the
    * results and the operations in between; and, for each version of a result read upstream, from
    * what that result was made from.
    */
  def keptAs(
      ctx: DSLContext,
      wid: Integer,
      graph: WorkflowContents.Graph
  ): Map[(String, Int), KeptAs] = {
    val operations = graph.operations.map(operation => operation.id -> operation).toMap
    val made = graph.results.groupBy(_.operation).view.mapValues(_.size).toMap
    val resources = resourcesOf(graph)
    val readResults = graph.resultVersions.map(version => version.id -> Int.box(version.rid)).toMap
    val sourcesOfRead =
      readResults.values.toSet.map((rid: Integer) => rid -> sources(ctx, rid)).toMap
    graph.results
      .filter(_.kept)
      .map { result =>
        val operation = operations.get(result.operation)
        val named = operation
          .flatMap(node => node.name.filter(_.trim.nonEmpty).orElse(node.operatorType))
          .getOrElse(result.operation)
        val name =
          if (made.getOrElse(result.operation, 0) > 1) s"$named, output ${result.port + 1}"
          else named
        val upstream = upstreamOf(graph, result.operation)
        val throughResults =
          upstream.flatMap(readResults.get).flatMap(sourcesOfRead.getOrElse(_, Set.empty))
        (result.operation, result.port) ->
          KeptAs(result.id, name, upstream.flatMap(resources.get) ++ throughResults + wid)
      }
      .toMap
  }

  // The nodes of the versions and the external resources a workflow reads, their rids by their ids.
  private def resourcesOf(graph: WorkflowContents.Graph): Map[String, Integer] =
    graph.versions.map(version => version.id -> Int.box(version.rid)).toMap ++
      graph.externalResources.map(resource => resource.id -> Int.box(resource.rid))

  // The nodes read into `operation` and into every operation upstream of it that are no results
  // of its workflow, by their ids: the versions, the external resources and the versions of
  // results.
  private def upstreamOf(graph: WorkflowContents.Graph, operation: String): Set[String] = {
    val readsInto = graph.reads.groupBy(_.operation)
    val makers = graph.makers
    val visited = mutable.Set.empty[String]
    val pending = mutable.Stack(operation)
    val found = mutable.Set.empty[String]
    while (pending.nonEmpty) {
      val next = pending.pop()
      if (visited.add(next)) {
        readsInto.getOrElse(next, Nil).foreach { read =>
          makers.get(read.resource) match {
            case Some(maker) => pending.push(maker)
            case None        => found += read.resource
          }
        }
      }
    }
    found.toSet
  }

  /** The rid of the result that workflow `wid` keeps for its node `node`, if it keeps one. */
  def find(ctx: DSLContext, wid: Integer, node: String): Option[Integer] =
    Option(
      ctx
        .select(RESULT.RID)
        .from(RESULT)
        .where(RESULT.WID.eq(wid).and(RESULT.NODE.eq(node)))
        .fetchOne()
    ).map(_.value1())

  /** The results workflow `wid` keeps, each by its node: its rid. */
  def of(ctx: DSLContext, wid: Integer): Map[String, Integer] =
    ctx
      .select(RESULT.NODE, RESULT.RID)
      .from(RESULT)
      .where(RESULT.WID.eq(wid))
      .fetch()
      .asScala
      .map(row => row.value1() -> row.value2())
      .toMap

  /** The workflow result `rid` is kept in and its node there; None for no result, or one whose workflow is gone. */
  def keptBy(ctx: DSLContext, rid: Integer): Option[(Integer, String)] =
    Option(ctx.select(RESULT.WID, RESULT.NODE).from(RESULT).where(RESULT.RID.eq(rid)).fetchOne())
      .flatMap(row => Option(row.value1()).map(_ -> row.value2()))

  /** The versions of result `rid`, newest first. */
  def versions(ctx: DSLContext, rid: Integer): Seq[Version] =
    ctx
      .selectFrom(RESULT_VERSION)
      .where(RESULT_VERSION.RID.eq(rid))
      .orderBy(RESULT_VERSION.VNO.desc())
      .fetch()
      .asScala
      .map(versionIn)
      .toSeq

  /** Version `vno` of result `rid`. */
  def version(ctx: DSLContext, rid: Integer, vno: Int): Option[Version] =
    Option(
      ctx
        .selectFrom(RESULT_VERSION)
        .where(RESULT_VERSION.RID.eq(rid).and(RESULT_VERSION.VNO.eq(Integer.valueOf(vno))))
        .fetchOne()
    ).map(versionIn)

  /**
    * The versions of the results workflow `wid` keeps whose key is among `keyHashes`, newest
    * first: what a run of the workflow may read in place of computing a port.
    */
  def withKeys(ctx: DSLContext, wid: Integer, keyHashes: Set[String]): Seq[Version] =
    if (keyHashes.isEmpty) Seq.empty
    else
      ctx
        .select(RESULT_VERSION.fields(): _*)
        .from(RESULT_VERSION)
        .join(RESULT)
        .on(RESULT.RID.eq(RESULT_VERSION.RID))
        .where(RESULT.WID.eq(wid).and(RESULT_VERSION.KEY_HASH.in(keyHashes.asJava)))
        .orderBy(RESULT_VERSION.RVID.desc())
        .fetch()
        .asScala
        .map(versionIn)
        .toSeq

  /** Which of `uris`, result tables, a version names. */
  def named(ctx: DSLContext, uris: Set[URI]): Set[URI] =
    if (uris.isEmpty) Set.empty
    else
      ctx
        .selectDistinct(RESULT_VERSION.RESULT_URI)
        .from(RESULT_VERSION)
        .where(RESULT_VERSION.RESULT_URI.in(uris.map(_.toString).asJava))
        .fetch(RESULT_VERSION.RESULT_URI)
        .asScala
        .map(new URI(_))
        .toSet

  /** Which of `uris`, result tables, a version of a result `uid` may read holds. */
  def readableBy(ctx: DSLContext, uris: Set[URI], uid: Integer): Set[URI] =
    if (uris.isEmpty) Set.empty
    else
      ctx
        .select(RESULT_VERSION.RID, RESULT_VERSION.RESULT_URI)
        .from(RESULT_VERSION)
        .where(RESULT_VERSION.RESULT_URI.in(uris.map(_.toString).asJava))
        .fetch()
        .asScala
        .filter(row =>
          ResourceAccess.levelOf(ctx, row.value1, uid, ResourceKindEnum.RESULT) >= AccessLevel.Read
        )
        .map(row => new URI(row.value2))
        .toSet

  /** What result `rid` was made from: the rids of its sources, its workflow among them. */
  def sources(ctx: DSLContext, rid: Integer): Set[Integer] =
    ctx
      .select(RESULT_SOURCE.SOURCE)
      .from(RESULT_SOURCE)
      .where(RESULT_SOURCE.RID.eq(rid))
      .fetch(RESULT_SOURCE.SOURCE)
      .asScala
      .toSet

  /**
    * Keeps what a run of workflow `wid` computed of a result the workflow keeps, as `kept` says
    * it, in the transaction `ctx` is in: the result is made, owned by whoever asked for the run,
    * if the workflow keeps none for the node yet; what it was made from takes in `kept`'s
    * sources; and a version is added, numbered one more than its newest, unless one has the
    * run's key. Two runs that keep results of one workflow at once do so one after the other.
    *
    * @return the version that holds what the run computed: the new one, or the one with its key
    */
  def keep(ctx: DSLContext, wid: Integer, kept: KeptAs, computed: Computed): Version = {
    // Of two runs that would make the workflow's result for a node, the second finds the first's.
    Versions.lock(ctx, wid)
    val rid = find(ctx, wid, kept.node).getOrElse {
      val made = Resources.create(ctx, ResourceKindEnum.RESULT, kept.name, computed.creator)
      ctx
        .insertInto(RESULT)
        .set(RESULT.RID, made)
        .set(RESULT.WID, wid)
        .set(RESULT.NODE, kept.node)
        .execute()
      made
    }
    kept.sources.foreach { source =>
      ctx
        .insertInto(RESULT_SOURCE)
        .set(RESULT_SOURCE.RID, rid)
        .set(RESULT_SOURCE.SOURCE, source)
        .onConflictDoNothing()
        .execute()
    }
    val same = computed.keyHash.flatMap(key => versions(ctx, rid).find(_.keyHash.contains(key)))
    same.getOrElse {
      val vno = Versions.next(ctx, rid, RESULT_VERSION.RID, RESULT_VERSION.VNO)
      ctx
        .insertInto(RESULT_VERSION)
        .set(RESULT_VERSION.RID, rid)
        .set(RESULT_VERSION.VNO, vno)
        .set(RESULT_VERSION.EID, computed.eid)
        .set(RESULT_VERSION.CREATOR_UID, computed.creator)
        .set(RESULT_VERSION.RESULT_URI, computed.uri.toString)
        .set(RESULT_VERSION.ROW_COUNT, Long.box(computed.rowCount))
        .set(RESULT_VERSION.COLUMNS, stored(computed.columns))
        .set(RESULT_VERSION.OUTPUT_MODE, computed.outputMode.orNull)
        .set(RESULT_VERSION.KEY_HASH, computed.keyHash.orNull)
        .execute()
      version(ctx, rid, vno.intValue).get
    }
  }
}
