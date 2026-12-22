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

import org.apache.texera.amber.core.storage.model.VirtualDocument
import org.apache.texera.amber.core.storage.{
  DocumentFactory,
  ExecutionLabel,
  ExecutionLogEntry,
  ExecutionLogStore,
  ExecutionTables,
  RuntimeStatisticsRow,
  RuntimeStatisticsStore,
  VFSURIFactory
}
import org.apache.texera.amber.core.tuple.{AttributeType, Schema, Tuple}
import org.apache.texera.amber.core.virtualidentity.{
  ExecutionIdentity,
  OperatorIdentity,
  PhysicalOpIdentity,
  WorkflowIdentity
}
import org.apache.texera.amber.core.workflow.{
  CachedResult,
  ExecutionMode,
  ExecutionPlan,
  GlobalPortIdentity,
  PhysicalPlanCodec,
  PortIdentity,
  WorkflowSettings
}
import org.apache.texera.amber.engine.architecture.scheduling.ResultReuse
import org.apache.texera.amber.engine.e2e.TestUtils
import org.apache.texera.amber.operator.limit.LimitOpDesc
import org.apache.texera.amber.operator.loop.{LoopEndOpDesc, LoopStartOpDesc}
import org.apache.texera.amber.operator.source.scan.csv.CSVScanSourceOpDesc
import org.apache.texera.amber.operator.source.scan.text.TextInputSourceOpDesc
import org.apache.texera.amber.operator.{LogicalOp, TestOperators}
import org.apache.texera.amber.util.serde.GlobalPortIdentitySerde.SerdeOps
import org.apache.texera.common.compiler.model.{LogicalLink, LogicalPlanPojo}
import org.apache.texera.common.config.StorageConfig
import org.apache.texera.dao.jooq.generated.Tables.{
  OPERATOR_PORT_EXECUTIONS,
  WORKFLOW_COMPUTING_UNIT,
  WORKFLOW_EXECUTIONS
}
import org.apache.texera.dao.jooq.generated.enums.{
  PrivilegeEnum,
  UserRoleEnum,
  WorkflowComputingUnitTerminationReasonEnum
}
import org.apache.texera.dao.jooq.generated.tables.daos.UserDao
import org.apache.texera.dao.jooq.generated.tables.pojos.User
import org.apache.texera.dao.{MockTexeraDB, ResourceFixtures, WorkflowExecutionStatus}
import org.apache.texera.web.model.http.request.execution.{
  CreateExecutionRequest,
  SavedResultsRequest
}
import org.apache.texera.web.model.http.response.execution.SavedOperatorResult
import org.apache.texera.web.service.WorkflowEmailNotifier
import org.apache.texera.web.service.execution.ComputingUnitClient.Refused
import org.apache.texera.web.service.execution.ExecutionClosing.Ending
import org.scalatest.BeforeAndAfterAll
import org.scalatest.flatspec.AnyFlatSpec
import org.scalatest.matchers.should.Matchers

import java.net.URI
import java.nio.file.Files
import java.sql.Timestamp
import java.util.UUID
import java.util.concurrent.atomic.{AtomicBoolean, AtomicInteger}
import java.util.concurrent.{ConcurrentLinkedQueue, CountDownLatch, Executor, Executors, TimeUnit}
import javax.ws.rs.WebApplicationException
import scala.concurrent.duration.{DurationInt, FiniteDuration}
import scala.jdk.CollectionConverters._
import scala.util.Try

/**
  * What a create reuses of the results earlier executions saved, from the create's side: the
  * rows are in `MockTexeraDB`, the tables in the catalog the build's tests use, and the creator
  * is the Dashboard service's, with a compiling service that compiles in this JVM
  * ([[FixtureCompilingService]]), catalog users and grants kept rather than made
  * ([[RecordingCatalogAccess]]), and units that keep the plan they are handed
  * ([[RecordingComputingUnits]]). No unit executes one: a case writes what a unit leaves of an execution
  * that completed, its results, its statistics and its log's ending, and the next create
  * closes that execution as it would any that ended, which counts its results.
  *
  * The last cases ask the Dashboard service which of those results hold for a workflow as it
  * is ([[SavedResultLookup]]): the same rule, from the side of an editor that shows them.
  *
  * Each case has a workflow and a computing unit of its own.
  */
class SavedResultReuseSpec
    extends AnyFlatSpec
    with Matchers
    with BeforeAndAfterAll
    with MockTexeraDB {

  private val ownerUid = 9841
  private val readerUid = 9842
  private val firstCreatedEid = 984000
  // A workflow and a unit are both resources, and share their ids: the units start past the
  // last workflow a case takes.
  private val nextWid = new AtomicInteger(9850)
  private val nextCuid = new AtomicInteger(9900)

  private val catalogAccess = new RecordingCatalogAccess()
  private val handedOver = new RecordingComputingUnits()

  private val requestUri = new URI("http://texera.example:4200/api/executions")

  private val scanPort = port("scan")
  private val searchPort = port("search")

  private def user(uid: Int): User = {
    val user = new User
    user.setUid(uid)
    user.setName(s"saved-result-reuse-user-$uid")
    user.setEmail(s"saved-result-reuse-$uid@example.com")
    user.setRole(UserRoleEnum.REGULAR)
    user
  }

  override protected def beforeAll(): Unit = {
    super.beforeAll()
    initializeDBAndReplaceDSLContext()
    Seq(ownerUid, readerUid).foreach(uid =>
      new UserDao(getDSLContext.configuration()).insert(user(uid))
    )
    // The executions made below take ids no other suite's tables are named after.
    getDSLContext.execute(
      "select setval(pg_get_serial_sequence(?, ?), ?, true)",
      s"${WORKFLOW_EXECUTIONS.getSchema.getName}.${WORKFLOW_EXECUTIONS.getName}",
      WORKFLOW_EXECUTIONS.EID.getName,
      Integer.valueOf(firstCreatedEid)
    )
  }

  override protected def afterAll(): Unit =
    try catalogAccess.opened.keySet.foreach(eid => Try(TestUtils.dropExecutionNamespace(eid)))
    finally {
      closeConnectionPool()
      super.afterAll()
    }

  // --- rows ---

  private def port(operator: String): GlobalPortIdentity =
    GlobalPortIdentity(PhysicalOpIdentity(OperatorIdentity(operator), "main"), PortIdentity())

  /** A workflow the owner owns and the reader may read. */
  private def freshWorkflow(): Int = {
    val wid = nextWid.getAndIncrement()
    ResourceFixtures.workflow(getDSLContext, ownerUid, s"saved-result-reuse-spec-$wid", wid = wid)
    ResourceFixtures.workflowVersion(getDSLContext, wid, "{}")
    ResourceFixtures.share(getDSLContext, wid, readerUid, PrivilegeEnum.READ)
    wid
  }

  /** A computing unit of `uid`'s. */
  private def freshUnit(uid: Int = ownerUid): Int = {
    val cuid = nextCuid.getAndIncrement()
    ResourceFixtures.computingUnit(
      getDSLContext,
      uid,
      s"saved-result-reuse-unit-$cuid",
      uri = "local://test",
      resourceJson = "{}",
      cuid = cuid,
      creationTime = new Timestamp(System.currentTimeMillis())
    )
    cuid
  }

  /** What a row holds beside what a [[KeptResult]] shows: its key, and the execution it names. */
  private def keyAndWriterOf(
      eid: Long,
      port: GlobalPortIdentity
  ): (Option[String], Option[Long]) = {
    val row = getDSLContext
      .select(OPERATOR_PORT_EXECUTIONS.CACHE_KEY_HASH, OPERATOR_PORT_EXECUTIONS.REUSED_FROM)
      .from(OPERATOR_PORT_EXECUTIONS)
      .where(
        OPERATOR_PORT_EXECUTIONS.WORKFLOW_EXECUTION_ID
          .eq(Integer.valueOf(eid.toInt))
          .and(OPERATOR_PORT_EXECUTIONS.GLOBAL_PORT_ID.eq(port.serializeAsString))
      )
      .fetchOne()
    (Option(row.value1()), Option(row.value2()).map(_.longValue()))
  }

  // --- workflows ---

  private def named[T <: LogicalOp](op: T, id: String): T = {
    op.setOperatorId(id)
    op
  }

  private def link(from: String, to: String): LogicalLink =
    LogicalLink(OperatorIdentity(from), PortIdentity(), OperatorIdentity(to), PortIdentity())

  /** `ops`, each sending what it makes to the next; the results of `viewed` are kept too. */
  private def chain(ops: Seq[LogicalOp], viewed: List[String] = Nil): LogicalPlanPojo = {
    val ids = ops.map(_.operatorIdentifier.id).toList
    LogicalPlanPojo(
      ops.toList,
      ids.zip(ids.drop(1)).map { case (from, to) => link(from, to) },
      viewed,
      List.empty
    )
  }

  /** A scan of a fixture file, then a search of what it reads for `keyword`. */
  private def searchPlan(keyword: String = "Asia"): LogicalPlanPojo =
    chain(
      Seq(
        named(TestOperators.smallCsvScanOpDesc(), "scan"),
        named(TestOperators.keywordSearchOpDesc("Region", keyword), "search")
      )
    )

  /**
    * [[searchPlan]], with a limit on what the search finds; the result of the search is kept as
    * well when it is `viewed`.
    */
  private def limitedPlan(viewed: List[String] = Nil): LogicalPlanPojo = {
    val limit = named(new LimitOpDesc, "limit")
    limit.limit = 2
    chain(
      Seq(
        named(TestOperators.smallCsvScanOpDesc(), "scan"),
        named(TestOperators.keywordSearchOpDesc("Region", "Asia"), "search"),
        limit
      ),
      viewed
    )
  }

  /** Two lines, each sent once through a loop that limits what it is sent. */
  private def loopPlan(): LogicalPlanPojo = {
    val lines = named(new TextInputSourceOpDesc(), "lines")
    lines.textInput = "0\n1"
    val start = named(new LoopStartOpDesc(), "start")
    start.initialization = "i = 0"
    start.output = "table.iloc[i]"
    val limit = named(new LimitOpDesc, "limit")
    limit.limit = 3
    val end = named(new LoopEndOpDesc(), "end")
    end.update = "i += 1"
    end.condition = "i < len(table)"
    chain(Seq(lines, start, limit, end))
  }

  // --- creates ---

  /** A closer that sends no email, whose lake calls are the stores' unless `label` is given. */
  private def quietCloser(
      label: URI => Option[ExecutionLabel] = ExecutionLogStore.label
  ): ExecutionCloser =
    new ExecutionCloser(
      label = label,
      emails = new WorkflowEmailNotifier((_, _) => Right(())),
      emailThread = _.run()
    )

  /**
    * The Dashboard service's creator, bound to the fixture files, with a file service that
    * keeps what it is asked to give a unit: it looks at the earlier executions on the thread of
    * the create, with a closer that sends no email, and lets go of what gives way with an
    * expiry that deletes no large binary, unless a case says otherwise.
    *
    * @param beforeWritten what happens before each plan is written, which is after the look
    *                      for the saved results it reads and before they are recorded
    */
  private def creator(
      units: ComputingUnitClient = handedOver,
      logRoot: Option[URI] = None,
      background: Executor = _.run(),
      expiring: ExecutionExpiry = expiry,
      closer: ExecutionCloser = quietCloser(),
      lookLimit: FiniteDuration = ExecutionCreator.LookLimit,
      beforeWritten: () => Unit = () => ()
  ): ExecutionCreator =
    new ExecutionCreator(
      compiling = new FixtureCompilingService(),
      units = units,
      files = new RecordingFileService(),
      replayLogRoot = logRoot,
      warehousesEnabled = false,
      costHints = new CostHintsLoader(1) {
        override def load(wid: Long, uid: Int) = None
      },
      background = background,
      closer = closer,
      expiry = expiring,
      access = catalogAccess,
      lookLimit = lookLimit
    ) {
      override private[execution] def written(eid: ExecutionIdentity, plan: ExecutionPlan) = {
        beforeWritten()
        super.written(eid, plan)
      }
    }

  private val expiry =
    new ExecutionExpiry(warehousesEnabled = false, deleteBinaries = _ => (), access = catalogAccess)

  private def request(wid: Int, cuid: Int, plan: LogicalPlanPojo): CreateExecutionRequest =
    CreateExecutionRequest(
      wid = wid,
      executionName = "saved-result-reuse-spec",
      workflow = TestUtils.sentWorkflow(plan, WorkflowSettings(77, ExecutionMode.PIPELINED)),
      emailNotificationEnabled = false,
      computingUnitId = cuid,
      warehouseId = None,
      replayFromExecution = None
    )

  /** An execution of `plan`, as its create leaves it, with the plan its unit was handed. */
  private def created(
      wid: Int,
      cuid: Int,
      plan: LogicalPlanPojo = searchPlan(),
      uid: Int = ownerUid,
      by: ExecutionCreator = creator()
  ): CreatedExecution =
    handedOver.created(
      by.create(
        request(wid, cuid, plan),
        user(uid),
        requestUri,
        FixtureCompilingService.authorizationOf(uid)
      )
    )

  /** The plan the unit of `execution` was handed, read as the unit reads it. */
  private def planOf(execution: CreatedExecution): ExecutionPlan =
    PhysicalPlanCodec.decode(PhysicalPlanCodec.fromJson(execution.plan))

  /** The saved results the plan of `execution` has its unit read. */
  private def readBy(execution: CreatedExecution): Map[GlobalPortIdentity, CachedResult] =
    planOf(execution).context.matchedResults

  /** The logical operators the unit of `execution` skips, as its scheduler decides. */
  private def skippedBy(execution: CreatedExecution): Set[String] = {
    val plan = planOf(execution)
    ResultReuse
      .of(plan.context, plan.plan, plan.context.matchedResults)
      .skipped
      .map(_.logicalOpId.id)
  }

  // --- what a unit leaves ---

  private def tableOfLines(uri: URI, rows: Int): URI = {
    val schema = Schema().add("line", AttributeType.STRING)
    val document =
      DocumentFactory.createDocument(uri, schema).asInstanceOf[VirtualDocument[Tuple]]
    val writer = document.writer(UUID.randomUUID().toString)
    writer.open()
    (1 to rows).foreach(line => writer.putOne(Tuple(schema, Array[Any](s"line $line"))))
    writer.close()
    uri
  }

  /**
    * Leaves of `execution` of `wid` what its unit does when it ends as `ending`: the
    * result and the state table of each result it keeps and computes itself, `rows` rows in
    * each result; its statistics, which say that each of `completed` completed, as an operator
    * that was executed to its end and one whose result was reused both do; and its log, ended.
    *
    * @return the results it computed
    */
  private def ran(
      wid: Int,
      execution: CreatedExecution,
      rows: Int,
      completed: Seq[String] = Seq("scan", "search"),
      ending: String = "COMPLETED"
  ): Seq[KeptResult] = {
    val (workflowId, executionId) = (WorkflowIdentity(wid), ExecutionIdentity(execution.eid))
    val computed = KeptResults.of(execution.eid).filterNot(_.isReused)
    computed.foreach { kept =>
      ExecutionTables.tablesOfResult(kept.uri).foreach(tableOfLines(_, rows))
    }
    val statistics = RuntimeStatisticsStore.statisticsUri(workflowId, executionId, None)
    RuntimeStatisticsStore.create(statistics)
    val atMs = System.currentTimeMillis()
    RuntimeStatisticsStore.append(
      statistics,
      completed.map { operator =>
        RuntimeStatisticsRow(
          operator,
          atMs,
          0,
          0,
          rows,
          rows * 10L,
          0,
          0,
          0,
          1,
          WorkflowExecutionStatus.Completed.toInt
        )
      }
    )
    logged(wid, execution, Seq("READY", "RUNNING", ending))
    computed
  }

  /** Makes the log of `execution` of `wid`, as its unit does, with a row for each of `states`. */
  private def logged(wid: Int, execution: CreatedExecution, states: Seq[String]): URI = {
    val atMs = System.currentTimeMillis()
    val log =
      ExecutionLogStore.logUri(WorkflowIdentity(wid), ExecutionIdentity(execution.eid), None)
    ExecutionLogStore.create(log, atMs, 30000L)
    states.zipWithIndex.foreach {
      case (state, index) =>
        ExecutionLogStore.append(
          log,
          Seq(ExecutionLogEntry.state(index + 1L, atMs + index, state)),
          atMs + index
        )
    }
    log
  }

  /** Stamps unit `cuid` terminated, as the unit manager does when it is swept. */
  private def terminate(cuid: Int): Unit =
    getDSLContext
      .update(WORKFLOW_COMPUTING_UNIT)
      .set(WORKFLOW_COMPUTING_UNIT.TERMINATE_TIME, new Timestamp(System.currentTimeMillis()))
      .set(
        WORKFLOW_COMPUTING_UNIT.TERMINATION_REASON,
        WorkflowComputingUnitTerminationReasonEnum.GARBAGE_COLLECTED
      )
      .where(WORKFLOW_COMPUTING_UNIT.CUID.eq(Integer.valueOf(cuid)))
      .execute()

  private def closingOf(execution: CreatedExecution): Option[ClosingRecord] =
    ExecutionRecords.find(execution.eid).flatMap(_.closing)

  /** The select grants that reading the result at `uri`, with the state of its port, takes. */
  private def readGrantsOf(uri: URI): Map[String, Seq[String]] =
    ExecutionTables
      .tablesOfResult(uri)
      .map { table =>
        val (namespace, name) = ExecutionTables.nameOf(table)
        RecordingLakekeeper.tableIdOf(
          StorageConfig.icebergRESTCatalogWarehouseName,
          namespace,
          name
        ) -> Seq("select")
      }
      .toMap

  private def tableGrantsOf(execution: CreatedExecution): Map[String, Seq[String]] =
    catalogAccess.management.tableGrantsOf(ExecutionCatalogAccess.userOf(execution.eid))

  // --- lookups ---

  /** The Dashboard service's lookup, compiling as [[creator]] does. */
  private val lookup =
    new SavedResultLookup(compiling = new FixtureCompilingService(), warehousesEnabled = false)

  /** The saved results that hold for `plan` of `wid`, as `uid` is answered them. */
  private def savedFor(
      wid: Int,
      plan: LogicalPlanPojo = searchPlan(),
      uid: Int = ownerUid
  ): Seq[SavedOperatorResult] =
    lookup.find(
      SavedResultsRequest(wid, TestUtils.sentWorkflow(plan), None),
      user(uid),
      FixtureCompilingService.authorizationOf(uid)
    )

  /** The status and the message a lookup is refused with. */
  private def refusalOf(lookedUp: => Any): (Int, String) = {
    val refused = intercept[WebApplicationException](lookedUp)
    (refused.getResponse.getStatus, refused.getMessage)
  }

  // --- an unchanged workflow ---

  "A create" should "have an execution of an unchanged workflow read the result the one before it saved, and execute no operator" in {
    val (wid, cuid) = (freshWorkflow(), freshUnit())
    val first = created(wid, cuid)
    // Nothing is saved yet: the first computes everything, into a table of its own.
    readBy(first) shouldBe empty
    skippedBy(first) shouldBe empty
    val Seq(own) = KeptResults.of(first.eid)
    own shouldBe KeptResult(first.eid, searchPort, own.uri, None)
    own.writer shouldBe first.eid
    keyAndWriterOf(first.eid, searchPort)._1.map(_.length) shouldBe Some(64)
    tableGrantsOf(first) shouldBe empty
    ran(wid, first, rows = 5) shouldBe Seq(own)

    val second = created(wid, cuid)

    // The create closed the first, which counted the result its search completed.
    ExecutionRecords.find(first.eid).flatMap(_.closing).map(_.outcome) shouldBe
      Some(WorkflowExecutionStatus.Completed)
    KeptResults.of(first.eid) shouldBe Seq(own.copy(rowCount = Some(5L)))
    // The plan its unit is handed reads that result, by the location its table hangs off.
    readBy(second) shouldBe
      Map(searchPort -> CachedResult(VFSURIFactory.portBaseOf(own.uri), Some(5L)))
    skippedBy(second) shouldBe Set("scan", "search")
    // The result it keeps is that table: nothing is copied, and it writes none of its own.
    KeptResults.of(second.eid) shouldBe Seq(KeptResult(second.eid, searchPort, own.uri, Some(5L)))
    keyAndWriterOf(second.eid, searchPort) shouldBe
      ((keyAndWriterOf(first.eid, searchPort)._1, Some(first.eid)))
    // Its catalog user may read the table, and the state of its port, and no other of the
    // first's tables.
    tableGrantsOf(second) shouldBe readGrantsOf(own.uri)
    // Its unit takes the plan.
    ExecutionStart
      .check(second.plan, ownerUid, warehousesEnabled = false, None)
      .map(_.context.matchedResults) shouldBe Right(readBy(second))
  }

  it should "keep the table for the executions that go on reading it, whatever becomes of the row that first offered it" in {
    val (wid, cuid) = (freshWorkflow(), freshUnit())
    val first = created(wid, cuid)
    val Seq(saved) = ran(wid, first, rows = 5)
    val second = created(wid, cuid)
    // The second reads all it keeps: its unit writes its log and its statistics alone.
    ran(wid, second, rows = 0) shouldBe empty

    val third = created(wid, cuid)

    // The second is closed: the first's result gives way to it, and its table stays, named by
    // the second's row, which is where the third found it.
    KeptResults.of(first.eid) shouldBe empty
    ExecutionTables.tablesOfResult(saved.uri).foreach(ExecutionTables.exists(_) shouldBe true)
    val reused = KeptResult(second.eid, searchPort, saved.uri, Some(5L))
    KeptResults.of(second.eid) shouldBe Seq(reused)
    readBy(third) shouldBe
      Map(searchPort -> CachedResult(VFSURIFactory.portBaseOf(saved.uri), Some(5L)))
    KeptResults.of(third.eid) shouldBe Seq(reused.copy(eid = third.eid))
    // It still says which execution wrote the table.
    keyAndWriterOf(third.eid, searchPort)._2 shouldBe Some(first.eid)
    tableGrantsOf(third) shouldBe readGrantsOf(saved.uri)

    // The results of the first expire: the table outlives them, for the two that name it.
    expiry.expire(first.eid) shouldBe true
    ExecutionTables.tablesOfResult(saved.uri).foreach(ExecutionTables.exists(_) shouldBe true)
    readBy(created(wid, cuid)).keySet shouldBe Set(searchPort)
  }

  // --- a changed workflow ---

  it should "compute a port again when what is upstream of it changed, and have the new result take the place of the old" in {
    val (wid, cuid) = (freshWorkflow(), freshUnit())
    val first = created(wid, cuid)
    val Seq(old) = ran(wid, first, rows = 5)

    val second = created(wid, cuid, searchPlan(keyword = "Europe"))

    // Another search: its key is another, so nothing is read, and it writes a table of its own.
    readBy(second) shouldBe empty
    skippedBy(second) shouldBe empty
    val Seq(own) = KeptResults.of(second.eid)
    own.writer shouldBe second.eid
    own.rowCount shouldBe None
    keyAndWriterOf(second.eid, searchPort)._1 should not be keyAndWriterOf(first.eid, searchPort)._1
    tableGrantsOf(second) shouldBe empty
    ran(wid, second, rows = 2)

    // Once it is closed, the old result of the port gives way to it.
    val third = created(wid, cuid, searchPlan(keyword = "Europe"))

    KeptResults.of(first.eid) shouldBe empty
    ExecutionTables.exists(old.uri) shouldBe false
    readBy(third) shouldBe
      Map(searchPort -> CachedResult(VFSURIFactory.portBaseOf(own.uri), Some(2L)))
    // The workflow as it was before finds its result no more, and computes it again.
    readBy(created(wid, cuid)) shouldBe empty
  }

  it should "have an execution with an operator appended read the saved result of what is unchanged, and execute the new operator alone" in {
    val (wid, cuid) = (freshWorkflow(), freshUnit())
    val limitPort = port("limit")
    val first = created(wid, cuid)
    val Seq(saved) = ran(wid, first, rows = 5)

    val second = created(wid, cuid, limitedPlan())

    // The limit reads what the search saved; the scan and the search are skipped.
    readBy(second) shouldBe
      Map(searchPort -> CachedResult(VFSURIFactory.portBaseOf(saved.uri), Some(5L)))
    skippedBy(second) shouldBe Set("scan", "search")
    // It keeps a result of its own for the limit, and a row for the result it reads, though
    // its workflow stores the limit's alone: the table stays for as long as it may read it.
    planOf(second).resultTables.map(_.port) shouldBe Seq(limitPort)
    val Seq(limited, read) = KeptResults.of(second.eid)
    limited shouldBe KeptResult(second.eid, limitPort, limited.uri, None)
    limited.writer shouldBe second.eid
    read shouldBe KeptResult(second.eid, searchPort, saved.uri, Some(5L))
    keyAndWriterOf(second.eid, searchPort)._2 shouldBe Some(first.eid)
    keyAndWriterOf(second.eid, limitPort)._2 shouldBe None
    tableGrantsOf(second) shouldBe readGrantsOf(saved.uri)
    ran(wid, second, rows = 2, completed = Seq("scan", "search", "limit")) shouldBe Seq(limited)

    // The same workflow again reads the limit's result, and nothing upstream of it.
    val third = created(wid, cuid, limitedPlan())

    readBy(third) shouldBe
      Map(limitPort -> CachedResult(VFSURIFactory.portBaseOf(limited.uri), Some(2L)))
    skippedBy(third) shouldBe Set("scan", "search", "limit")
    KeptResults.of(third.eid) shouldBe Seq(KeptResult(third.eid, limitPort, limited.uri, Some(2L)))
    // What the search saved is still the second's to offer: the search alone finds it there.
    readBy(created(wid, cuid)) shouldBe
      Map(searchPort -> CachedResult(VFSURIFactory.portBaseOf(saved.uri), Some(5L)))
  }

  it should "count the result of an operator that completed in an execution that failed further down, and no other of its results" in {
    val (wid, cuid) = (freshWorkflow(), freshUnit())
    val limitPort = port("limit")
    val plan = limitedPlan(viewed = List("search"))
    val first = created(wid, cuid, plan)
    val Seq(limited, searched) = KeptResults.of(first.eid)
    (limited.port, searched.port) shouldBe ((limitPort, searchPort))
    // The limit failed: its result is not whole.
    ran(wid, first, rows = 4, completed = Seq("scan", "search"), ending = "FAILED")

    val second = created(wid, cuid, plan)

    ExecutionRecords.find(first.eid).flatMap(_.closing).map(_.outcome) shouldBe
      Some(WorkflowExecutionStatus.Failed)
    KeptResults.of(first.eid) shouldBe Seq(limited, searched.copy(rowCount = Some(4L)))
    // The next execution reads what the search saved, and executes the limit again.
    readBy(second) shouldBe
      Map(searchPort -> CachedResult(VFSURIFactory.portBaseOf(searched.uri), Some(4L)))
    skippedBy(second) shouldBe Set("scan", "search")
    KeptResults.of(second.eid).map(kept => (kept.port, kept.writer)) shouldBe
      Seq(limitPort -> second.eid, searchPort -> first.eid)
  }

  // --- whose results, and which executions ---

  it should "have another user of the workflow compute what its owner saved" in {
    val (wid, ownersUnit, readersUnit) = (freshWorkflow(), freshUnit(), freshUnit(readerUid))
    val owners = created(wid, ownersUnit)
    ran(wid, owners, rows = 5)
    // Counted, as the owner's next create finds.
    readBy(created(wid, ownersUnit)).keySet shouldBe Set(searchPort)

    val readers = created(wid, readersUnit, uid = readerUid)

    readBy(readers) shouldBe empty
    KeptResults.of(readers.eid).map(_.writer) shouldBe Seq(readers.eid)
    tableGrantsOf(readers) shouldBe empty
  }

  it should "look for no saved result for an execution that writes a replay log, and offer none of its results" in {
    val (wid, cuid) = (freshWorkflow(), freshUnit())
    val logRoot = Files.createTempDirectory("saved-result-reuse-spec").toUri
    val first = created(wid, cuid)
    ran(wid, first, rows = 5)

    val logging = created(wid, cuid, by = creator(logRoot = Some(logRoot)))

    planOf(logging).replayLog should not be empty
    readBy(logging) shouldBe empty
    KeptResults.of(logging.eid).map(_.writer) shouldBe Seq(logging.eid)
    // Its port has no key: its result, counted like any other, is found by no later execution.
    keyAndWriterOf(logging.eid, searchPort) shouldBe ((None, None))
    ran(wid, logging, rows = 4)

    val after = created(wid, cuid)

    KeptResults.of(logging.eid).map(_.rowCount) shouldBe Seq(Some(4L))
    readBy(after) shouldBe empty
  }

  it should "look for no saved result for a workflow with a loop, and offer none of its results" in {
    val (wid, cuid) = (freshWorkflow(), freshUnit())
    val endPort = port("end")
    val first = created(wid, cuid, loopPlan())
    planOf(first).plan.hasLoop shouldBe true
    KeptResults.of(first.eid).map(_.port) shouldBe Seq(endPort)
    keyAndWriterOf(first.eid, endPort) shouldBe ((None, None))
    ran(wid, first, rows = 2, completed = Seq("lines", "start", "limit", "end"))

    val second = created(wid, cuid, loopPlan())

    KeptResults.of(first.eid).map(_.rowCount) shouldBe Seq(Some(2L))
    readBy(second) shouldBe empty
    skippedBy(second) shouldBe empty
    KeptResults.of(second.eid).map(_.writer) shouldBe Seq(second.eid)
  }

  // --- the executions that ended before a create ---

  it should "wait for the executions before it to be closed, and not for what gives way to them to be let go of" in {
    val (wid, cuid) = (freshWorkflow(), freshUnit())
    val first = created(wid, cuid)
    val Seq(saved) = ran(wid, first, rows = 5)
    // Letting go of what gives way to a closed execution's results takes as long as the case
    // has it take.
    val (asked, letGo) = (new CountDownLatch(1), new CountDownLatch(1))
    val slow = new ExecutionExpiry(
      warehousesEnabled = false,
      deleteBinaries = _ => (),
      access = catalogAccess
    ) {
      override def releaseReplaced(execution: ExecutionRecord): Boolean = {
        asked.countDown()
        letGo.await(60, TimeUnit.SECONDS)
        super.releaseReplaced(execution)
      }
    }
    val thread = Executors.newSingleThreadExecutor()
    try {
      val second = created(wid, cuid, by = creator(background = thread, expiring = slow))

      // Answered while that is still under way: the first was closed, and its result counted
      // and read.
      letGo.getCount shouldBe 1L
      asked.await(30, TimeUnit.SECONDS) shouldBe true
      KeptResults.of(first.eid) shouldBe Seq(saved.copy(rowCount = Some(5L)))
      readBy(second).keySet shouldBe Set(searchPort)
    } finally {
      letGo.countDown()
      thread.shutdown()
      thread.awaitTermination(60, TimeUnit.SECONDS) shouldBe true
    }
  }

  it should "close the user's execution that ended, on whatever unit, before it looks for saved results, and read the result it kept" in {
    val (wid, firstUnit, otherUnit) = (freshWorkflow(), freshUnit(), freshUnit())
    val first = created(wid, firstUnit)
    val Seq(saved) = ran(wid, first, rows = 5)
    // Its unit ended it, and no closing job has closed it: nothing of it is offered yet.
    closingOf(first) shouldBe None
    saved.rowCount shouldBe None

    val second = created(wid, otherUnit)

    // Closed with the ending its log shows, which counted its result.
    closingOf(first).map(closing => (closing.outcome, closing.fromLog)) shouldBe
      Some((WorkflowExecutionStatus.Completed, true))
    KeptResults.of(first.eid) shouldBe Seq(saved.copy(rowCount = Some(5L)))
    // The second reads that result: its row names the first's table, written by the first.
    readBy(second) shouldBe
      Map(searchPort -> CachedResult(VFSURIFactory.portBaseOf(saved.uri), Some(5L)))
    skippedBy(second) shouldBe Set("scan", "search")
    KeptResults.of(second.eid) shouldBe Seq(KeptResult(second.eid, searchPort, saved.uri, Some(5L)))
    keyAndWriterOf(second.eid, searchPort)._2 shouldBe Some(first.eid)
  }

  it should "leave to the closing job an execution whose log shows no ending, and read nothing of it" in {
    val (wid, cuid, goneUnit) = (freshWorkflow(), freshUnit(), freshUnit())
    val executing = created(wid, cuid)
    logged(wid, executing, Seq("READY", "RUNNING"))
    // Its unit is gone: the job closes it as lost, unless the rows of its log hold an ending.
    val ofGoneUnit = created(wid, goneUnit)
    logged(wid, ofGoneUnit, Seq("READY", "RUNNING"))
    terminate(goneUnit)

    val next = created(wid, cuid)

    Seq(executing, ofGoneUnit).foreach { earlier =>
      withClue(s"execution ${earlier.eid}: ") {
        closingOf(earlier) shouldBe None
        KeptResults.of(earlier.eid).map(_.rowCount) shouldBe Seq(None)
      }
    }
    readBy(next) shouldBe empty
    skippedBy(next) shouldBe empty
    KeptResults.of(next.eid).map(_.writer) shouldBe Seq(next.eid)
  }

  it should "go on without reuse when the look at an execution before it fails" in {
    val (wid, cuid) = (freshWorkflow(), freshUnit())
    val first = created(wid, cuid)
    ran(wid, first, rows = 5)
    val lakeDown = quietCloser(label = _ => throw new IllegalStateException("the lake is down"))
    val databaseDown = new ExecutionCloser(
      emails = new WorkflowEmailNotifier((_, _) => Right(())),
      emailThread = _.run()
    ) {
      override def close(execution: ExecutionRecord, ending: Ending, fromLog: Boolean): Boolean =
        throw new IllegalStateException("the database is down")
    }

    Seq(lakeDown, databaseDown).foreach { closer =>
      val next = created(wid, cuid, by = creator(closer = closer))

      withClue(s"execution ${next.eid}: ") {
        closingOf(first) shouldBe None
        KeptResults.of(first.eid).map(_.rowCount) shouldBe Seq(None)
        readBy(next) shouldBe empty
        KeptResults.of(next.eid).map(_.writer) shouldBe Seq(next.eid)
      }
    }
    // Left as it was: a look that succeeds closes it.
    readBy(created(wid, cuid)).keySet shouldBe Set(searchPort)
  }

  it should "go on without the look at an execution before it once that takes longer than its limit, and leave the look to close it" in {
    val (wid, cuid) = (freshWorkflow(), freshUnit())
    val first = created(wid, cuid)
    val Seq(saved) = ran(wid, first, rows = 5)
    val firstLog =
      ExecutionLogStore.logUri(WorkflowIdentity(wid), ExecutionIdentity(first.eid), None)
    // The lake answers the read of the first's log once the case lets it.
    val (reading, answer) = (new CountDownLatch(1), new CountDownLatch(1))
    val slow = quietCloser(label = uri => {
      if (uri == firstLog) {
        reading.countDown()
        answer.await(60, TimeUnit.SECONDS)
      }
      ExecutionLogStore.label(uri)
    })
    val thread = Executors.newSingleThreadExecutor()
    try {
      val second =
        created(wid, cuid, by = creator(background = thread, closer = slow, lookLimit = 200.millis))

      // Answered while the look was reading: nothing of the first is counted, or read.
      reading.await(30, TimeUnit.SECONDS) shouldBe true
      answer.getCount shouldBe 1L
      closingOf(first) shouldBe None
      readBy(second) shouldBe empty
      KeptResults.of(second.eid).map(_.writer) shouldBe Seq(second.eid)

      // The look goes on once the lake answers, and closes the first.
      answer.countDown()
      val looked = new CountDownLatch(1)
      thread.execute(() => looked.countDown())
      looked.await(60, TimeUnit.SECONDS) shouldBe true
      closingOf(first).map(_.fromLog) shouldBe Some(true)
      KeptResults.of(first.eid) shouldBe Seq(saved.copy(rowCount = Some(5L)))
    } finally {
      answer.countDown()
      thread.shutdown()
      thread.awaitTermination(60, TimeUnit.SECONDS) shouldBe true
    }
  }

  it should "not look at another user's open execution of the workflow" in {
    val (wid, owned, readersUnit) = (freshWorkflow(), freshUnit(), freshUnit(readerUid))
    val owners = created(wid, owned)
    ran(wid, owners, rows = 5)
    val read = new ConcurrentLinkedQueue[URI]()
    val noting = quietCloser(label = uri => {
      read.add(uri)
      ExecutionLogStore.label(uri)
    })

    val readers = created(wid, readersUnit, uid = readerUid, by = creator(closer = noting))

    read.asScala shouldBe empty
    closingOf(owners) shouldBe None
    KeptResults.of(owners.eid).map(_.rowCount) shouldBe Seq(None)
    readBy(readers) shouldBe empty
    // The owner's next create closes it, and reads its result.
    readBy(created(wid, owned)).keySet shouldBe Set(searchPort)
  }

  // --- a saved result that goes while a create is under way ---

  it should "make the plan again, reading nothing, when a saved result is let go of before it could keep it" in {
    val (wid, cuid) = (freshWorkflow(), freshUnit())
    val first = created(wid, cuid)
    val Seq(saved) = ran(wid, first, rows = 5)
    // A plan is written between the look for saved results and their recording: there, the
    // first's results go, as when it is deleted.
    val once = new AtomicBoolean(true)
    val racing = creator(beforeWritten =
      () =>
        if (once.getAndSet(false)) {
          KeptResults.of(first.eid).map(_.rowCount) shouldBe Seq(Some(5L))
          expiry.dropAll(first.eid)
        }
    )

    val second = created(wid, cuid, by = racing)

    once.get() shouldBe false
    ExecutionTables.exists(saved.uri) shouldBe false
    readBy(second) shouldBe empty
    skippedBy(second) shouldBe empty
    KeptResults.of(second.eid).map(_.writer) shouldBe Seq(second.eid)
    tableGrantsOf(second) shouldBe empty
  }

  it should "compute a result again when a table of the saved one is gone from the lake, and offer that one to no later execution" in {
    val (wid, cuid) = (freshWorkflow(), freshUnit())
    val first = created(wid, cuid)
    val Seq(saved) = ran(wid, first, rows = 5)
    // The result is there, and the state of its port, which a unit reads with it, is not.
    ExecutionTables.drop(VFSURIFactory.stateURI(VFSURIFactory.portBaseOf(saved.uri))) shouldBe true

    val second = created(wid, cuid)

    readBy(second) shouldBe empty
    skippedBy(second) shouldBe empty
    KeptResults.of(second.eid).map(_.writer) shouldBe Seq(second.eid)
    tableGrantsOf(second) shouldBe empty
    // The first keeps its row, counted no more: the next execution does not find it either.
    KeptResults.of(first.eid) shouldBe Seq(saved)
    saved.rowCount shouldBe None
    readBy(created(wid, cuid)) shouldBe empty
  }

  it should "let go of the saved result it recorded when its unit refuses its plan" in {
    val (wid, cuid) = (freshWorkflow(), freshUnit())
    val first = created(wid, cuid)
    val Seq(saved) = ran(wid, first, rows = 5)
    val refusing = new RecordingComputingUnits(Refused("The unit is shutting down."))

    val refused = intercept[WebApplicationException] {
      creator(units = refusing)
        .create(
          request(wid, cuid, searchPlan()),
          user(ownerUid),
          requestUri,
          FixtureCompilingService.authorizationOf(ownerUid)
        )
    }

    refused.getResponse.getStatus shouldBe 409
    val Seq(handed) = refusing.starts
    val eid = ExecutionStart.executionNamedBy(handed.text).get
    // The plan it was refused read the saved result, and its row is gone with its namespace.
    PhysicalPlanCodec
      .decode(PhysicalPlanCodec.fromJson(handed.text))
      .context
      .matchedResults
      .keySet shouldBe Set(searchPort)
    KeptResults.of(eid) shouldBe empty
    // The result stays the first's to offer.
    KeptResults.of(first.eid) shouldBe Seq(saved.copy(rowCount = Some(5L)))
    ExecutionTables.exists(saved.uri) shouldBe true
    readBy(created(wid, cuid)).keySet shouldBe Set(searchPort)
  }

  // --- the saved results that hold for a workflow as it is ---

  "A lookup" should "answer the result an operator of the workflow has saved, with the execution that keeps it and when the one that computed it ended" in {
    val (wid, cuid) = (freshWorkflow(), freshUnit())
    val first = created(wid, cuid)
    ran(wid, first, rows = 5)
    // The first is not closed yet: its result is not counted, and nothing is saved.
    savedFor(wid) shouldBe empty

    val second = created(wid, cuid)

    val ended = closingOf(first).map(_.endedAtMs)
    ended should not be empty
    // The second keeps the result the first computed: it is read as the second's, and it is
    // as old as the first.
    val saved = SavedOperatorResult("search", 0, second.eid, ended, "SET_SNAPSHOT", 5L, None)
    savedFor(wid) shouldBe Seq(saved)
    // The lookup made no execution and closed none: the second is still the newest, and open.
    closingOf(second) shouldBe empty
    KeptResults.of(second.eid).map(_.writer) shouldBe Seq(first.eid)
    savedFor(wid) shouldBe Seq(saved)
  }

  it should "leave out an operator that changed and each one downstream of it, and keep what is upstream" in {
    val (wid, cuid) = (freshWorkflow(), freshUnit())
    val plan = limitedPlan(viewed = List("search"))
    val first = created(wid, cuid, plan)
    ran(wid, first, rows = 4, completed = Seq("scan", "search", "limit"))
    // The search alone, executed after it: it keeps the search's result, and not the limit's.
    val second = created(wid, cuid)
    val ended = closingOf(first).map(_.endedAtMs)
    KeptResults.of(second.eid).map(_.port) shouldBe Seq(searchPort)

    // Each operator has the result it saved last: the limit's is the first's to this day. The
    // first's close made the search's result, which the workflow keeps, its first version.
    savedFor(wid, plan) shouldBe Seq(
      SavedOperatorResult("limit", 0, first.eid, ended, "SET_SNAPSHOT", 4L, None),
      SavedOperatorResult("search", 0, second.eid, ended, "SET_SNAPSHOT", 4L, Some(1))
    )
    // Which results a workflow asks to keep is nothing of what holds for it.
    savedFor(wid, limitedPlan()) shouldBe savedFor(wid, plan)

    // Another limit: its result holds no more, and the search's, upstream of it, does.
    val changed = limitedPlan()
    changed.operators.foreach {
      case limit: LimitOpDesc => limit.limit = 3
      case _                  =>
    }
    savedFor(wid, changed).map(_.operatorId) shouldBe Seq("search")
    // Another search: neither holds.
    savedFor(wid, searchPlan(keyword = "Europe")) shouldBe empty
  }

  it should "answer a user nothing of what another user of the workflow saved" in {
    val (wid, cuid) = (freshWorkflow(), freshUnit())
    ran(wid, created(wid, cuid), rows = 5)
    created(wid, cuid)
    savedFor(wid).map(_.operatorId) shouldBe Seq("search")

    // The reader may read the workflow, and would compute its results anew.
    savedFor(wid, uid = readerUid) shouldBe empty
  }

  it should "answer nothing for a workflow with a loop, whose results no execution reuses" in {
    val (wid, cuid) = (freshWorkflow(), freshUnit())
    ran(
      wid,
      created(wid, cuid, loopPlan()),
      rows = 2,
      completed = Seq("lines", "start", "limit", "end")
    )
    created(wid, cuid, loopPlan())

    savedFor(wid, loopPlan()) shouldBe empty
  }

  it should "answer for the part of a workflow that compiles, disabling an operation that does not and each one downstream of it" in {
    val (wid, cuid) = (freshWorkflow(), freshUnit())
    ran(wid, created(wid, cuid), rows = 5)
    created(wid, cuid)
    // A scan with no file chosen, and a search of what it would read: neither compiles.
    val unfinished = Seq(
      named(new CSVScanSourceOpDesc(), "unfinished"),
      named(TestOperators.keywordSearchOpDesc("Region", "Asia"), "after")
    )
    val compiling = new FixtureCompilingService()
    val lookup = new SavedResultLookup(compiling, warehousesEnabled = false)
    def savedOf(plan: LogicalPlanPojo): Seq[String] =
      lookup
        .find(
          SavedResultsRequest(wid, TestUtils.sentWorkflow(plan), None),
          user(ownerUid),
          FixtureCompilingService.authorizationOf(ownerUid)
        )
        .map(_.operatorId)

    // Beside the search that saved its result: that one still holds.
    val both = searchPlan()
    savedOf(
      both.copy(
        operators = both.operators ++ unfinished,
        links = both.links :+ link("unfinished", "after"),
        opsToViewResult = List("after")
      )
    ) shouldBe Seq("search")
    // The plan was made of the scan and the search alone, once the two were found not to
    // compile and were disabled.
    compiling.plansAsked.map {
      case (asked, _) =>
        asked.workflow
          .get("operations")
          .elements()
          .asScala
          .filterNot(_.path("disabled").asBoolean(false))
          .map(_.get("id").asText())
          .toList
    } shouldBe Seq(List("scan", "search", "unfinished", "after"), List("scan", "search"))
    // Alone, nothing of the workflow compiles, and nothing holds for it.
    savedOf(chain(unfinished)) shouldBe empty
  }

  it should "refuse a user who may not read the workflow, a request without one, and a workflow the compiler cannot read" in {
    val wid = freshWorkflow()
    val strangerUid = 9843

    refusalOf(savedFor(wid, uid = strangerUid)) shouldBe
      ((403, s"You do not have access to workflow $wid."))
    refusalOf(
      lookup.find(
        SavedResultsRequest(wid, null, None),
        user(ownerUid),
        FixtureCompilingService.authorizationOf(ownerUid)
      )
    ) shouldBe ((400, "The request has no workflow."))
    refusalOf(
      lookup.find(
        SavedResultsRequest(0, TestUtils.sentWorkflow(searchPlan()), None),
        user(ownerUid),
        FixtureCompilingService.authorizationOf(ownerUid)
      )
    ) shouldBe ((400, "The request names no workflow."))
    // The search twice: no plan is made of a workflow that has two things of one id.
    val twice = searchPlan()
    refusalOf(
      savedFor(wid, twice.copy(operators = twice.operators :+ twice.operators.last))
    ) shouldBe
      ((400, "Two things of the workflow have the id search:output-0."))
  }
}
