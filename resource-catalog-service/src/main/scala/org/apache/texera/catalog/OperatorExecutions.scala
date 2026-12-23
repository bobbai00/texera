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

import com.fasterxml.jackson.databind.node.MissingNode
import com.fasterxml.jackson.databind.{JsonNode, ObjectMapper}
import jakarta.ws.rs.NotFoundException
import org.apache.texera.catalog.model.{
  ExecutionEnvironment,
  ExecutionMessage,
  ExecutionState,
  Message,
  OperatorExecution,
  OperatorExecutionRef,
  OperatorOutput,
  OperatorRead,
  Version
}
import org.apache.texera.catalog.resource.{KindNames, Views}
import org.apache.texera.dao.WorkflowExecutionStatus
import org.apache.texera.dao.jooq.generated.Tables.{
  ENVIRONMENT_BUILD,
  ENVIRONMENT_VERSION,
  EXECUTION_ENVIRONMENT,
  MESSAGE,
  OPERATOR_EXECUTIONS,
  OPERATOR_PORT_EXECUTIONS,
  RESULT,
  RESULT_VERSION,
  WORKFLOW_EXECUTIONS,
  WORKFLOW_VERSION
}
import org.apache.texera.dao.jooq.generated.enums.{EnvironmentHardwareEnum, ResourceKindEnum}
import org.apache.texera.dao.jooq.generated.tables.records.ResourceRecord
import org.apache.texera.resource.ResourceAccess.Standing
import org.apache.texera.resource.WorkflowContents.{Graph, Read, ResultNode}
import org.apache.texera.resource.{AccessLevel, ResourceAccess, WorkflowContents}
import org.jooq.impl.DSL
import org.jooq.{DSLContext, Row2}

import java.sql.Timestamp
import scala.collection.mutable
import scala.jdk.CollectionConverters._
import scala.util.Try

/**
  * What executions recorded of the operations of workflows (design/workflow-graph.md, "Step 4: An
  * Operation Is A Record"), put together as [[OperatorExecution]]s. The Dashboard writes a row of
  * `operator_executions` for each operation of an execution's plan; the rest is kept where it was:
  * the operation as it ran and what it read are its node and its reads in the version of the
  * workflow the execution ran; what it made is what its output ports gave
  * (`operator_port_executions`), with the version of a kept result each became
  * (`result_version`), whose rows stay when a later execution's port takes the place of the
  * port's row; where it ran is the execution's unit and what its Python ran in
  * (`execution_environment`); and who asked, who approved and the chat message are the
  * execution's own.
  *
  * A record is read by whoever created its execution, and by whoever reaches its workflow, as its
  * owner or as someone it is shared with ([[ResourceAccess.reaches]]), as the Dashboard has it
  * (ExecutionRecords.mayRead): seeing a public workflow is not enough, since an error can quote
  * what a run read from a private dataset. The words of the chat message reach only whoever may
  * read the chat, the name of a resource read only whoever may read the resource, and the unit
  * only whoever may see it.
  */
object OperatorExecutions {

  /** How many records a history holds at most: one that would hold more ends there. */
  val MostInHistory = 200

  /** An operation of an execution: the execution, and the operation's id. */
  private type Key = (Int, String)

  /** An execution, as its records tell it. */
  private case class Run(
      eid: Int,
      wid: Int,
      vid: Int,
      vno: Int,
      uid: Integer,
      cuid: Option[Integer],
      startedAt: Timestamp,
      endedAt: Option[Timestamp],
      agent: Option[String],
      message: Option[(Integer, Integer)],
      approver: Option[Integer]
  )

  /** What the Dashboard recorded of an operation of an execution. */
  private case class Recorded(reused: Boolean, outcome: Option[Short], error: Option[String])

  /** What an output port gave in an execution that kept its result. */
  private case class Gave(rows: Option[Long], reusedFrom: Option[Int])

  /** The version of a kept result an output became, and its rows. */
  private case class KeptAs(version: Version, rows: Long)

  /** A version of a workflow as the records read it: its graph, and each operation's node by id. */
  private case class Ran(graph: Graph, operations: Map[String, JsonNode])

  private val json = new ObjectMapper()

  /**
    * A page of the records of operation `operatorId` of workflow `wid` that `uid` may read, the
    * newest first: all of them for whoever reaches the workflow, and only those of their own
    * executions for anyone else.
    */
  def page(
      ctx: DSLContext,
      wid: Int,
      operatorId: String,
      uid: Integer,
      limit: Int,
      offset: Int
  ): Seq[OperatorExecution] = {
    val e = WORKFLOW_EXECUTIONS
    val theirs =
      if (ResourceAccess.reaches(ctx, Int.box(wid), uid)) DSL.noCondition() else e.UID.eq(uid)
    val eids = ctx
      .select(e.EID)
      .from(OPERATOR_EXECUTIONS)
      .join(e)
      .on(e.EID.eq(OPERATOR_EXECUTIONS.WORKFLOW_EXECUTION_ID))
      .join(WORKFLOW_VERSION)
      .on(WORKFLOW_VERSION.VID.eq(e.VID))
      .where(WORKFLOW_VERSION.WID.eq(Int.box(wid)))
      .and(OPERATOR_EXECUTIONS.OPERATOR_ID.eq(operatorId))
      .and(theirs)
      .orderBy(e.STARTING_TIME.desc(), e.EID.desc())
      .limit(limit)
      .offset(offset)
      .fetch(e.EID)
      .asScala
      .map(_.intValue)
      .toSeq
    recordsOf(ctx, eids.map(_ -> operatorId), uid)
  }

  /**
    * The history of what operation `operatorId` made in execution `eid` of workflow `wid`, as `uid`
    * may read it: its record, and then the records it leads to ([[leadsTo]]), and theirs, run by
    * run, each once and before the records it leads to, [[MostInHistory]] at most. A record `uid`
    * may not read is left out, and so is what only it leads to. None at all where the execution
    * did not have the operation.
    *
    * @throws NotFoundException when `eid` is no execution of `wid` that `uid` may read
    */
  def history(
      ctx: DSLContext,
      wid: Int,
      eid: Int,
      operatorId: String,
      uid: Integer
  ): Seq[OperatorExecution] = {
    val reached = mutable.Map[Int, Boolean]()
    def mayRead(workflow: Int, creator: Integer): Boolean =
      creator == uid || reached.getOrElseUpdate(
        workflow,
        ResourceAccess.reaches(ctx, Int.box(workflow), uid)
      )
    if (!runsOf(ctx, Seq(eid)).get(eid).exists(run => run.wid == wid && mayRead(wid, run.uid)))
      throw new NotFoundException(s"Workflow $wid has no execution $eid.")

    // The records found, by the operation of the execution each is of, in the order they were
    // found, level by level, and the records each leads to.
    val found = mutable.LinkedHashMap[Key, OperatorExecution]()
    val leads = mutable.Map[Key, Seq[Key]]()
    var level = Seq[Key](eid -> operatorId)
    while (level.nonEmpty && found.size < MostInHistory) {
      val records = recordsOf(ctx, level, uid)
        .filter(record => mayRead(record.getWorkflow, record.getAskedBy.getUid))
        .take(MostInHistory - found.size)
      records.foreach { record =>
        val key = keyOf(record)
        found(key) = record
        leads(key) = leadsTo(record)
      }
      level = records.flatMap(leadsTo).distinct.filterNot(found.contains)
    }
    inOrder(found, leads.toMap)
  }

  /**
    * The records a record leads to in a history: for an operation its execution reused, the record
    * of the operation in the execution that computed what was reused; for any other, the records
    * of what made the rows it read.
    */
  private def leadsTo(record: OperatorExecution): Seq[Key] =
    if (record.getReused)
      record.getOutputs.asScala.toSeq
        .flatMap(output => Option(output.getReusedFrom))
        .distinct
        .map(computed => (computed.intValue, record.getOperatorId))
    else
      record.getReads.asScala.toSeq
        .flatMap(read => Option(read.getMadeBy))
        .map(made => (made.getEid.intValue, made.getOperatorId))
        .distinct

  private def keyOf(record: OperatorExecution): Key = (record.getEid.intValue, record.getOperatorId)

  /**
    * The records found, each before the records it leads to, and otherwise in the order they were
    * found: the reverse of the order a walk from the first finishes them in, which goes to what a
    * record leads to in the reverse of that order.
    */
  private def inOrder(
      found: mutable.LinkedHashMap[Key, OperatorExecution],
      leads: Map[Key, Seq[Key]]
  ): Seq[OperatorExecution] = {
    val visited = mutable.Set[Key]()
    val finished = mutable.ListBuffer[Key]()
    def visit(key: Key): Unit =
      if (visited.add(key)) {
        leads.getOrElse(key, Nil).filter(found.contains).reverse.foreach(visit)
        finished += key
      }
    found.keys.headOption.foreach(visit)
    (finished.reverse ++ found.keys.filterNot(visited)).map(found).toSeq
  }

  /**
    * The records of `keys`, in their order, as `uid` sees them: a key that names an operation its
    * execution did not record is left out. Who may read each is the caller's to check.
    */
  private def recordsOf(ctx: DSLContext, keys: Seq[Key], uid: Integer): Seq[OperatorExecution] = {
    val eids = keys.map(_._1).distinct
    val runs = runsOf(ctx, eids)
    val recorded = recordedOf(ctx, eids)
    val versions = ranOf(ctx, runs.values.map(_.vid).toSeq.distinct)
    val present = keys.distinct.flatMap {
      case key @ (eid, operatorId) =>
        for {
          run <- runs.get(eid)
          ran <- versions.get(run.vid) if ran.operations.contains(operatorId)
          had <- recorded.get(key)
        } yield (key, run, ran, had)
    }
    if (present.isEmpty) Seq.empty
    else {
      val gave = gaveOf(ctx, eids)
      val kept = keptOf(ctx, eids)
      val environments = environmentsOf(ctx, eids)
      val reads = present.map {
        case (key @ (_, operatorId), _, ran, _) =>
          key -> ran.graph.reads.filter(_.operation == operatorId)
      }.toMap
      val readVersions = present.flatMap {
        case (key, _, ran, _) =>
          reads(key).flatMap(read => ran.graph.resultVersions.find(_.id == read.resource))
      }
      val makers = makersOf(ctx, readVersions.map(version => (version.rid, version.vno)).distinct)
      val readRids = present.flatMap {
        case (key, _, ran, _) =>
          reads(key).flatMap(read =>
            ran.graph.versions.find(_.id == read.resource).map(_.rid) orElse
              ran.graph.externalResources.find(_.id == read.resource).map(_.rid) orElse
              ran.graph.resultVersions.find(_.id == read.resource).map(_.rid)
          )
      }
      val shown = present.map(_._2).distinct
      val found = Catalog.findAll(
        ctx,
        readRids.distinct.map(Int.box) ++ shown.flatMap(_.cuid) ++ shown.flatMap(
          _.message.map(_._1)
        ),
        uid
      )
      def readable(rid: Integer): Boolean = found.get(rid).exists(_._2.level >= AccessLevel.Read)
      val people = Catalog.people(ctx, shown.map(_.uid) ++ shown.flatMap(_.approver))
      def userOf(person: Integer) =
        people.get(person).map(Views.userRef).getOrElse(Views.gone(person))
      val messages = messagesOf(ctx, shown.flatMap(_.message).filter(m => readable(m._1)).distinct)

      present.map {
        case (key @ (eid, operatorId), run, ran, had) =>
          val node = ran.operations(operatorId)
          new OperatorExecution()
            .workflow(run.wid)
            .eid(eid)
            .operatorId(operatorId)
            .vno(run.vno)
            .operatorType(textIn(node, "operatorType").getOrElse(""))
            .operatorVersion(textIn(node, "operatorVersion").getOrElse(""))
            .name(textIn(node, "name").orNull)
            .settings(settingsOf(node))
            .reused(had.reused)
            .outcome(had.outcome.flatMap(stateOf).orNull)
            .error(had.error.orNull)
            .startedAt(Views.time(run.startedAt))
            .endedAt(run.endedAt.map(Views.time).orNull)
            .askedBy(userOf(run.uid))
            .agent(run.agent.orNull)
            .askedIn(run.message.map {
              case (cid, seq) =>
                new ExecutionMessage()
                  .conversation(cid)
                  .seq(seq)
                  .message(messages.get((cid, seq)).orNull)
            }.orNull)
            .approvedBy(run.approver.map(userOf).orNull)
            .computingUnit(
              run.cuid
                .filter(readable)
                .flatMap(found.get)
                .map(unit => Views.resourceRef(unit._1))
                .orNull
            )
            .environment(environments.get(key).orNull)
            .reads(
              reads(key).map(readOf(_, ran.graph, run, had.reused, gave, makers, found)).asJava
            )
            .outputs(
              ran.graph.results
                .filter(_.operation == operatorId)
                .sortBy(_.port)
                .map(outputOf(_, run, gave, kept))
                .asJava
            )
      }
    }
  }

  /**
    * A read of an operation as its record has it. What made the rows read is said only where the
    * operation was computed: an execution that reused it read nothing for it.
    */
  private def readOf(
      read: Read,
      graph: Graph,
      run: Run,
      reused: Boolean,
      gave: Map[(Int, String, Int), Gave],
      makers: Map[(Int, Int), OperatorExecutionRef],
      found: Map[Integer, (ResourceRecord, Standing)]
  ): OperatorRead = {
    val base = new OperatorRead()
      .port(read.port)
      .node(read.resource)
      ._file(read.file.orNull)
      .symbol(read.symbol.orNull)
    // A resource as the caller may know it: its kind wherever it is still there, or as the node
    // tells it, and its name for whoever may read it.
    def named(rid: Int, kind: Option[ResourceKindEnum]): OperatorRead = {
      val resource = found.get(Int.box(rid))
      base
        .rid(rid)
        .kind(resource.map(_._1.getKind).orElse(kind).map(KindNames.model).orNull)
        .name(resource.filter(_._2.level >= AccessLevel.Read).map(_._1.getName).orNull)
    }
    graph.versions
      .find(_.id == read.resource)
      .map(version => named(version.rid, None).vno(version.vno))
      .orElse(graph.externalResources.find(_.id == read.resource).map { external =>
        named(external.rid, Some(ResourceKindEnum.EXTERNAL_RESOURCE))
          .revision(external.revision.orNull)
      })
      .orElse(graph.resultVersions.find(_.id == read.resource).map { version =>
        named(version.rid, Some(ResourceKindEnum.RESULT))
          .vno(version.vno)
          .madeBy(if (reused) null else makers.get((version.rid, version.vno)).orNull)
      })
      .orElse(graph.results.find(_.id == read.resource).map { result =>
        // Computed in this execution, or reused from the execution that computed it.
        val computedIn = gave
          .get((run.eid, result.operation, result.port))
          .flatMap(_.reusedFrom)
          .getOrElse(run.eid)
        base
          .operation(result.operation)
          .madeBy(
            if (reused) null
            else
              new OperatorExecutionRef()
                .workflow(run.wid)
                .eid(computedIn)
                .operatorId(result.operation)
          )
      })
      .getOrElse(base)
  }

  private def outputOf(
      result: ResultNode,
      run: Run,
      gave: Map[(Int, String, Int), Gave],
      kept: Map[(Int, String), KeptAs]
  ): OperatorOutput = {
    val port = gave.get((run.eid, result.operation, result.port))
    val keptAs = kept.get((run.eid, result.id))
    new OperatorOutput()
      .node(result.id)
      .port(result.port)
      // A port's row goes when a later execution's port takes its place, and the version it
      // became keeps its rows.
      .rows(port.flatMap(_.rows).orElse(keptAs.map(_.rows)).map(Long.box).orNull)
      .reusedFrom(port.flatMap(_.reusedFrom).map(Int.box).orNull)
      .version(keptAs.map(_.version).orNull)
  }

  /** Executions `eids`, by eid. */
  private def runsOf(ctx: DSLContext, eids: Seq[Int]): Map[Int, Run] =
    if (eids.isEmpty) Map.empty
    else {
      val e = WORKFLOW_EXECUTIONS
      ctx
        .select(
          e.EID,
          WORKFLOW_VERSION.WID,
          e.VID,
          WORKFLOW_VERSION.VNO,
          e.UID,
          e.CUID,
          e.STARTING_TIME,
          e.ENDED_AT,
          e.AGENT,
          e.CID,
          e.MESSAGE_SEQ,
          e.APPROVER_UID
        )
        .from(e)
        .join(WORKFLOW_VERSION)
        .on(WORKFLOW_VERSION.VID.eq(e.VID))
        .where(e.EID.in(eids.map(Int.box).asJava))
        .fetch()
        .asScala
        .map { row =>
          val eid = row.get(e.EID).intValue
          eid -> Run(
            eid,
            row.get(WORKFLOW_VERSION.WID).intValue,
            row.get(e.VID).intValue,
            row.get(WORKFLOW_VERSION.VNO).intValue,
            row.get(e.UID),
            Option(row.get(e.CUID)),
            row.get(e.STARTING_TIME),
            Option(row.get(e.ENDED_AT)),
            Option(row.get(e.AGENT)),
            Option(row.get(e.CID)).map(_ -> row.get(e.MESSAGE_SEQ)),
            Option(row.get(e.APPROVER_UID))
          )
        }
        .toMap
    }

  /** What the Dashboard recorded of each operation of executions `eids`. */
  private def recordedOf(ctx: DSLContext, eids: Seq[Int]): Map[Key, Recorded] =
    ctx
      .selectFrom(OPERATOR_EXECUTIONS)
      .where(OPERATOR_EXECUTIONS.WORKFLOW_EXECUTION_ID.in(eids.map(Int.box).asJava))
      .fetch()
      .asScala
      .map(row =>
        (row.getWorkflowExecutionId.intValue, row.getOperatorId) -> Recorded(
          row.getReused.booleanValue,
          Option(row.getOutcome).map(_.shortValue),
          Option(row.getError)
        )
      )
      .toMap

  /** Workflow versions `vids`, as the records read them, by vid. */
  private def ranOf(ctx: DSLContext, vids: Seq[Int]): Map[Int, Ran] =
    if (vids.isEmpty) Map.empty
    else
      ctx
        .select(WORKFLOW_VERSION.VID, WORKFLOW_VERSION.CONTENT)
        .from(WORKFLOW_VERSION)
        .where(WORKFLOW_VERSION.VID.in(vids.map(Int.box).asJava))
        .fetch()
        .asScala
        .map { row =>
          // Content that is no JSON is a version with nothing on it.
          val content = Try(json.readTree(row.value2())).toOption
            .flatMap(Option(_))
            .getOrElse(MissingNode.getInstance)
          val operations = content
            .path("operations")
            .elements()
            .asScala
            .flatMap(node => textIn(node, "id").map(_ -> node))
            .toMap
          row.value1().intValue -> Ran(WorkflowContents.graphOf(content), operations)
        }
        .toMap

  /** What each output port gave in executions `eids` that kept its result, by eid, operator and port. */
  private def gaveOf(ctx: DSLContext, eids: Seq[Int]): Map[(Int, String, Int), Gave] = {
    val p = OPERATOR_PORT_EXECUTIONS
    ctx
      .select(p.WORKFLOW_EXECUTION_ID, p.GLOBAL_PORT_ID, p.RESULT_COUNT, p.REUSED_FROM)
      .from(p)
      .where(p.WORKFLOW_EXECUTION_ID.in(eids.map(Int.box).asJava))
      .fetch()
      .asScala
      .flatMap { row =>
        PortIds.outputOf(row.value2()).map {
          case (operatorId, port) =>
            (row.value1().intValue, operatorId, port) -> Gave(
              Option(row.value3()).map(_.longValue),
              Option(row.value4()).map(_.intValue)
            )
        }
      }
      .toMap
  }

  /** The versions of kept results that executions `eids` made, by eid and the result's node. */
  private def keptOf(ctx: DSLContext, eids: Seq[Int]): Map[(Int, String), KeptAs] =
    ctx
      .select(
        RESULT_VERSION.EID,
        RESULT.NODE,
        RESULT_VERSION.RID,
        RESULT_VERSION.VNO,
        RESULT_VERSION.CREATION_TIME,
        RESULT_VERSION.ROW_COUNT
      )
      .from(RESULT_VERSION)
      .join(RESULT)
      .on(RESULT.RID.eq(RESULT_VERSION.RID))
      .where(RESULT_VERSION.EID.in(eids.map(Int.box).asJava))
      .fetch()
      .asScala
      .map(row =>
        (row.value1().intValue, row.value2()) -> KeptAs(
          new Version()
            .rid(row.value3())
            .vno(row.value4())
            .creationTime(Views.time(row.value5())),
          row.value6().longValue
        )
      )
      .toMap

  /** What the Python of each operation of executions `eids` ran in, for those that run Python. */
  private def environmentsOf(ctx: DSLContext, eids: Seq[Int]): Map[Key, ExecutionEnvironment] = {
    val ee = EXECUTION_ENVIRONMENT
    ctx
      .select(
        ee.EID,
        ee.OPERATOR_ID,
        ENVIRONMENT_VERSION.ENVID,
        ee.ENVIRONMENT_NAME,
        ee.VNO,
        ENVIRONMENT_BUILD.PYTHON_FULL,
        ENVIRONMENT_BUILD.HARDWARE
      )
      .from(ee)
      .leftJoin(ENVIRONMENT_VERSION)
      .on(ENVIRONMENT_VERSION.EVID.eq(ee.EVID))
      .leftJoin(ENVIRONMENT_BUILD)
      .on(ENVIRONMENT_BUILD.BID.eq(ee.BID))
      .where(ee.EID.in(eids.map(Int.box).asJava))
      .fetch()
      .asScala
      .map(row =>
        (row.value1().intValue, row.value2()) -> new ExecutionEnvironment()
          .environment(row.value3())
          .name(row.value4())
          .vno(row.value5())
          .python(row.value6())
          .gpu(
            Option(row.value7())
              .map(hardware => Boolean.box(hardware == EnvironmentHardwareEnum.GPU))
              .orNull
          )
      )
      .toMap
  }

  /**
    * The operation of the execution that made each of these versions of kept results, by the
    * result's rid and the version's number, while that execution is there.
    */
  private def makersOf(
      ctx: DSLContext,
      versions: Seq[(Int, Int)]
  ): Map[(Int, Int), OperatorExecutionRef] =
    if (versions.isEmpty) Map.empty
    else {
      val wanted: Seq[Row2[Integer, Integer]] =
        versions.map { case (rid, vno) => DSL.row(Int.box(rid), Int.box(vno)) }
      val made = ctx
        .select(RESULT_VERSION.RID, RESULT_VERSION.VNO, RESULT_VERSION.EID, RESULT.NODE)
        .from(RESULT_VERSION)
        .join(RESULT)
        .on(RESULT.RID.eq(RESULT_VERSION.RID))
        .where(DSL.row(RESULT_VERSION.RID, RESULT_VERSION.VNO).in(wanted.asJava))
        .and(RESULT_VERSION.EID.isNotNull)
        .fetch()
        .asScala
        .toSeq
      val runs = runsOf(ctx, made.map(_.value3().intValue).distinct)
      val ran = ranOf(ctx, runs.values.map(_.vid).toSeq.distinct)
      made.flatMap { row =>
        for {
          run <- runs.get(row.value3().intValue)
          maker <- ran.get(run.vid).flatMap(_.graph.makers.get(row.value4()))
        } yield (row.value1().intValue, row.value2().intValue) -> new OperatorExecutionRef()
          .workflow(run.wid)
          .eid(run.eid)
          .operatorId(maker)
      }.toMap
    }

  /** Messages of chats, by the chat and the message's place in it. */
  private def messagesOf(
      ctx: DSLContext,
      places: Seq[(Integer, Integer)]
  ): Map[(Integer, Integer), Message] =
    if (places.isEmpty) Map.empty
    else {
      val wanted: Seq[Row2[Integer, Integer]] = places.map { case (cid, seq) => DSL.row(cid, seq) }
      val rows = ctx
        .selectFrom(MESSAGE)
        .where(DSL.row(MESSAGE.CID, MESSAGE.SEQ).in(wanted.asJava))
        .fetch()
        .asScala
        .toSeq
      rows.map(row => (row.getCid, row.getSeq)).zip(Views.messages(ctx, rows)).toMap
    }

  /** The values of an operation's settings, in their order; none where it has no settings. */
  private def settingsOf(node: JsonNode): java.util.Map[String, Object] =
    Option(node.get("settings"))
      .filter(_.isObject)
      .map(settings => json.convertValue(settings, classOf[java.util.Map[String, Object]]))
      .getOrElse(new java.util.LinkedHashMap[String, Object]())

  private def textIn(node: JsonNode, field: String): Option[String] =
    Option(node.get(field)).filter(_.isTextual).map(_.asText)

  /** How an operation ended, in the codes of an execution's outcome. */
  private def stateOf(outcome: Short): Option[ExecutionState] =
    outcome match {
      case WorkflowExecutionStatus.Completed => Some(ExecutionState.COMPLETED)
      case WorkflowExecutionStatus.Failed    => Some(ExecutionState.FAILED)
      case WorkflowExecutionStatus.Killed    => Some(ExecutionState.KILLED)
      case _                                 => None
    }
}
