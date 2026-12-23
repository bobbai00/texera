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

package org.apache.texera.catalog

import com.fasterxml.jackson.databind.{JsonNode, ObjectMapper}
import org.apache.texera.catalog.model.{
  Lineage,
  LineageEdge,
  LineageEnd,
  LineageExecution,
  LineageOutcome,
  LineagePart,
  LineageRelation,
  LineageResource,
  LineageResult,
  LineageUnit,
  LineageVersion
}
import org.apache.texera.catalog.resource.{KindNames, Views}
import org.apache.texera.dao.WorkflowExecutionStatus
import org.apache.texera.dao.jooq.generated.Tables.{
  DATASET_VERSION,
  LINEAGE,
  MODEL_VERSION,
  OPERATOR_EXECUTIONS,
  OPERATOR_PORT_EXECUTIONS,
  RESULT,
  RESULT_VERSION,
  WORKFLOW_COMPUTING_UNIT,
  WORKFLOW_EXECUTIONS,
  WORKFLOW_VERSION
}
import org.apache.texera.dao.jooq.generated.enums.{LineageRelationEnum, ResourceKindEnum}
import org.apache.texera.dao.jooq.generated.tables.records.ResourceRecord
import org.apache.texera.resource.{AccessLevel, WorkflowContents, WorkflowLineage}
import org.jooq.impl.{DSL, SQLDataType}
import org.jooq.{Condition, DSLContext, Field, Record, Table}

import java.sql.Timestamp
import scala.annotation.tailrec
import scala.jdk.CollectionConverters._
import scala.util.Try

/**
  * The lineage of a resource: what it came from and what came of it, version by version, as it is
  * recorded. What a workflow version reads and was made from is in the rows of the `lineage` table
  * its save wrote ([[WorkflowLineage]]); an execution executes a workflow version and keeps
  * results.
  *
  *  - A workflow: its versions that have executions, and its newest; all that they name; and the
  *    results its executions kept.
  *  - A dataset, a model or a repository: what came of it alone. The versions that name it, of the
  *    workflows the caller may read: those that have executions, and each workflow's newest; and
  *    of the results their executions kept, the ones of an operator that names it or of one its
  *    data flowed into. What else those versions name is on their workflow's lineage. A dataset's
  *    or a model's newest version is on it as well.
  *  - Another kind: the resource alone.
  *
  * A workflow version on the graph comes with the newest [[MostExecutions]] of its executions,
  * counting the others. A version saved on the way and never executed made nothing, and is not
  * there unless it is its workflow's newest.
  *
  * What an operator is called and what its data flowed into are told by the version its
  * executions ran, as it was saved: an operation that is not disabled reads the results that others
  * that are not disabled make. An operator of a version is executed when an execution of it on the
  * graph recorded that the operator completed, computed or reused, or failed (`operator_executions`,
  * design/workflow-graph.md, "Step 4"): one stopped before it ended, or of an execution still under
  * way, is not, yet. An execution keeps the results of the operators nothing follows, of those whose
  * results are viewed and of those it reuses (a row of `operator_port_executions` with its row
  * count), and lets go of an older execution's result once a newer one by the same user keeps the
  * same port, but for a version of a kept result it became (`result_version`), which stays among
  * the execution's results with its rows: an execution may be on the graph with no result.
  *
  * A source the caller may not read stays where a version they may read names it, without its
  * name, its versions' names or who made them. A unit is shown only to whoever may see it
  * ([[Catalog.findAll]]).
  */
object Lineages {

  /** How many executions of a workflow version the graph has, the newest; it counts the rest. */
  val MostExecutions = 3

  /** A workflow version on the graph. */
  private case class FlowVersion(vid: Int, wid: Int, vno: Int, creationTime: Timestamp)

  /** An execution on the graph. */
  private case class Run(
      eid: Int,
      version: FlowVersion,
      uid: Integer,
      cuid: Option[Integer],
      name: String,
      outcome: Option[Short],
      startedAt: Timestamp,
      endedAt: Option[Timestamp],
      agent: Option[String],
      approver: Option[Integer]
  )

  /** A result an execution kept: what an output port of an operator gave. */
  private case class Kept(
      eid: Int,
      operatorId: String,
      port: Int,
      rows: Long,
      reusedFrom: Option[Int]
  )

  /** A version of a kept result an execution made: of the result of its workflow's `node`. */
  private case class Made(eid: Int, node: String, rows: Long)

  /** A version of a dataset or a model on the graph. */
  private case class SourceVersion(id: Int, name: String, creator: Integer, creationTime: Timestamp)

  /** An operator of a workflow version as the version has it: where it is, and its name. */
  private case class Operator(position: Int, name: String)

  /**
    * A workflow version as the graph reads it: its operators, the operators that feed each, by the
    * results each reads, between operators that are not disabled, which an execution executes, and
    * the operator and port of each of its results, by the result's node.
    */
  private case class Flow(
      operators: Map[String, Operator],
      feeding: Map[String, Set[String]],
      results: Map[String, (String, Int)]
  ) {

    /** The operators of `kept`, and every operator whose data flowed into one of them. */
    def upstreamOf(kept: Set[String]): Set[String] = {
      @tailrec
      def reach(found: Set[String], last: Set[String]): Set[String] = {
        val more = last.flatMap(feeding.getOrElse(_, Set.empty)) -- found
        if (more.isEmpty) found else reach(found ++ more, more)
      }
      reach(kept, kept)
    }
  }

  /** A kind's version table. */
  private case class VersionTable(
      table: Table[_ <: Record],
      resource: Field[Integer],
      vno: Field[Integer],
      id: Field[Integer],
      name: Field[String],
      creator: Field[Integer],
      creationTime: Field[Timestamp]
  )

  private val versionTables: Map[ResourceKindEnum, VersionTable] = Map(
    ResourceKindEnum.DATASET -> VersionTable(
      DATASET_VERSION,
      DATASET_VERSION.DID,
      DATASET_VERSION.VNO,
      DATASET_VERSION.DVID,
      DATASET_VERSION.NAME,
      DATASET_VERSION.CREATOR_UID,
      DATASET_VERSION.CREATION_TIME
    ),
    ResourceKindEnum.MODEL -> VersionTable(
      MODEL_VERSION,
      MODEL_VERSION.MID,
      MODEL_VERSION.VNO,
      MODEL_VERSION.MVID,
      MODEL_VERSION.NAME,
      MODEL_VERSION.CREATOR_UID,
      MODEL_VERSION.CREATION_TIME
    ),
    // A version of a kept result has no name: it goes by its number.
    ResourceKindEnum.RESULT -> VersionTable(
      RESULT_VERSION,
      RESULT_VERSION.RID,
      RESULT_VERSION.VNO,
      RESULT_VERSION.RVID,
      DSL.castNull(SQLDataType.VARCHAR),
      RESULT_VERSION.CREATOR_UID,
      RESULT_VERSION.CREATION_TIME
    )
  )

  private val json = new ObjectMapper()

  /** The lineage of `subject` as `uid` sees it, who may read `subject`: the caller checks that. */
  def of(ctx: DSLContext, subject: ResourceRecord, uid: Integer): Lineage = {
    val rid = subject.getRid.intValue
    // The workflow versions on the graph, the newest first.
    val shown = (subject.getKind match {
      case ResourceKindEnum.WORKFLOW => versionsOf(ctx, rid)
      case ResourceKindEnum.DATASET | ResourceKindEnum.MODEL | ResourceKindEnum.EXTERNAL_RESOURCE =>
        versionsNaming(ctx, rid, uid)
      case _ => Seq.empty
    }).sortBy(version => (-version.creationTime.getTime, -version.vid))

    val flows = flowsOf(ctx, shown.map(_.vid))
    def operatorOf(version: FlowVersion, operatorId: String): Option[Operator] =
      flows.get(version.vid).flatMap(_.operators.get(operatorId))
    def operatorName(version: FlowVersion, operatorId: String): String =
      operatorOf(version, operatorId).map(_.name).getOrElse(operatorId)
    def upstreamOf(version: FlowVersion, operatorIds: Set[String]): Set[String] =
      flows.get(version.vid).fold(operatorIds)(_.upstreamOf(operatorIds))

    // A workflow's graph has all that its versions name and all that its executions kept; another
    // resource's has, of those, only what names the resource and what came of it.
    val ofWorkflow = subject.getKind == ResourceKindEnum.WORKFLOW

    // What each version names, by the operators in the order the version has them.
    val rows = WorkflowLineage
      .rowsOf(ctx, shown.map(version => Int.box(version.vid)))
      .filter(row => ofWorkflow || row.rid == rid)
      .groupBy(_.vid)
    def namedBy(version: FlowVersion): Seq[WorkflowLineage.Row] =
      rows
        .getOrElse(version.vid, Seq.empty)
        .sortBy(row =>
          (operatorOf(version, row.operatorId).fold(Int.MaxValue)(_.position), row.operatorId)
        )

    val (runs, counts) = executionsOf(ctx, shown)
    // The results on the graph, by the execution that kept them: what its ports still give, and
    // each version of a kept result it made whose port gave way to a later execution's since.
    val eids = runs.map(_.eid)
    val given = resultsOf(ctx, eids).groupBy(_.eid).withDefaultValue(Seq.empty)
    val made = versionsMadeBy(ctx, eids).groupBy(_.eid).withDefaultValue(Seq.empty)
    val keptBy = runs.map { run =>
      val ports = given(run.eid).map(result => (result.operatorId, result.port)).toSet
      val versions = for {
        version <- made(run.eid)
        (operatorId, port) <- flows.get(run.version.vid).flatMap(_.results.get(version.node))
        if !ports((operatorId, port))
      } yield Kept(run.eid, operatorId, port, version.rows, None)
      val naming = namedBy(run.version).map(_.operatorId).toSet
      def cameOfSubject(result: Kept): Boolean =
        upstreamOf(run.version, Set(result.operatorId)).exists(naming)
      run.eid -> (given(run.eid) ++ versions)
        .filter(result => ofWorkflow || cameOfSubject(result))
        .sortBy(result => (result.operatorId, result.port))
    }.toMap
    // What each version's executions on the graph executed, as they recorded it.
    val executed = executedOf(ctx, runs)

    // What else is on the graph, with what the caller may do with each, read at once: the
    // workflows, the sources and the units.
    val found = Catalog.findAll(
      ctx,
      (rid +: (shown.map(_.wid) ++ rows.values.flatten.map(_.rid))).distinct.map(Int.box) ++
        runs.flatMap(_.cuid).distinct,
      uid
    )
    def readable(of: Int): Boolean = found.get(of).exists(_._2.level >= AccessLevel.Read)
    def kindOf(of: Int): Option[ResourceKindEnum] = found.get(of).map(_._1.getKind)

    // The versions of datasets, models and kept results on the graph: those named, and the
    // subject's newest.
    val sourceVersions = versionsOfSources(
      ctx,
      (rows.values.flatten.flatMap(row => row.vno.map(row.rid -> _)) ++
        newestVersionOf(ctx, subject).map(rid -> _)).toSeq.distinct.flatMap {
        case (of, vno) => kindOf(of).map(kind => (kind, of, vno))
      }
    )

    // An arrow from each source a version names, with the operators that name it. One from a
    // resource or a version that is not there is not drawn.
    val edges = shown.flatMap { version =>
      val named = namedBy(version).filter(row =>
        kindOf(row.rid).isDefined && row.vno.forall(vno => sourceVersions.contains((row.rid, vno)))
      )
      val bySource = named.groupBy(row => (row.rid, row.vno, row.relation))
      named.map(row => (row.rid, row.vno, row.relation)).distinct.map {
        case source @ (from, vno, relation) =>
          // A part is an operator with what it names of the source: an operator made from two
          // functions of a file is two parts, one for each.
          val parts =
            bySource(source).distinctBy(row => (row.operatorId, row.file, row.symbol)).map { row =>
              new LineagePart()
                .operatorId(row.operatorId)
                .operatorName(operatorName(version, row.operatorId))
                ._file(row.file.orNull)
                .symbol(row.symbol.orNull)
                .executed(executed.getOrElse(version.vid, Set.empty).contains(row.operatorId))
            }
          new LineageEdge()
            .from(new LineageEnd().rid(from).vno(vno.map(Int.box).orNull))
            .to(new LineageEnd().rid(version.wid).vno(version.vno))
            .relation(relationOf(relation))
            .executed(parts.exists(_.getExecuted.booleanValue))
            .parts(parts.asJava)
      }
    }

    val people = Catalog.people(
      ctx,
      runs.flatMap(run => run.uid +: run.approver.toSeq) ++ sourceVersions.collect {
        case ((of, _), version) if readable(of) => version.creator
      }
    )
    val pins = ExternalResources.pins(
      ctx,
      found.keys.toSeq.filter(of =>
        readable(of) && kindOf(of).contains(ResourceKindEnum.EXTERNAL_RESOURCE)
      )
    )

    def workflowVersions(wid: Int): Seq[LineageVersion] =
      shown
        .filter(_.wid == wid)
        .sortBy(-_.vno)
        .map(version =>
          new LineageVersion()
            .vno(version.vno)
            .id(version.vid)
            .creationTime(Views.time(version.creationTime))
            .executions(Int.box(counts.getOrElse(version.vid, 0)))
        )
    def versionsOfSource(source: Int, named: Boolean): Seq[LineageVersion] =
      sourceVersions.toSeq
        .collect { case ((of, vno), version) if of == source => vno -> version }
        .sortBy(-_._1)
        .map {
          case (vno, version) =>
            val view = new LineageVersion()
              .vno(vno)
              .id(version.id)
              .creationTime(Views.time(version.creationTime))
            if (named)
              view.name(version.name).createdBy(people.get(version.creator).map(_.name).orNull)
            else view
        }
    def resourceOf(of: Int): LineageResource = {
      val resource = found.get(of).map(_._1).getOrElse(subject)
      // The subject is the caller's to read, which the caller checked.
      val named = of == rid || readable(of)
      new LineageResource()
        .rid(of)
        .kind(KindNames.model(resource.getKind))
        .name(if (named) resource.getName else null)
        .readable(named)
        .versions(
          (if (resource.getKind == ResourceKindEnum.WORKFLOW) workflowVersions(of)
           else versionsOfSource(of, named)).asJava
        )
        .revision(pins.get(of).map(_.revision).orNull)
    }
    // The subject, the workflows, then the sources, each once, in the order the graph has them.
    val resources = (rid +: (shown.map(_.wid) ++ edges.map(_.getFrom.getRid.intValue))).distinct
      .map(resourceOf)

    val units = unitsOf(ctx, runs.flatMap(_.cuid).distinct.filter(cuid => readable(cuid)))
    val executions = runs.map { run =>
      val results = keptBy(run.eid)
      new LineageExecution()
        .eid(run.eid)
        .workflow(run.version.wid)
        .vno(run.version.vno)
        .name(run.name)
        .outcome(outcomeOf(run.outcome))
        .startedAt(Views.time(run.startedAt))
        .endedAt(run.endedAt.map(Views.time).orNull)
        .startedBy(people.get(run.uid).map(_.name).orNull)
        .agent(run.agent.orNull)
        .approvedBy(run.approver.flatMap(people.get).map(_.name).orNull)
        .kept(results.size)
        .reused(results.count(_.reusedFrom.isDefined))
        .unit(run.cuid.flatMap(units.get).orNull)
    }
    val results = runs.flatMap(run =>
      keptBy(run.eid).map { result =>
        new LineageResult()
          .eid(result.eid)
          .operatorId(result.operatorId)
          .operatorName(operatorName(run.version, result.operatorId))
          .port(result.port)
          .rows(result.rows)
          .reusedFrom(result.reusedFrom.map(Int.box).orNull)
      }
    )

    new Lineage()
      .rid(rid)
      .resources(resources.asJava)
      .executions(executions.asJava)
      .results(results.asJava)
      .edges(edges.asJava)
  }

  /** The versions of workflow `wid` on its graph: those that have executions, and its newest. */
  private def versionsOf(ctx: DSLContext, wid: Int): Seq[FlowVersion] = {
    val newest = WORKFLOW_VERSION.as("newest")
    flowVersions(
      ctx,
      WORKFLOW_VERSION.WID
        .eq(Int.box(wid))
        .and(
          hasExecution.or(
            WORKFLOW_VERSION.VNO.eq(
              DSL.select(DSL.max(newest.VNO)).from(newest).where(newest.WID.eq(Int.box(wid)))
            )
          )
        )
    )
  }

  /**
    * The versions that name resource `rid` on its graph, of the workflows `uid` may read: of them,
    * those that have executions, and each workflow's newest.
    */
  private def versionsNaming(ctx: DSLContext, rid: Int, uid: Integer): Seq[FlowVersion] = {
    val newest = WORKFLOW_VERSION.as("newest")
    val naming = flowVersions(
      ctx,
      WORKFLOW_VERSION.VID
        .in(DSL.select(LINEAGE.VID).from(LINEAGE).where(LINEAGE.RID.eq(Int.box(rid))))
        .and(
          hasExecution.or(
            WORKFLOW_VERSION.VNO.eq(
              DSL
                .select(DSL.max(newest.VNO))
                .from(newest)
                .where(newest.WID.eq(WORKFLOW_VERSION.WID))
            )
          )
        )
    )
    val workflows = Catalog.findAll(ctx, naming.map(version => Int.box(version.wid)), uid)
    naming.filter(version =>
      workflows.get(version.wid).exists { case (_, standing) => standing.level >= AccessLevel.Read }
    )
  }

  /** Whether the workflow version of a row of WORKFLOW_VERSION has an execution. */
  private def hasExecution: Condition =
    DSL.exists(
      DSL
        .selectOne()
        .from(WORKFLOW_EXECUTIONS)
        .where(WORKFLOW_EXECUTIONS.VID.eq(WORKFLOW_VERSION.VID))
        .and(isApproved)
    )

  /**
    * Whether an execution was let run: one that waits for a person's approval, or that nobody
    * approved, read nothing and made nothing.
    */
  private def isApproved: Condition = WORKFLOW_EXECUTIONS.AWAITS_APPROVAL.isFalse

  private def flowVersions(ctx: DSLContext, which: Condition): Seq[FlowVersion] =
    ctx
      .select(
        WORKFLOW_VERSION.VID,
        WORKFLOW_VERSION.WID,
        WORKFLOW_VERSION.VNO,
        WORKFLOW_VERSION.CREATION_TIME
      )
      .from(WORKFLOW_VERSION)
      .where(which)
      .fetch()
      .asScala
      .map(row =>
        FlowVersion(
          row.value1().intValue,
          row.value2().intValue,
          row.value3().intValue,
          row.value4()
        )
      )
      .toSeq

  /**
    * The newest [[MostExecutions]] executions of each of `versions`, all of them the newest first,
    * and how many executions each version has.
    */
  private def executionsOf(
      ctx: DSLContext,
      versions: Seq[FlowVersion]
  ): (Seq[Run], Map[Int, Int]) =
    if (versions.isEmpty) (Seq.empty, Map.empty)
    else {
      val e = WORKFLOW_EXECUTIONS
      val newestFirst = DSL
        .rowNumber()
        .over(DSL.partitionBy(e.VID).orderBy(e.STARTING_TIME.desc(), e.EID.desc()))
        .as("newest_first")
      val total = DSL.count().over(DSL.partitionBy(e.VID)).as("total")
      val ranked = ctx
        .select(
          e.EID,
          e.VID,
          e.UID,
          e.CUID,
          e.NAME,
          e.OUTCOME,
          e.STARTING_TIME,
          e.ENDED_AT,
          e.AGENT,
          e.APPROVER_UID,
          newestFirst,
          total
        )
        .from(e)
        .where(e.VID.in(versions.map(version => Int.box(version.vid)).asJava).and(isApproved))
        .asTable("ranked")
      val byVid = versions.map(version => version.vid -> version).toMap
      val rows = ctx
        .selectFrom(ranked)
        .where(ranked.field(newestFirst).le(Int.box(MostExecutions)))
        .fetch()
        .asScala
        .toSeq
      val runs = rows
        .map(row =>
          Run(
            row.get(ranked.field(e.EID)).intValue,
            byVid(row.get(ranked.field(e.VID)).intValue),
            row.get(ranked.field(e.UID)),
            Option(row.get(ranked.field(e.CUID))),
            row.get(ranked.field(e.NAME)),
            Option(row.get(ranked.field(e.OUTCOME))).map(_.shortValue),
            row.get(ranked.field(e.STARTING_TIME)),
            Option(row.get(ranked.field(e.ENDED_AT))),
            Option(row.get(ranked.field(e.AGENT))),
            Option(row.get(ranked.field(e.APPROVER_UID)))
          )
        )
        .sortBy(run => (-run.startedAt.getTime, -run.eid))
      val counts = rows
        .map(row => row.get(ranked.field(e.VID)).intValue -> row.get(ranked.field(total)).intValue)
        .toMap
      (runs, counts)
    }

  /**
    * The results `eids` kept, of each the rows that have their row count: an output port of an
    * operator that completed, or a result reused from an earlier execution.
    */
  private def resultsOf(ctx: DSLContext, eids: Seq[Int]): Seq[Kept] =
    if (eids.isEmpty) Seq.empty
    else {
      val p = OPERATOR_PORT_EXECUTIONS
      ctx
        .select(p.WORKFLOW_EXECUTION_ID, p.GLOBAL_PORT_ID, p.RESULT_COUNT, p.REUSED_FROM)
        .from(p)
        .where(p.WORKFLOW_EXECUTION_ID.in(eids.map(Int.box).asJava))
        .and(p.RESULT_COUNT.isNotNull)
        .fetch()
        .asScala
        .toSeq
        .flatMap { row =>
          PortIds.outputOf(row.value2()).map {
            case (operatorId, port) =>
              Kept(
                row.value1().intValue,
                operatorId,
                port,
                row.value3().longValue,
                Option(row.value4()).map(_.intValue)
              )
          }
        }
        .sortBy(result => (result.operatorId, result.port))
    }

  /** The versions of kept results that executions `eids` made, with their rows. */
  private def versionsMadeBy(ctx: DSLContext, eids: Seq[Int]): Seq[Made] =
    if (eids.isEmpty) Seq.empty
    else
      ctx
        .select(RESULT_VERSION.EID, RESULT.NODE, RESULT_VERSION.ROW_COUNT)
        .from(RESULT_VERSION)
        .join(RESULT)
        .on(RESULT.RID.eq(RESULT_VERSION.RID))
        .where(RESULT_VERSION.EID.in(eids.map(Int.box).asJava))
        .fetch()
        .asScala
        .toSeq
        .map(row => Made(row.value1().intValue, row.value2(), row.value3().longValue))

  /**
    * The operators each of `runs` executed, by the version it executed: those it recorded as
    * completed, computed or reused, or as failed.
    */
  private def executedOf(ctx: DSLContext, runs: Seq[Run]): Map[Int, Set[String]] =
    if (runs.isEmpty) Map.empty
    else {
      val versionOf = runs.map(run => run.eid -> run.version.vid).toMap
      val o = OPERATOR_EXECUTIONS
      ctx
        .select(o.WORKFLOW_EXECUTION_ID, o.OPERATOR_ID)
        .from(o)
        .where(o.WORKFLOW_EXECUTION_ID.in(runs.map(run => Int.box(run.eid)).asJava))
        .and(
          o.OUTCOME.in(
            Short.box(WorkflowExecutionStatus.Completed),
            Short.box(WorkflowExecutionStatus.Failed)
          )
        )
        .fetch()
        .asScala
        .toSeq
        .groupMap(row => versionOf(row.value1().intValue))(_.value2())
        .view
        .mapValues(_.toSet)
        .toMap
    }

  /** The flow of each of the workflow versions `vids`, as each was saved. */
  private def flowsOf(ctx: DSLContext, vids: Seq[Int]): Map[Int, Flow] =
    if (vids.isEmpty) Map.empty
    else
      ctx
        .select(WORKFLOW_VERSION.VID, WORKFLOW_VERSION.CONTENT)
        .from(WORKFLOW_VERSION)
        .where(WORKFLOW_VERSION.VID.in(vids.map(Int.box).asJava))
        .fetch()
        .asScala
        .map(row => row.value1().intValue -> flowIn(row.value2()))
        .toMap

  /**
    * A workflow version's content as the graph reads it (WorkflowContents): each operation by its id,
    * where it is among them, and its name, which is the name it was given, else its operator's
    * type; and what feeds each, the operations that make the results it reads, of those that are
    * not disabled.
    */
  private def flowIn(content: String): Flow = {
    val graph = WorkflowContents.graphOf(content)
    val enabled = graph.operations.filterNot(_.disabled).map(_.id).toSet
    val makers = graph.makers
    val feeding = graph.reads
      .flatMap { read =>
        makers.get(read.resource).filter(from => enabled(from) && enabled(read.operation)).map {
          from => read.operation -> from
        }
      }
      .groupMap(_._1)(_._2)
      .view
      .mapValues(_.toSet)
      .toMap
    Flow(
      graph.operations.zipWithIndex.map {
        case (operation, position) =>
          operation.id -> Operator(
            position,
            operation.name.orElse(operation.operatorType).getOrElse(operation.id)
          )
      }.toMap,
      feeding,
      graph.results.map(result => result.id -> (result.operation, result.port)).toMap
    )
  }

  private def text(node: JsonNode): Option[String] =
    Option.when(node.isTextual && node.textValue.trim.nonEmpty)(node.textValue)

  /** The newest version of `subject`, for a dataset, a model or a kept result that has one. */
  private def newestVersionOf(ctx: DSLContext, subject: ResourceRecord): Option[Int] =
    versionTables.get(subject.getKind).flatMap { versions =>
      Option(
        ctx
          .select(DSL.max(versions.vno))
          .from(versions.table)
          .where(versions.resource.eq(subject.getRid))
          .fetchOne()
      ).flatMap(row => Option(row.value1())).map(_.intValue)
    }

  /** These versions of datasets, models and kept results, by their resource and number: those there are. */
  private def versionsOfSources(
      ctx: DSLContext,
      wanted: Seq[(ResourceKindEnum, Int, Int)]
  ): Map[(Int, Int), SourceVersion] =
    wanted.groupBy(_._1).flatMap {
      case (kind, ofKind) =>
        versionTables.get(kind).toSeq.flatMap { versions =>
          ctx
            .select(
              versions.resource,
              versions.vno,
              versions.id,
              versions.name,
              versions.creator,
              versions.creationTime
            )
            .from(versions.table)
            .where(
              DSL
                .row(versions.resource, versions.vno)
                .in(ofKind.map { case (_, rid, vno) => DSL.row(Int.box(rid), Int.box(vno)) }.asJava)
            )
            .fetch()
            .asScala
            .map(row =>
              (row.value1().intValue, row.value2().intValue) ->
                SourceVersion(row.value3().intValue, row.value4(), row.value5(), row.value6())
            )
        }
    }

  /** The units `cuids` with their size as each was made: the limits its spec states. */
  private def unitsOf(ctx: DSLContext, cuids: Seq[Integer]): Map[Integer, LineageUnit] =
    if (cuids.isEmpty) Map.empty
    else {
      val names = Catalog.resources(ctx, cuids)
      ctx
        .select(WORKFLOW_COMPUTING_UNIT.CUID, WORKFLOW_COMPUTING_UNIT.RESOURCE)
        .from(WORKFLOW_COMPUTING_UNIT)
        .where(WORKFLOW_COMPUTING_UNIT.CUID.in(cuids.asJava))
        .fetch()
        .asScala
        .flatMap { row =>
          names.get(row.value1()).map { resource =>
            val spec = Try(json.readTree(row.value2())).toOption.flatMap(Option(_))
            // "NaN" is what a local unit, which has no limits, states.
            def limit(name: String): Option[String] =
              spec.flatMap(node => text(node.path(name))).filter(_ != "NaN")
            row.value1() -> new LineageUnit()
              .cuid(row.value1())
              .name(resource.getName)
              .cpu(limit("cpuLimit").orNull)
              .memory(limit("memoryLimit").orNull)
              .gpu(limit("gpuLimit").flatMap(_.trim.toIntOption).map(Int.box).orNull)
          }
        }
        .toMap
    }

  private def outcomeOf(outcome: Option[Short]): LineageOutcome =
    outcome match {
      case Some(WorkflowExecutionStatus.Completed) => LineageOutcome.COMPLETED
      case Some(WorkflowExecutionStatus.Failed)    => LineageOutcome.FAILED
      case Some(WorkflowExecutionStatus.Killed)    => LineageOutcome.KILLED
      case _                                       => LineageOutcome.RUNNING
    }

  private def relationOf(relation: LineageRelationEnum): LineageRelation =
    relation match {
      case LineageRelationEnum.MADE_FROM => LineageRelation.MADE_FROM
      case _                             => LineageRelation.READS
    }
}
