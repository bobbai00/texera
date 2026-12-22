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

import com.fasterxml.jackson.databind.JsonNode
import org.apache.texera.dao.jooq.generated.Tables.{
  DATASET_VERSION,
  LINEAGE,
  MODEL_VERSION,
  RESOURCE,
  RESULT_VERSION
}
import org.apache.texera.dao.jooq.generated.enums.{LineageRelationEnum, ResourceKindEnum}
import org.jooq.impl.DSL
import org.jooq.{DSLContext, Field, Row2, Table}

import scala.jdk.CollectionConverters._

/**
  * What a workflow version names, which the `lineage` table holds a row of for each operation that
  * names it: the versions of datasets, models and kept results its operations read, and the
  * repositories (external resources) whose code its operations were made from. The rows are
  * written with the version ([[record]]), from its content.
  *
  * What an operation names is what the workflow's reads say (WorkflowContents): a read of a
  * version node names that version, by its ids, with the file the read names; a read of a version
  * of a kept result names that version, by its ids; a read of an external resource node names the
  * repository, with the file and the function or class the code was made from. A read of a result
  * the workflow makes names nothing here: it is the workflow's own.
  */
object WorkflowLineage {

  /** A source an operation names. */
  sealed trait Source

  /** A version of a dataset, a model or a kept result the operation reads, or a file in it. */
  final case class Reads(rid: Int, vno: Int, file: Option[String]) extends Source

  /**
    * A place in a repository, an external resource, whose code the operation was made from.
    *
    * @param rid    the external resource
    * @param file   the file's path from the repository's root, where the read names one
    * @param symbol the function or class in the file, where the read names one
    */
  final case class MadeFrom(rid: Int, file: Option[String], symbol: Option[String]) extends Source

  /** A source an operation of a version names. */
  final case class Naming(operatorId: String, source: Source)

  /** A row of the lineage: a source that an operation of version `vid` names. */
  final case class Row(
      vid: Int,
      operatorId: String,
      relation: LineageRelationEnum,
      rid: Int,
      vno: Option[Int],
      file: Option[String],
      symbol: Option[String]
  )

  /**
    * What the operations of a workflow's content name, read by read, in the order of the reads,
    * each once. A read into an operation the content does not have names nothing.
    */
  def named(content: JsonNode): Seq[Naming] = named(WorkflowContents.graphOf(content))

  private def named(graph: WorkflowContents.Graph): Seq[Naming] = {
    val operations = graph.operations.map(_.id).toSet
    val versions = graph.versions.map(version => version.id -> version).toMap
    val kept = graph.resultVersions.map(version => version.id -> version).toMap
    val repositories = graph.externalResources.map(resource => resource.id -> resource).toMap
    graph.reads
      .filter(read => operations.contains(read.operation))
      .flatMap { read =>
        versions
          .get(read.resource)
          .map(version => Reads(version.rid, version.vno, read.file))
          .orElse(kept.get(read.resource).map(version => Reads(version.rid, version.vno, None)))
          .orElse(
            repositories.get(read.resource).map(from => MadeFrom(from.rid, read.file, read.symbol))
          )
          .map(Naming(read.operation, _))
      }
      .distinct
  }

  /**
    * Writes the rows of version `vid`, whose content is `content`: for each operation, each source
    * it names, once for each file and function of it the operation names. A version that is not
    * there has no row, nor has a repository that is no external resource. A row the version has
    * already is not written again. Call it in the transaction that inserts the version.
    *
    * @return how many rows it wrote
    */
  def record(ctx: DSLContext, vid: Integer, content: JsonNode): Int =
    record(ctx, vid, named(content))

  private def record(ctx: DSLContext, vid: Integer, named: Seq[Naming]): Int = {
    // An operation whose id is longer than the column has no row, rather than its save failing.
    val longest = LINEAGE.OPERATOR_ID.getDataType.length
    val naming = named.filter(_.operatorId.length <= longest)
    val versions =
      existing(ctx, naming.collect { case Naming(_, read: Reads) => read.rid -> read.vno })
    val repositories =
      externalResources(ctx, naming.collect { case Naming(_, from: MadeFrom) => from.rid })
    val rows = naming.flatMap {
      case Naming(operatorId, Reads(rid, vno, file)) =>
        Option.when(versions.contains(rid -> vno))(
          Row(vid, operatorId, LineageRelationEnum.READS, rid, Some(vno), file, None)
        )
      case Naming(operatorId, MadeFrom(rid, file, symbol)) =>
        Option.when(repositories.contains(rid))(
          Row(vid, operatorId, LineageRelationEnum.MADE_FROM, rid, None, file, symbol)
        )
    }
    if (rows.isEmpty) 0
    else
      rows
        .foldLeft(
          ctx.insertInto(
            LINEAGE,
            LINEAGE.VID,
            LINEAGE.OPERATOR_ID,
            LINEAGE.RELATION,
            LINEAGE.RID,
            LINEAGE.VNO,
            LINEAGE.FILE,
            LINEAGE.SYMBOL
          )
        ) { (insert, row) =>
          insert.values(
            vid,
            row.operatorId,
            row.relation,
            Int.box(row.rid),
            row.vno.map(Int.box).orNull,
            row.file.orNull,
            row.symbol.orNull
          )
        }
        .onConflictDoNothing()
        .execute()
  }

  /** The rows of these workflow versions, by version, then operation, then source, file, function. */
  def rowsOf(ctx: DSLContext, vids: Iterable[Integer]): Seq[Row] = {
    val wanted = vids.filter(_ != null).toSet
    if (wanted.isEmpty) Seq.empty
    else
      ctx
        .select(
          LINEAGE.VID,
          LINEAGE.OPERATOR_ID,
          LINEAGE.RELATION,
          LINEAGE.RID,
          LINEAGE.VNO,
          LINEAGE.FILE,
          LINEAGE.SYMBOL
        )
        .from(LINEAGE)
        .where(LINEAGE.VID.in(wanted.asJava))
        .orderBy(
          LINEAGE.VID.asc(),
          LINEAGE.OPERATOR_ID.asc(),
          LINEAGE.RID.asc(),
          LINEAGE.VNO.asc(),
          LINEAGE.FILE.asc(),
          LINEAGE.SYMBOL.asc()
        )
        .fetch()
        .asScala
        .map(row =>
          Row(
            row.value1().intValue,
            row.value2(),
            row.value3(),
            row.value4().intValue,
            Option(row.value5()).map(_.intValue),
            Option(row.value6()),
            Option(row.value7())
          )
        )
        .toSeq
  }

  /** The version table of a dataset, a model and a kept result, by the columns of a version's ids. */
  private val versionTables: Seq[(Table[_], Field[Integer], Field[Integer])] = Seq(
    (DATASET_VERSION, DATASET_VERSION.DID, DATASET_VERSION.VNO),
    (MODEL_VERSION, MODEL_VERSION.MID, MODEL_VERSION.VNO),
    (RESULT_VERSION, RESULT_VERSION.RID, RESULT_VERSION.VNO)
  )

  /** Which of `versions`, each by its rid and its vno, are there: a query for each kind. */
  private def existing(ctx: DSLContext, versions: Seq[(Int, Int)]): Set[(Int, Int)] =
    if (versions.isEmpty) Set.empty
    else {
      val asked: Seq[Row2[Integer, Integer]] =
        versions.distinct.map { case (rid, vno) => DSL.row(Int.box(rid), Int.box(vno)) }
      versionTables.flatMap {
        case (table, rid, vno) =>
          ctx
            .select(rid, vno)
            .from(table)
            .where(DSL.row(rid, vno).in(asked.asJava))
            .fetch()
            .asScala
            .map(row => row.value1().intValue -> row.value2().intValue)
      }.toSet
    }

  /** Which of `rids` are external resources. */
  private def externalResources(ctx: DSLContext, rids: Seq[Int]): Set[Int] =
    if (rids.isEmpty) Set.empty
    else
      ctx
        .select(RESOURCE.RID)
        .from(RESOURCE)
        .where(RESOURCE.RID.in(rids.distinct.map(Int.box).asJava))
        .and(RESOURCE.KIND.eq(ResourceKindEnum.EXTERNAL_RESOURCE))
        .fetch(RESOURCE.RID)
        .asScala
        .map(_.intValue)
        .toSet
}
