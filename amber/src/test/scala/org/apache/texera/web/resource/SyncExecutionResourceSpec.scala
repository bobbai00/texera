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

package org.apache.texera.web.resource

import com.fasterxml.jackson.databind.ObjectMapper
import com.fasterxml.jackson.databind.node.ObjectNode
import org.apache.texera.amber.core.storage.model.BufferedItemWriter
import org.apache.texera.amber.core.storage.{
  ConsoleMessageStore,
  ConsoleRow,
  DocumentFactory,
  VFSURIFactory,
  WarehouseUnavailableException
}
import org.apache.texera.amber.core.tuple.{Attribute, AttributeType, Schema, Tuple}
import org.apache.texera.amber.core.virtualidentity.{
  ExecutionIdentity,
  OperatorIdentity,
  PhysicalOpIdentity,
  WorkflowIdentity
}
import org.apache.texera.amber.core.executor.OpExecWithClassName
import org.apache.texera.amber.core.workflow.{
  CostHints,
  ExecutionPlan,
  GlobalPortIdentity,
  InputPort,
  PhysicalOp,
  PhysicalPlan,
  PortIdentity,
  WorkflowContext
}
import org.apache.texera.amber.engine.architecture.rpc.controlcommands.{
  ConsoleMessage,
  ConsoleMessageType
}
import org.apache.texera.amber.engine.architecture.rpc.controlreturns.WorkflowAggregatedState
import org.apache.texera.amber.engine.architecture.rpc.controlreturns.WorkflowAggregatedState._
import org.apache.texera.amber.engine.architecture.worker.statistics.{
  PortTupleMetricsMapping,
  TupleMetrics
}
import org.apache.texera.amber.engine.common.executionrecord.RecordingExecutionRecorder
import org.apache.texera.amber.engine.common.executionruntimestate.{
  ExecutionConsoleStore,
  OperatorConsole,
  OperatorMetrics,
  OperatorStatistics
}
import org.apache.texera.amber.engine.e2e.TestUtils
import org.apache.texera.amber.operator.{FixtureInputs, TestOperators}
import org.apache.texera.amber.operator.limit.LimitOpDesc
import org.apache.texera.amber.operator.source.scan.text.TextInputSourceOpDesc
import org.apache.texera.amber.util.serde.GlobalPortIdentitySerde.SerdeOps
import org.apache.texera.auth.util.HeaderField
import org.apache.texera.common.compiler.model.{LogicalLink, LogicalPlanPojo}
import org.apache.texera.common.config.StorageConfig
import org.apache.texera.dao.{MockTexeraDB, ResourceFixtures}
import org.apache.texera.dao.jooq.generated.tables.daos.UserDao
import org.apache.texera.dao.jooq.generated.tables.pojos.User
import org.apache.texera.web.WorkflowLifecycleManager
import org.apache.texera.web.model.http.request.execution.CreateExecutionRequest
import org.apache.texera.web.model.websocket.event.WorkflowStateEvent
import org.apache.texera.web.service.execution.{
  CostHintsLoader,
  CreatedExecution,
  ExecutionCreator,
  ExecutionExpiry,
  FixtureCompilingService,
  RecordingCatalogAccess,
  RecordingComputingUnits
}
import org.apache.texera.web.service.{WorkflowExecutionService, WorkflowService}
import org.apache.texera.web.storage.{ExecutionStateStore, ResultUris}
import org.scalatest.flatspec.AnyFlatSpec
import org.scalatest.matchers.should.Matchers
import org.scalatest.{BeforeAndAfterAll, PrivateMethodTester}

import java.net.URI
import java.sql.Timestamp
import java.util.concurrent.{ConcurrentLinkedQueue, FutureTask, TimeUnit}
import javax.ws.rs.WebApplicationException
import javax.ws.rs.core.HttpHeaders
import scala.collection.concurrent.TrieMap
import scala.concurrent.duration.{DurationInt, FiniteDuration}
import scala.jdk.CollectionConverters._
import scala.util.Try
import io.opentelemetry.api.GlobalOpenTelemetry
import io.opentelemetry.api.trace.StatusCode
import io.opentelemetry.sdk.OpenTelemetrySdk
import io.opentelemetry.sdk.common.CompletableResultCode
import io.opentelemetry.sdk.trace.SdkTracerProvider
import io.opentelemetry.sdk.trace.`export`.{SimpleSpanProcessor, SpanExporter}
import io.opentelemetry.sdk.trace.data.SpanData
import org.apache.texera.observability.SpanAttrs

/**
  * Unit tests for the route the agent service waits on for the results of an execution it had
  * the Dashboard service start: "wait for this execution and hand me what it produced".
  *
  * Two of the resource's methods are public (`awaitExecution`, `healthCheck`); the others
  * are `private def`. `awaitExecution` is driven for real here, on executions the Dashboard's
  * `ExecutionCreator` made and handed over, each started as a unit starts the plan it is handed,
  * on a workflow service whose runs have no engine (what a run does with its plan is
  * `WorkflowExecutionServiceSpec`'s, and what a start does `WorkflowServiceSpec`'s). The
  * result-shaping helpers it calls cannot be reached that way: every one of them only produces an
  * observable difference once the engine has populated the stats/console stores or written
  * Iceberg results. They are therefore driven through `PrivateMethodTester` over fixtures that
  * stand in for that state, and each such test says which engine state it is standing in for.
  *
  * `collectOperatorResult` needs the most of those fixtures, and gets a real one: `storeResult`
  * below writes an actual Iceberg result table through `DocumentFactory` on the ambient catalog
  * and keeps its URI as a run keeps what its engine reports (`ResultUris`), which is all the
  * method needs — it takes the run's result URIs as a parameter, so no engine, coordinator
  * or client is involved. Two things to know before touching those tests: its
  * outermost `catch` turns any storage failure into a well-formed `("table", None, ...)`, so an
  * assertion weaker than the row contents passes on a fixture that never opened a document; and
  * its front/back split is exact arithmetic, so the char budgets are multiples of a measured
  * per-row size (`rowChars`) rather than round numbers, which land in a neighbouring branch.
  *
  * Deliberately NOT covered, and why:
  *   - the engine shutdown of the run a wait stops. The runs here have no engine; that ending a
  *     run shuts its engine down is `WorkflowExecutionServiceSpec`'s. What stopping records is
  *     pinned below.
  *   - a run that ends while `awaitExecution` waits for it. The runs here are in the state
  *     the wait ends on by the time it looks, or stay as they are until its timeout.
  */
class SyncExecutionResourceSpec
    extends AnyFlatSpec
    with Matchers
    with BeforeAndAfterAll
    with MockTexeraDB
    with PrivateMethodTester {

  /**
    * Repo-unique ids. Result and console storage URIs are derived from the workflow id, so a value
    * another suite also uses could collide inside the single JVM sbt runs amber's suites in. 9317
    * appears nowhere else in the repository.
    */
  private val testWid = 9317
  private val testUid = 9317

  /**
    * The computing unit the executions run by id are created for. A unit's id is a resource's,
    * from the sequence the workflow's id is from, so it is not the workflow's.
    */
  private val testCuid = 9319

  /** A second computing unit, which the console and result fixtures belong to. */
  private val fixtureCuid = 9318

  private val resource = new SyncExecutionResource()

  // Captures the spans the resource emits so a case can assert their status and attributes.
  private val exportedSpans =
    java.util.Collections.synchronizedList(new java.util.ArrayList[SpanData]())
  private object CollectingSpanExporter extends SpanExporter {
    override def `export`(spans: java.util.Collection[SpanData]): CompletableResultCode = {
      exportedSpans.addAll(spans)
      CompletableResultCode.ofSuccess()
    }
    override def flush(): CompletableResultCode = CompletableResultCode.ofSuccess()
    override def shutdown(): CompletableResultCode = CompletableResultCode.ofSuccess()
  }

  private val stateToString = PrivateMethod[String](Symbol("stateToString"))
  private val isTerminalState = PrivateMethod[Boolean](Symbol("isTerminalState"))
  private val isCausedByTimeout = PrivateMethod[Boolean](Symbol("isCausedByTimeout"))
  private val hasConsoleError = PrivateMethod[Boolean](Symbol("hasConsoleError"))
  private val isTargetFinished = PrivateMethod[Boolean](Symbol("isTargetFinished"))
  private val symmetricTruncateCellValue =
    PrivateMethod[String](Symbol("symmetricTruncateCellValue"))
  private val truncateSingleTuple = PrivateMethod[ObjectNode](Symbol("truncateSingleTuple"))
  private val estimateTupleSize = PrivateMethod[Int](Symbol("estimateTupleSize"))
  private val isVisualizationTuple = PrivateMethod[Boolean](Symbol("isVisualizationTuple"))
  private val collectOperatorInfos =
    PrivateMethod[Map[String, OperatorInfo]](Symbol("collectOperatorInfos"))

  private type CollectedResult = (String, Option[Any], Option[Int], Option[Int], Option[Boolean])
  private val collectOperatorResult =
    PrivateMethod[CollectedResult](Symbol("collectOperatorResult"))

  /** eid of the execution whose console table the `collectOperatorInfos` cases read. */
  private var consoleEid: Int = 0

  /** A second eid, whose console must stay out of the first one's answer. */
  private var otherEid: Int = 0

  /** eid of an execution whose run stored no console: what is answered of it is in memory. */
  private var quietEid: Int = 0

  /** eid of the execution the `collectOperatorResult` fixtures' result URIs name. */
  private var resultEid: Int = 0

  /** Where the results of that execution's run are, as its engine would have reported them. */
  private val resultUris = new ResultUris

  override protected def beforeAll(): Unit = {
    // Install an in-memory span exporter before anything emits a span; TexeraTracer reads the
    // tracer from GlobalOpenTelemetry, so the resource's spans land in exportedSpans.
    GlobalOpenTelemetry.resetForTest()
    GlobalOpenTelemetry.set(
      OpenTelemetrySdk
        .builder()
        .setTracerProvider(
          SdkTracerProvider
            .builder()
            .addSpanProcessor(SimpleSpanProcessor.create(CollectingSpanExporter))
            .build()
        )
        .build()
    )
    initializeDBAndReplaceDSLContext()
    val cfg = getDSLContext.configuration()

    val user = new User
    user.setUid(testUid)
    user.setName("sync_exec_user")
    user.setEmail("sync-exec@example.com")
    new UserDao(cfg).insert(user)

    // The user owns the workflow, so the Dashboard creates executions of it for them.
    ResourceFixtures.workflow(
      getDSLContext,
      testUid,
      "sync_exec_workflow",
      wid = testWid,
      creationTime = new Timestamp(System.currentTimeMillis()),
      lastModifiedTime = new Timestamp(System.currentTimeMillis())
    )
    ResourceFixtures.workflowVersion(
      getDSLContext,
      testWid,
      "{}",
      new Timestamp(System.currentTimeMillis())
    )

    // workflow_executions.cuid is a foreign key: an execution is created for a unit that exists.
    List(testCuid -> "sync_exec_unit", fixtureCuid -> "sync_exec_fixture_unit").foreach {
      case (cuid, name) =>
        ResourceFixtures.computingUnit(
          getDSLContext,
          testUid,
          name,
          cuid = cuid,
          creationTime = new Timestamp(System.currentTimeMillis())
        )
    }

    consoleEid = insertExecution("console-fixture")
    otherEid = insertExecution("console-fixture-other")
    quietEid = insertExecution("console-fixture-none")
    // Whatever an earlier build of this suite left in the catalog the tests share.
    ConsoleMessageStore.drop(consoleUriOf(quietEid))
    resultEid = insertExecution("result-fixture")
  }

  /** The console tables the `collectOperatorInfos` cases make, dropped after the suite. */
  private val madeConsoles = scala.collection.mutable.ArrayBuffer.empty[URI]

  override protected def afterAll(): Unit =
    try {
      madeConsoles.foreach(uri => Try(ConsoleMessageStore.drop(uri)))
    } finally {
      try closeConnectionPool()
      finally GlobalOpenTelemetry.resetForTest()
    }

  private def insertExecution(name: String): Int = {
    import org.apache.texera.dao.jooq.generated.Tables.{WORKFLOW_EXECUTIONS, WORKFLOW_VERSION}
    val vid = getDSLContext
      .select(WORKFLOW_VERSION.VID)
      .from(WORKFLOW_VERSION)
      .where(WORKFLOW_VERSION.WID.eq(testWid))
      .fetchOneInto(classOf[Integer])
    getDSLContext
      .insertInto(WORKFLOW_EXECUTIONS)
      .set(WORKFLOW_EXECUTIONS.VID, vid)
      .set(WORKFLOW_EXECUTIONS.UID, Integer.valueOf(testUid))
      .set(WORKFLOW_EXECUTIONS.CUID, Integer.valueOf(fixtureCuid))
      .set(WORKFLOW_EXECUTIONS.NAME, name)
      .set(WORKFLOW_EXECUTIONS.ENVIRONMENT_VERSION, "test")
      .returning(WORKFLOW_EXECUTIONS.EID)
      .fetchOne()
      .getEid
  }

  /** The console table of execution `eid` of the fixture workflow, in the default warehouse. */
  private def consoleUriOf(eid: Int): URI =
    ConsoleMessageStore.consoleUri(
      WorkflowIdentity(testWid.toLong),
      ExecutionIdentity(eid.toLong),
      None
    )

  /** A console row as a run's record stores one: `message` is whole, however long. */
  private def consoleRow(
      seq: Long,
      opId: String,
      msgType: ConsoleMessageType,
      title: String,
      message: String = ""
  ): ConsoleRow =
    ConsoleRow(
      seq,
      1794873600000L + seq,
      opId,
      s"Worker:WF$testWid-$opId-main-0",
      msgType.name,
      "udf.py",
      title,
      message
    )

  /** Makes the console table of execution `eid`, in its namespace, holding `rows`. */
  private def storeConsole(eid: Int, rows: ConsoleRow*): URI = {
    val uri = consoleUriOf(eid)
    TestUtils.makeExecutionNamespace(eid.toLong)
    ConsoleMessageStore.create(uri)
    madeConsoles += uri
    ConsoleMessageStore.append(uri, rows)
    uri
  }

  private def globalPortIdOf(opId: String): GlobalPortIdentity =
    GlobalPortIdentity(
      PhysicalOpIdentity(OperatorIdentity(opId), "main"),
      PortIdentity(),
      input = false
    )

  /** The result URI of the first external output port of `opId`. */
  private def resultUriOf(opId: String): URI =
    VFSURIFactory.resultURI(
      VFSURIFactory.createPortBaseURI(
        WorkflowIdentity(testWid.toLong),
        ExecutionIdentity(resultEid.toLong),
        globalPortIdOf(opId)
      )
    )

  /** Keeps `uri` as the result of `opId`'s first output port, as the engine's report does. */
  private def reportResultUri(opId: String, uri: URI): Unit =
    resultUris.add(globalPortIdOf(opId), uri)

  private val rowSchema = new Schema(List(new Attribute("v", AttributeType.STRING)))

  private def row(index: Int): Tuple =
    Tuple.builder(rowSchema).add("v", AttributeType.STRING, s"r$index").build()

  /**
    * The size `collectOperatorResult` charges for one `row(i)` with a single-digit index: the 28
    * characters of `{"v":"rN","__row_index__":N}` — pinned as a literal by the first test below —
    * plus the one it reserves for the comma that separates it from the next row of the array.
    */
  private val rowChars = 29

  /**
    * Creates a real Iceberg result table holding `tuples`, and reports its URI so
    * `collectOperatorResult` finds it. Operator ids are prefixed `serc-` and hang off
    * workflow 9317, because an Iceberg table's identity derives from its URI path and sbt runs
    * amber's suites in one unforked JVM: an id another suite also uses would truncate its table.
    */
  private def storeResult(opId: String, tuples: Seq[Tuple], schema: Schema = rowSchema): Unit = {
    val uri = resultUriOf(opId)
    TestUtils.makeExecutionNamespace(resultEid.toLong)
    val writer = DocumentFactory
      .createDocument(uri, schema)
      .writer(opId)
      .asInstanceOf[BufferedItemWriter[Tuple]]
    writer.open()
    tuples.foreach(writer.putOne)
    writer.close()
    reportResultUri(opId, uri)
  }

  private def collect(opId: String, charLimit: Int, cellCharLimit: Int): CollectedResult =
    resource invokePrivate collectOperatorResult(
      resultUris,
      opId,
      charLimit,
      cellCharLimit
    )

  /**
    * The rows of a collected result. Both shapes are accepted because the method really does
    * return both: the visualization branch hands back a Scala `List`, every other branch converts
    * to a `java.util.List` first, and the shared `Option[Any]` return type hides the difference.
    */
  private def rowsOf(result: CollectedResult): List[ObjectNode] =
    result._2.getOrElse(fail("expected a result payload, not an absent one")) match {
      case rows: java.util.List[_] => rows.asScala.toList.map(_.asInstanceOf[ObjectNode])
      case rows: List[_]           => rows.map(_.asInstanceOf[ObjectNode])
      case other                   => fail(s"unexpected result payload: ${other.getClass.getName}")
    }

  private def rowIndexOf(jsonRow: ObjectNode): Int = jsonRow.get("__row_index__").asInt()

  /**
    * An execution with no coordinator, no result service and no client — the pattern
    * `WorkflowExecutionServiceSpec` and `WorkflowServiceSpec` establish: construction does no
    * external work, and `client` stays null until the run is started.
    */
  private def newExecution(
      stateStore: ExecutionStateStore,
      eid: Option[Int] = None,
      warehouse: Option[String] = None
  ): WorkflowExecutionService = {
    // Of the fixture workflow, and of its execution `eid` when given, which its context and its
    // metadata store then name, as a start sets them. Its console table is therefore one of
    // this suite's, in `warehouse`.
    val context = new WorkflowContext(workflowId = WorkflowIdentity(testWid.toLong))
    context.warehouse = warehouse
    eid.foreach { eid =>
      context.executionId = ExecutionIdentity(eid.toLong)
      stateStore.metadataStore.updateState(_.withExecutionId(ExecutionIdentity(eid.toLong)))
    }
    new WorkflowExecutionService(context, null, stateStore, (_: Throwable) => (), None)
  }

  private def metrics(
      state: WorkflowAggregatedState,
      inputs: Seq[(Int, Long)],
      outputs: Seq[(Int, Long)]
  ): OperatorMetrics =
    OperatorMetrics(
      operatorState = state,
      operatorStatistics = OperatorStatistics(
        inputMetrics = inputs.map {
          case (port, count) => PortTupleMetricsMapping(PortIdentity(port), TupleMetrics(count, 0))
        },
        outputMetrics = outputs.map {
          case (port, count) => PortTupleMetricsMapping(PortIdentity(port), TupleMetrics(count, 0))
        }
      )
    )

  private def console(
      messages: (ConsoleMessageType, String, String)*
  ): OperatorConsole =
    OperatorConsole(consoleMessages = messages.map {
      case (msgType, title, message) =>
        ConsoleMessage.defaultInstance
          .withMsgType(msgType)
          .withTitle(title)
          .withMessage(message)
    })

  private def link(from: String, to: String): LogicalLink =
    LogicalLink(OperatorIdentity(from), PortIdentity(), OperatorIdentity(to), PortIdentity())

  /** 30 characters, so cell budgets below it actually truncate. */
  private val thirtyChars = "0123456789ABCDEFGHIJKLMNOPQRST"

  "healthCheck" should "report ok under the key the caller polls" in {
    resource.healthCheck shouldBe Map("status" -> "ok")
  }

  "isCausedByTimeout" should "detect direct and nested timeout exceptions" in {
    val direct = new java.util.concurrent.TimeoutException("direct")
    val nested = new RuntimeException(
      "outer",
      new RuntimeException("blockingGet wrapper", new java.util.concurrent.TimeoutException("wait"))
    )

    resource invokePrivate isCausedByTimeout(direct) shouldBe true
    resource invokePrivate isCausedByTimeout(nested) shouldBe true
  }

  it should "reject unrelated and empty cause chains" in {
    resource invokePrivate isCausedByTimeout(new RuntimeException("other")) shouldBe false
    resource invokePrivate isCausedByTimeout(null.asInstanceOf[Throwable]) shouldBe false
  }

  it should "reject a cyclic cause chain without hanging" in {
    val first = new RuntimeException("first")
    val second = new RuntimeException("second")
    first.initCause(second)
    second.initCause(first)

    val classification =
      new FutureTask[Boolean](() => resource invokePrivate isCausedByTimeout(first))
    val classificationThread = new Thread(classification)
    classificationThread.setDaemon(true)
    classificationThread.start()

    classification.get(1, TimeUnit.SECONDS) shouldBe false
  }

  "stateToString" should "name every aggregated state and fall back to Unknown" in {
    // The whole mapping in one assertion: a swapped or dropped case shows up as a diff.
    val named = List(
      UNINITIALIZED,
      READY,
      RUNNING,
      PAUSING,
      PAUSED,
      RESUMING,
      COMPLETED,
      FAILED,
      KILLED,
      TERMINATED
    ).map(state => state -> (resource invokePrivate stateToString(state))).toMap

    named shouldBe Map(
      UNINITIALIZED -> "Uninitialized",
      READY -> "Ready",
      RUNNING -> "Running",
      PAUSING -> "Pausing",
      PAUSED -> "Paused",
      RESUMING -> "Resuming",
      COMPLETED -> "Completed",
      FAILED -> "Failed",
      KILLED -> "Killed",
      TERMINATED -> "Terminated"
    )

    // WorkflowAggregatedState also declares UNKNOWN, and protobuf can deliver a value this build
    // does not know; both must land on the catch-all rather than crash the response.
    resource invokePrivate stateToString(WorkflowAggregatedState.UNKNOWN) shouldBe "Unknown"
    resource invokePrivate stateToString(
      WorkflowAggregatedState.Unrecognized(99)
    ) shouldBe "Unknown"
  }

  "isTerminalState" should "treat exactly the four finished states as terminal" in {
    // Partitioning every declared state, so neither adding nor dropping a case survives: a state
    // wrongly called terminal makes awaitExecution skip waiting for the run to finish.
    val terminal = List(
      UNINITIALIZED,
      READY,
      RUNNING,
      PAUSING,
      PAUSED,
      RESUMING,
      COMPLETED,
      FAILED,
      WorkflowAggregatedState.UNKNOWN,
      KILLED,
      TERMINATED
    ).filter(state => resource invokePrivate isTerminalState(state))

    terminal should contain theSameElementsAs List(COMPLETED, FAILED, KILLED, TERMINATED)
  }

  "isTargetFinished" should "take a completed target for finished once each of its external input ports reports" in {
    def finished(target: OperatorMetrics, expectedExternalInputs: Int): Boolean =
      resource invokePrivate isTargetFinished(target, expectedExternalInputs)

    finished(metrics(COMPLETED, Seq(0 -> 5L), Seq(0 -> 5L)), 1) shouldBe true
    finished(metrics(COMPLETED, Seq(0 -> 5L, 1 -> 7L), Seq(0 -> 3L)), 2) shouldBe true
    finished(metrics(COMPLETED, Nil, Seq(0 -> 5L)), 0) shouldBe true
    // A join between its two regions: completed for a moment, its probe input yet to report.
    finished(metrics(COMPLETED, Seq(0 -> 5L), Nil), 2) shouldBe false
    finished(metrics(COMPLETED, Nil, Nil), 1) shouldBe false
    // An internal port is none of the ports the plan counts.
    val internal = metrics(COMPLETED, Seq(0 -> 5L), Nil).update(
      _.operatorStatistics.inputMetrics :+= PortTupleMetricsMapping(
        PortIdentity(0, internal = true),
        TupleMetrics(5, 0)
      )
    )
    finished(internal, 2) shouldBe false
    // Not completed, whatever reports.
    finished(metrics(RUNNING, Seq(0 -> 5L), Seq(0 -> 5L)), 1) shouldBe false
  }

  it should "take a target the execution reuses for finished as it is: it read no input, and never will" in {
    def finished(target: OperatorMetrics, expectedExternalInputs: Int): Boolean =
      resource invokePrivate isTargetFinished(target, expectedExternalInputs)
    val reused = metrics(COMPLETED, Nil, Seq(0 -> 5L)).withReusedFromCache(true)

    finished(reused, 1) shouldBe true
    finished(reused, 2) shouldBe true
    // The same numbers of an operator that was executed are those of one still to read its input.
    finished(reused.withReusedFromCache(false), 1) shouldBe false
    // Reused as a whole only once it is completed: until then it is at work.
    finished(reused.withOperatorState(RUNNING), 1) shouldBe false
  }

  "hasConsoleError" should "find an ERROR anywhere in any operator's console" in {
    resource invokePrivate hasConsoleError(ExecutionConsoleStore()) shouldBe false

    val printsOnly = ExecutionConsoleStore(operatorConsole =
      Map("op-1" -> console((ConsoleMessageType.PRINT, "hello", "")))
    )
    resource invokePrivate hasConsoleError(printsOnly) shouldBe false

    // The ERROR is the SECOND message of the operator, so reading only the first message survives
    // neither this case nor production: a Python operator prints before it raises.
    val errorAfterPrint = ExecutionConsoleStore(operatorConsole =
      Map(
        "op-1" -> console(
          (ConsoleMessageType.PRINT, "hello", ""),
          (ConsoleMessageType.ERROR, "boom", "")
        )
      )
    )
    resource invokePrivate hasConsoleError(errorAfterPrint) shouldBe true

    // ... and it belongs to the SECOND operator, so scanning only one entry of the map fails too.
    val errorInSecondOperator = ExecutionConsoleStore(operatorConsole =
      Map(
        "op-1" -> console((ConsoleMessageType.PRINT, "hello", "")),
        "op-2" -> console((ConsoleMessageType.ERROR, "boom", ""))
      )
    )
    resource invokePrivate hasConsoleError(errorInSecondOperator) shouldBe true

    // COMMAND and DEBUGGER must not be mistaken for failures.
    val nonErrorTypes = ExecutionConsoleStore(operatorConsole =
      Map(
        "op-1" -> console(
          (ConsoleMessageType.COMMAND, "cmd", ""),
          (ConsoleMessageType.DEBUGGER, "dbg", "")
        )
      )
    )
    resource invokePrivate hasConsoleError(nonErrorTypes) shouldBe false
  }

  "symmetricTruncateCellValue" should "keep both ends of an oversized cell" in {
    // 30 chars, budget 27: the notice costs 17, leaving 10 to split 5/5.
    resource invokePrivate symmetricTruncateCellValue(
      thirtyChars,
      27
    ) shouldBe "01234...[truncated]...PQRST"

    // An odd leftover budget is floored, not rounded: 28 - 17 = 11 -> 5 per side, same output.
    resource invokePrivate symmetricTruncateCellValue(
      thirtyChars,
      28
    ) shouldBe "01234...[truncated]...PQRST"
  }

  it should "leave a cell that fits alone, including at exactly the budget" in {
    resource invokePrivate symmetricTruncateCellValue("short", 27) shouldBe "short"
    // Length == budget must NOT be truncated; `<` instead of `<=` would mangle it.
    resource invokePrivate symmetricTruncateCellValue(thirtyChars, 30) shouldBe thirtyChars
  }

  it should "hard-cut when the budget cannot even hold the notice" in {
    // "...[truncated]..." is 17 chars, so a 17-char budget leaves nothing to keep on either side.
    resource invokePrivate symmetricTruncateCellValue(
      thirtyChars,
      17
    ) shouldBe "0123456789ABCDEFG"
    resource invokePrivate symmetricTruncateCellValue(thirtyChars, 5) shouldBe "01234"
  }

  "truncateSingleTuple" should "shorten only textual cells over the budget" in {
    val mapper = new ObjectMapper()
    val tuple = mapper.createObjectNode()
    tuple.put("fits", "0123456789")
    // Exactly at the budget: must survive untouched. Note that this pins the *behaviour*, not the
    // comparison operator — flipping this method's `>` to `>=` changes nothing, because
    // symmetricTruncateCellValue re-checks the same bound and returns the cell as-is. The two
    // spellings are equivalent, so no input can tell them apart.
    tuple.put("exact", "01234567890123456789")
    tuple.put("oversized", "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ")
    tuple.put("count", 42)
    tuple.put("flag", true)
    tuple.putNull("missing")

    val truncated = resource invokePrivate truncateSingleTuple(tuple, 20)

    // Asserted as serialized JSON so field order — which decides what the caller renders as
    // columns — is pinned along with the values.
    truncated.toString shouldBe
      """{"fits":"0123456789","exact":"01234567890123456789",""" +
        """"oversized":"0...[truncated]...Z","count":42,"flag":true,"missing":null}"""

    // A copy, not an edit in place: the caller still holds the untruncated tuple.
    tuple.get("oversized").asText() shouldBe "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ"
  }

  "estimateTupleSize" should "count the serialized cell plus its array separator" in {
    val mapper = new ObjectMapper()
    val tuple = mapper.createObjectNode()
    tuple.put("a", 1)
    // {"a":1} is 7 characters; the extra 1 is the comma this tuple will need in the JSON array,
    // and dropping it makes every truncation budget quietly too generous.
    resource invokePrivate estimateTupleSize(tuple, mapper) shouldBe 8
  }

  "isVisualizationTuple" should "recognize exactly the two visualization payload columns" in {
    def tupleWith(names: String*): Tuple = {
      val schema = new Schema(names.map(new Attribute(_, AttributeType.STRING)).toList)
      names
        .foldLeft(Tuple.builder(schema))((builder, name) =>
          builder.add(name, AttributeType.STRING, "x")
        )
        .build()
    }

    resource invokePrivate isVisualizationTuple(tupleWith("html-content")) shouldBe true
    resource invokePrivate isVisualizationTuple(tupleWith("json-content")) shouldBe true
    // Present alongside ordinary columns, and not first, so a head-only check fails.
    resource invokePrivate isVisualizationTuple(tupleWith("region", "json-content")) shouldBe true

    resource invokePrivate isVisualizationTuple(tupleWith("region", "sales")) shouldBe false
    // Near-misses: the match is on the whole column name, not a substring of it — a table with a
    // "content" or "html" column must still render as a table.
    resource invokePrivate isVisualizationTuple(tupleWith("content", "html")) shouldBe false
    resource invokePrivate isVisualizationTuple(tupleWith("my-html-content")) shouldBe false

    // The catch: a malformed tuple must degrade to "not a visualization" rather than fail the
    // whole result assembly. Nothing else reaches it, since getSchema cannot throw on its own.
    resource invokePrivate isVisualizationTuple(null.asInstanceOf[Tuple]) shouldBe false
  }

  "collectOperatorInfos" should "report per-operator stats, summed across ports" in {
    val stateStore = new ExecutionStateStore()
    stateStore.statsStore.updateState(
      _.withOperatorInfo(
        Map(
          "op-with-stats" -> metrics(
            COMPLETED,
            inputs = Seq(0 -> 3L, 1 -> 4L),
            outputs = Seq(0 -> 5L, 1 -> 6L)
          ),
          "op-no-ports" -> metrics(RUNNING, inputs = Seq.empty, outputs = Seq.empty)
        )
      )
    )
    val execution = newExecution(stateStore, Some(quietEid))

    val infos = resource invokePrivate collectOperatorInfos(
      execution,
      List("op-with-stats", "op-no-ports", "op-never-ran"),
      100000,
      20000,
      None
    )

    infos.keySet shouldBe Set("op-with-stats", "op-no-ports", "op-never-ran")

    val withStats = infos("op-with-stats")
    withStats.state shouldBe "Completed"
    // Distinct totals on purpose: 3+4 and 5+6 cannot be produced by summing the wrong side, by
    // taking a single port, or by counting ports instead of tuples.
    withStats.inputTuples shouldBe 7L
    withStats.outputTuples shouldBe 11L
    withStats.inputPortShapes shouldBe Some(List(PortShape(0, 3L), PortShape(1, 4L)))

    // An operator the engine knows but that reported no ports: an empty shape list is reported as
    // absent, so the caller does not render a zero-column table header.
    val noPorts = infos("op-no-ports")
    noPorts.state shouldBe "Running"
    noPorts.inputTuples shouldBe 0L
    noPorts.outputTuples shouldBe 0L
    noPorts.inputPortShapes shouldBe None

    // A requested operator with no stats at all — an upstream target that never started.
    val neverRan = infos("op-never-ran")
    neverRan.state shouldBe "Unknown"
    neverRan.inputTuples shouldBe 0L
    neverRan.outputTuples shouldBe 0L
    neverRan.inputPortShapes shouldBe None

    // The run reported no result URI, so every entry reports an absent table rather than an
    // empty one — the caller distinguishes the two.
    infos.values.foreach { info =>
      info.resultMode shouldBe "table"
      info.result shouldBe None
      info.totalRowCount shouldBe None
      info.consoleLogs shouldBe None
      info.error shouldBe None
      info.warnings shouldBe None
    }
  }

  it should "report every operator the engine knows when no target is named" in {
    val stateStore = new ExecutionStateStore()
    stateStore.statsStore.updateState(
      _.withOperatorInfo(
        Map(
          "op-1" -> metrics(COMPLETED, Seq(0 -> 1L), Seq(0 -> 2L)),
          "op-2" -> metrics(FAILED, Seq(0 -> 3L), Seq(0 -> 4L))
        )
      )
    )

    val infos = resource invokePrivate collectOperatorInfos(
      newExecution(stateStore, Some(quietEid)),
      List.empty,
      100000,
      20000,
      None
    )

    // Two operators, not one: "all of them" has to mean the whole stats map.
    infos.keySet shouldBe Set("op-1", "op-2")
    infos("op-1").state shouldBe "Completed"
    infos("op-2").state shouldBe "Failed"
  }

  it should "surface console errors, warnings and operators that are not targets" in {
    val stateStore = new ExecutionStateStore()
    stateStore.statsStore.updateState(
      _.withOperatorInfo(Map("target" -> metrics(FAILED, Seq(0 -> 1L), Seq.empty)))
    )
    val consoleState = ExecutionConsoleStore(operatorConsole =
      Map(
        "target" -> console(
          (ConsoleMessageType.PRINT, "WARNING: input looked empty", ""),
          // A print that merely mentions the word: `contains` instead of `startsWith` would
          // wrongly promote it to a warning.
          (ConsoleMessageType.PRINT, "note: WARNING: appears mid-line", ""),
          (ConsoleMessageType.ERROR, "short title", "a much longer python traceback body")
        ),
        // Not a target: an upstream operator whose failure is the reason the target failed. Its
        // console must still reach the caller.
        "upstream" -> console((ConsoleMessageType.ERROR, "scala style error", "")),
        "chatty" -> console((ConsoleMessageType.PRINT, "just progress", "")),
        // Present in the map but with no messages at all. ExecutionConsoleService creates exactly
        // this shape -- `getOrElse(opId, OperatorConsole())` -- before it has anything to add, so
        // without it nothing distinguishes "no console" (None) from "an empty console" (Some(Nil)).
        "silent" -> OperatorConsole()
      )
    )

    // The run's record stored nothing: every console in the answer is the one in memory.
    val infos = resource invokePrivate collectOperatorInfos(
      newExecution(stateStore, Some(quietEid)),
      List("target"),
      100000,
      20000,
      Some(consoleState)
    )

    infos.keySet shouldBe Set("target", "upstream", "chatty", "silent")

    val target = infos("target")
    target.consoleLogs shouldBe Some(
      List(
        ConsoleMessageInfo("PRINT", "WARNING: input looked empty", ""),
        ConsoleMessageInfo("PRINT", "note: WARNING: appears mid-line", ""),
        ConsoleMessageInfo("ERROR", "short title", "a much longer python traceback body")
      )
    )
    // Python puts the full error in `message`; the longer of the two fields wins.
    target.error shouldBe Some("a much longer python traceback body")
    target.warnings shouldBe Some(List("WARNING: input looked empty"))

    // Scala puts the error in `title` and a stack trace in `message`; here `message` is empty, so
    // the title has to be used instead of an empty string.
    infos("upstream").error shouldBe Some("scala style error")
    infos("upstream").state shouldBe "Unknown"

    // Prints only: logs travel, but no error and — critically — no empty warnings list.
    infos("chatty").consoleLogs shouldBe Some(
      List(ConsoleMessageInfo("PRINT", "just progress", ""))
    )
    infos("chatty").error shouldBe None
    infos("chatty").warnings shouldBe None

    // An operator whose console exists but is empty must report None, not Some(Nil): the frontend
    // renders a console pane for Some and nothing for None, so Some(Nil) is an empty pane.
    infos("silent").consoleLogs shouldBe None
    infos("silent").error shouldBe None
    infos("silent").warnings shouldBe None
  }

  it should "answer an operator's console from the lake, whole and in order, another operator's left out" in {
    val traceback = "Traceback (most recent call last):\n" + "  File \"udf.py\"\n" * 40
    storeConsole(
      consoleEid,
      consoleRow(1, "op-a", ConsoleMessageType.PRINT, "WARNING: 3 rows had no date"),
      consoleRow(2, "op-b", ConsoleMessageType.PRINT, "another operator's line"),
      consoleRow(3, "op-a", ConsoleMessageType.PRINT, "x" * 500),
      consoleRow(4, "op-b", ConsoleMessageType.ERROR, "another operator's error", "its trace"),
      consoleRow(5, "op-a", ConsoleMessageType.ERROR, "ValueError", traceback)
    )
    // Another execution's console, of an operator of the same name.
    storeConsole(otherEid, consoleRow(1, "op-a", ConsoleMessageType.PRINT, "an earlier run's"))
    val stateStore = new ExecutionStateStore()
    stateStore.statsStore.updateState(
      _.withOperatorInfo(Map("op-a" -> metrics(FAILED, Seq(0 -> 1L), Seq.empty)))
    )
    // What the sessions were shown of op-a, cut to the display length: the lake's is whole.
    val shown = ExecutionConsoleStore(operatorConsole =
      Map("op-a" -> console((ConsoleMessageType.PRINT, "x" * 97 + "...", "")))
    )

    val infos = resource invokePrivate collectOperatorInfos(
      newExecution(stateStore, Some(consoleEid)),
      List("op-a"),
      100000,
      20000,
      Some(shown)
    )

    infos.keySet shouldBe Set("op-a")
    infos("op-a").consoleLogs shouldBe Some(
      List(
        ConsoleMessageInfo("PRINT", "WARNING: 3 rows had no date", ""),
        ConsoleMessageInfo("PRINT", "x" * 500, ""),
        ConsoleMessageInfo("ERROR", "ValueError", traceback)
      )
    )
    infos("op-a").error shouldBe Some(traceback)
    infos("op-a").warnings shouldBe Some(List("WARNING: 3 rows had no date"))
  }

  it should "wait for the run's record to be written out before it reads the console from the lake" in {
    val eid = insertExecution("console-after-the-wait")
    val uri = storeConsole(eid)
    // A record that stores the run's console while it is waited for, as one does whose run has
    // just ended.
    val waits = new ConcurrentLinkedQueue[FiniteDuration]()
    val recorder = new RecordingExecutionRecorder {
      override def awaitIdle(timeout: FiniteDuration): Boolean = {
        waits.add(timeout)
        ConsoleMessageStore.append(
          uri,
          Seq(consoleRow(1, "op-late", ConsoleMessageType.PRINT, "the last line"))
        )
        true
      }
    }
    val stateStore = new ExecutionStateStore(recorder)

    val infos = resource invokePrivate collectOperatorInfos(
      newExecution(stateStore, Some(eid)),
      List("op-late"),
      100000,
      20000,
      None
    )

    infos("op-late").consoleLogs shouldBe
      Some(List(ConsoleMessageInfo("PRINT", "the last line", "")))
    // Once for the answer, not once for each operator, and no longer than five seconds.
    waits.asScala.toSeq shouldBe Seq(5.seconds)
  }

  it should "let a disabled-warehouse refusal reach the caller" in {
    // #6930: every other storage failure degrades into an absent result, but a kill-switch
    // refusal must not — "no data" is indistinguishable from data loss. The run's console is in
    // the warehouse its context names, which is refused while per-user warehouses are off.
    assume(!StorageConfig.warehouseEnabled, "per-user warehouses are enabled in this deployment")
    val stateStore = new ExecutionStateStore()
    stateStore.statsStore.updateState(
      _.withOperatorInfo(Map("guarded" -> metrics(COMPLETED, Seq.empty, Seq.empty)))
    )

    val refused = the[WarehouseUnavailableException] thrownBy {
      resource invokePrivate collectOperatorInfos(
        newExecution(stateStore, Some(otherEid), warehouse = Some("byo")),
        List("guarded"),
        100000,
        20000,
        None
      )
    }
    refused.getMessage should include("'byo'")
  }

  "collectOperatorResult" should "return every row of a result that fits the char budget" in {
    storeResult("serc-all-fit", (0 until 3).map(row))

    val result = collect("serc-all-fit", 100000, 20000)

    result._1 shouldBe "table"
    // Asserted as serialized JSON rather than by row count: the outermost catch turns any storage
    // failure into a well-formed ("table", None, ...), so a fixture that never opened a document
    // would satisfy anything weaker. It also pins __row_index__, the column order the caller
    // renders, and — at 28 characters — the `rowChars` the budgets below are multiples of.
    rowsOf(result).map(_.toString) shouldBe List(
      """{"v":"r0","__row_index__":0}""",
      """{"v":"r1","__row_index__":1}""",
      """{"v":"r2","__row_index__":2}"""
    )
    result._3 shouldBe Some(3)
    result._4 shouldBe Some(3)
    result._5 shouldBe Some(false)
  }

  it should "report an empty result as zero rows rather than as an absent one" in {
    storeResult("serc-empty", Seq.empty)

    val result = collect("serc-empty", 100000, 20000)

    result._1 shouldBe "table"
    // Some(empty) and not None: the caller renders "0 rows" for an empty payload and "no result"
    // for an absent one, and this early return is the only thing keeping the two apart — without
    // it the walk asks the exhausted iterator for a first tuple and degrades into None.
    rowsOf(result) shouldBe empty
    result._3 shouldBe Some(0)
    result._4 shouldBe Some(0)
    result._5 shouldBe Some(false)
  }

  it should "hand a lone html-content row back as a visualization payload" in {
    // 120 characters, so this also pins the `isVisualization = true` argument: ordinary STRING
    // cells are capped at 100 and suffixed "..." on the way to JSON, and a visualization payload
    // must arrive whole. The cell budget is 20 for the same reason — per-cell truncation must not
    // be applied to it either.
    val html = "<p>" + ("h" * 113) + "</p>"
    html should have length 120
    val vizSchema = new Schema(List(new Attribute("html-content", AttributeType.STRING)))
    storeResult(
      "serc-viz",
      Seq(Tuple.builder(vizSchema).add("html-content", AttributeType.STRING, html).build()),
      vizSchema
    )

    val result = collect("serc-viz", 100000, 20)

    result._1 shouldBe "visualization"
    val rows = rowsOf(result)
    rows should have size 1
    rows.head.get("html-content").asText() shouldBe html
    // The flag the frontend switches on to render an iframe instead of a table.
    rows.head.get("__is_visualization__").asBoolean() shouldBe true
    result._3 shouldBe Some(1)
    result._4 shouldBe Some(1)
    result._5 shouldBe Some(false)
  }

  it should "keep a single truncated row when the first row alone fills the budget" in {
    storeResult("serc-first-fills", (0 until 3).map(row))

    // Exactly at the budget, where the guard has to fire: with `>` instead of `>=` the walk falls
    // through into the sliding window and reports two rows.
    val result = collect("serc-first-fills", rowChars, 20000)

    result._1 shouldBe "table"
    rowsOf(result).map(_.toString) shouldBe List("""{"v":"r0","__row_index__":0}""")
    // Three rows exist but one is shown: the caller needs both numbers to say "1 of 3".
    result._3 shouldBe Some(3)
    result._4 shouldBe Some(1)
    result._5 shouldBe Some(true)
  }

  it should "drop the middle of an oversized result and keep the newest rows" in {
    storeResult("serc-mid-walk-window", (0 until 10).map(row))

    // The front half holds three rows and then rejects the fourth; that rejection is what opens
    // the sliding window mid-walk. The +1 keeps the budget off an exact multiple of rowChars,
    // where the front loop would end on its own condition and take the other window block instead.
    val halfLimit = 3 * rowChars + 1
    val result = collect("serc-mid-walk-window", 2 * halfLimit, 20000)

    result._1 shouldBe "table"
    // Non-contiguous on purpose. Rows 3-8 are gone, so the window really slid rather than just
    // stopping; and the survivor is 9 rather than 3, so it evicted the OLDEST of the tail.
    rowsOf(result).map(rowIndexOf) shouldBe List(0, 1, 2, 9)
    result._3 shouldBe Some(10)
    result._4 shouldBe Some(4)
    result._5 shouldBe Some(true)
  }

  it should "walk the tail through the back window once the front half is exactly full" in {
    storeResult("serc-front-exact", (0 until 4).map(row))

    // The front loop only ends on its own condition when frontSize lands exactly on halfLimit,
    // which needs a budget that is an exact multiple of rowChars; any round char limit rejects a
    // row first and covers the mid-walk window above instead. Three rows fill the front half, and
    // the fourth fits the back half's budget (halfLimit less the 50 reserved for the notice).
    //
    // This does NOT pin the loop's bound itself: relaxing `frontSize < halfLimit` to `<=` is an
    // equivalent mutant. Once the front is exactly full no tuple can fit it (sizes are positive),
    // so the relaxed loop enters, immediately takes its else branch, and runs the same window over
    // the same remaining iterator. No input can tell the two spellings apart.
    val result = collect("serc-front-exact", 6 * rowChars, 20000)

    result._1 shouldBe "table"
    rowsOf(result).map(rowIndexOf) shouldBe List(0, 1, 2, 3)
    result._3 shouldBe Some(4)
    result._4 shouldBe Some(4)
    // Nothing was dropped, so this block must not raise the flag merely because it ran.
    result._5 shouldBe Some(false)
  }

  it should "slide the back window on the tail as well, not only mid-walk" in {
    storeResult("serc-tail-window", (0 until 5).map(row))

    // Two rows fill the front half exactly, so the tail is walked by the same block as above — but
    // its budget (halfLimit less the 50-char notice) is now under one row, so every append there
    // has to evict. Without the eviction all five rows come back.
    val result = collect("serc-tail-window", 4 * rowChars, 20000)

    result._1 shouldBe "table"
    rowsOf(result).map(rowIndexOf) shouldBe List(0, 1, 4)
    result._3 shouldBe Some(5)
    result._4 shouldBe Some(3)
    result._5 shouldBe Some(true)
  }

  it should "shorten an oversized cell in every row, not only in the first" in {
    // 60 characters: under convertTuplesToJson's own 100-char cap, so the only thing that can
    // shorten it is the cell budget this method passes down.
    val wide = "0123456789" * 6
    val wideSchema = new Schema(List(new Attribute("wide", AttributeType.STRING)))
    storeResult(
      "serc-wide-cells",
      Seq.fill(2)(Tuple.builder(wideSchema).add("wide", AttributeType.STRING, wide).build()),
      wideSchema
    )

    val result = collect("serc-wide-cells", 100000, 30)

    // 30 less the 17-char notice, floored to 6 per side. Asserted for BOTH rows: the first row and
    // the loop body pass the cell budget down at separate call sites, so one of them handed the
    // whole-result budget by mistake would otherwise stay green.
    rowsOf(result).map(_.get("wide").asText()) shouldBe
      List.fill(2)("012345...[truncated]...456789")
    result._3 shouldBe Some(2)
    result._4 shouldBe Some(2)
    result._5 shouldBe Some(false)
  }

  it should "let a disabled-warehouse refusal reach the caller" in {
    // #6930, on the result path this time: every other storage failure degrades into an absent
    // result, but a kill-switch refusal must not — "no data" is indistinguishable from data loss.
    // The URI carries an unresolvable warehouse name, which WarehouseReadGuard refuses in either
    // flag state, so this does not depend on how the deployment has the switch set. Built by hand
    // because VFSURIFactory rejects a name it could not parse back.
    val opId = "serc-guarded"
    reportResultUri(
      opId,
      new URI(
        s"vfs:///wh/a%2Fb/wid/$testWid/eid/$resultEid" +
          s"/globalportid/${globalPortIdOf(opId).serializeAsString}/result"
      )
    )

    a[WarehouseUnavailableException] should be thrownBy collect(opId, 100000, 20000)
  }

  it should "degrade to an absent result when the reported URI has no document behind it" in {
    // A report asked for of a result whose table is gone must still come back — as an absent
    // result, not as an exception.
    val opId = "serc-no-document"
    reportResultUri(opId, resultUriOf(opId))

    val result = collect(opId, 100000, 20000)

    result._1 shouldBe "table"
    result._2 shouldBe None
    result._3 shouldBe None
    result._4 shouldBe None
    result._5 shouldBe None
  }

  // -- waiting for the run of an execution the Dashboard started on this unit -----------

  private object NoHints extends CostHintsLoader(1) {
    override def load(wid: Long, uid: Int): Option[CostHints] = None
  }

  /** The units' side of the Dashboard's create: each plan handed over, for the suite's services. */
  private val handedOver = new RecordingComputingUnits()

  /** The Dashboard's access to the lake: each execution's namespace, and a token for it. */
  private val catalogAccess = new RecordingCatalogAccess()

  /** The Dashboard's create, with the fixture bindings and no cost hints. */
  private object FixtureCreator
      extends ExecutionCreator(
        compiling = new FixtureCompilingService(),
        units = handedOver,
        linker = FixtureInputs.linker,
        replayLogRoot = None,
        warehousesEnabled = false,
        costHints = NoHints,
        background = _.run(),
        // No large binary is deleted for what a create finds replaced.
        expiry = new ExecutionExpiry(
          warehousesEnabled = false,
          deleteBinaries = _ => (),
          access = catalogAccess
        ),
        access = catalogAccess
      )

  /** The headers of a wait for user `uid`: all the route reads of its caller. */
  private def syncUser(uid: Int = testUid): HttpHeaders = CallerHeaders.of(uid)

  /** User `uid`, as the Dashboard service creates an execution for them and a unit starts it. */
  private def userOf(uid: Int = testUid): User = {
    val user = new User
    user.setUid(Integer.valueOf(uid))
    user.setEmail(s"sync-exec-$uid@example.com")
    user
  }

  /**
    * An execution of lines of text into a Limit, which the user created for `testCuid`, with the
    * plan the Dashboard handed over for it.
    */
  private def createdExecution(): CreatedExecution = {
    val lines = new TextInputSourceOpDesc
    lines.setOperatorId("lines")
    lines.textInput = "a\nb"
    val limit = new LimitOpDesc
    limit.setOperatorId("limit")
    limit.limit = 1
    handedOver.created(
      FixtureCreator.create(
        CreateExecutionRequest(
          wid = testWid.toLong,
          engineVersion = "1.4.0-spec",
          logicalPlan = TestUtils.sentPlan(
            LogicalPlanPojo(
              List(lines, limit),
              List(link("lines", "limit")),
              List.empty,
              List.empty
            )
          ),
          workflowSettings = None,
          computingUnitId = testCuid,
          warehouseId = None,
          replayFromExecution = None,
          targetOperatorId = Some("limit")
        ),
        userOf(),
        new URI("http://texera.example/api/executions"),
        FixtureCompilingService.authorizationOf(testUid)
      )
    )
  }

  /**
    * A service of the workflow whose runs have no engine. As soon as one is started it is what
    * `atStart` makes of its states, by default completed; or it fails with `failure` when given,
    * as a run that cannot be set up does. `WorkflowExecutionServiceSpec` owns what a run does
    * with its plan. `records` is what each run's record is told, by execution.
    */
  private class EnginelessService(
      failure: Option[RuntimeException] = None,
      atStart: ExecutionStateStore => Unit = _.transitionTo(COMPLETED),
      val records: TrieMap[Long, RecordingExecutionRecorder] = TrieMap.empty
  ) extends WorkflowService(
        WorkflowIdentity(testWid.toLong),
        testCuid,
        3600,
        newRun = (context, _, executionStateStore, errorHandler) =>
          new WorkflowExecutionService(context, null, executionStateStore, errorHandler, None) {
            @volatile private var starter: Option[Int] = None

            override def startedBy: Option[Int] = starter

            override def startPlan(
                executionPlan: ExecutionPlan,
                startedBy: Int
            ): Option[Throwable] = {
              starter = Some(startedBy)
              failure match {
                case Some(failure) => errorHandler(failure)
                case None          => atStart(this.executionStateStore)
              }
              failure
            }
          },
        startRecord = context =>
          records.getOrElseUpdate(context.executionId.id, new RecordingExecutionRecorder)
      ) {

    /** How many callers watch the workflow now, as its clean-up counts them, and the most at once. */
    @volatile var watchers = 0
    @volatile var mostWatchers = 0

    override val lifeCycleManager: WorkflowLifecycleManager =
      new WorkflowLifecycleManager("SyncExecutionResourceSpec", 3600, () => ()) {
        override def registerCleanUpOnStateChange(stateStore: ExecutionStateStore) =
          io.reactivex.rxjava3.disposables.Disposable.empty()
        override def increaseUserCount(): Unit = {
          watchers += 1
          mostWatchers = math.max(mostWatchers, watchers)
        }
        override def decreaseUserCount(state: Option[WorkflowAggregatedState]): Unit =
          watchers -= 1
      }
  }

  /** The resource, on a unit whose one workflow service is `service`: it holds the run that holds. */
  private class ResourceOn(service: WorkflowService)
      extends SyncExecutionResource(eid =>
        Option(service.executionService.getValue)
          .filter(_.workflowContext.executionId.id == eid)
          .map(service -> _)
      )

  /** Starts `execution` on `service` for user `uid`, as a unit starts the plan it is handed. */
  private def startOn(
      service: WorkflowService,
      execution: CreatedExecution,
      uid: Int = testUid
  ): WorkflowExecutionService =
    WorkflowService
      .checkStart(execution.plan, userOf(uid), testCuid)
      .flatMap(service.startChecked)
      .fold(why => fail(s"the start was refused: $why"), identity)

  private def waitRequest(
      targets: List[String] = List("limit"),
      timeoutSeconds: Int = 5
  ): SyncWaitRequest =
    SyncWaitRequest(targets, timeoutSeconds, 100000, 20000)

  /** Why a wait was refused, once the answer is found to be a refusal and nothing more. */
  private def refusalOf(result: SyncExecutionResult): String = {
    result.success shouldBe false
    result.state shouldBe "Error"
    result.operators shouldBe empty
    result.errors.getOrElse(fail("no reason was given")) match {
      case List(why) => why
      case other     => fail(s"expected one reason, got $other")
    }
  }

  "awaitExecution" should
    "answer what the run of an execution its caller started produced, also when the run ended before the wait" in {
    val execution = createdExecution()
    val service = new EnginelessService
    val resource = new ResourceOn(service)
    // Completed as soon as it started: the unit still holds the run.
    startOn(service, execution)

    val result = resource.awaitExecution(execution.eid, waitRequest(), syncUser())

    // Answered as the run ended, for the target asked about.
    result.success shouldBe true
    result.state shouldBe "Completed"
    result.errors shouldBe None
    result.operators.keySet shouldBe Set("limit")
    service.records(execution.eid).states shouldBe Seq(("COMPLETED", None))
    // Asked again, it answers the same: a wait changes nothing of a run that has ended.
    resource.awaitExecution(execution.eid, waitRequest(), syncUser()).state shouldBe "Completed"
    service.records(execution.eid).states shouldBe Seq(("COMPLETED", None))
  }

  it should "stop a run that outlasts the time its caller gives it, recording it killed by its caller" in {
    val execution = createdExecution()
    val service = new EnginelessService(atStart = _.transitionTo(RUNNING))
    startOn(service, execution)

    val before = System.currentTimeMillis()
    val result = new ResourceOn(service).awaitExecution(
      execution.eid,
      waitRequest(timeoutSeconds = 1),
      syncUser()
    )
    val after = System.currentTimeMillis()

    result.success shouldBe false
    result.state shouldBe "Killed"
    result.errors shouldBe Some(List("Timeout after 1 seconds"))
    val run = service.executionService.getValue.executionStateStore
    run.metadataStore.getState.state shouldBe KILLED
    run.statsStore.getState.endTimeStamp should (be >= before + 1000 and be <= after)
    service.records(execution.eid).states shouldBe
      Seq(("RUNNING", None), ("KILLED", Some("stopped by its caller")))
  }

  it should "stop a run in which an operator logs an error, recording it killed by its caller" in {
    val execution = createdExecution()
    val service = new EnginelessService(atStart = store => {
      store.transitionTo(RUNNING)
      store.consoleStore.updateState(_ =>
        ExecutionConsoleStore(Map("limit" -> console((ConsoleMessageType.ERROR, "boom", ""))))
      )
    })
    startOn(service, execution)

    val result = new ResourceOn(service).awaitExecution(execution.eid, waitRequest(), syncUser())

    result.success shouldBe false
    result.state shouldBe "Failed"
    result.operators("limit").error shouldBe Some("boom")
    service.executionService.getValue.executionStateStore.metadataStore.getState.state shouldBe
      KILLED
    service.records(execution.eid).states shouldBe
      Seq(("RUNNING", None), ("KILLED", Some("stopped by its caller")))
  }

  it should "end a run completed once its targets have completed, in one change of state" in {
    val execution = createdExecution()
    val service = new EnginelessService(atStart = store => {
      store.transitionTo(RUNNING)
      store.statsStore.updateState(
        _.withOperatorInfo(Map("limit" -> metrics(COMPLETED, Seq(0 -> 2L), Seq(0 -> 2L))))
      )
    })
    // Every state a session on the workflow is told of the run.
    val told = scala.collection.mutable.ArrayBuffer.empty[String]
    val session = service.connectToExecution {
      case WorkflowStateEvent(state, _) => told.synchronized(told += state)
      case _                            =>
    }

    val result =
      try {
        startOn(service, execution)
        new ResourceOn(service).awaitExecution(execution.eid, waitRequest(), syncUser())
      } finally session.dispose()

    result.success shouldBe true
    result.state shouldBe "Completed"
    result.errors shouldBe None
    val run = service.executionService.getValue.executionStateStore
    run.metadataStore.getState.state shouldBe COMPLETED
    run.statsStore.getState.endTimeStamp should be > 0L
    // The run is stopped short of its end, and is not killed on the way: its record holds one
    // ending, and no session saw it Killed.
    service.records(execution.eid).states shouldBe
      Seq(("RUNNING", None), ("COMPLETED", Some("stopped once its target operators finished")))
    told.synchronized(told.toList) shouldBe List("Running", "Completed")
  }

  it should "answer for a target the execution reuses, which completed with no worker and no input" in {
    val execution = createdExecution()
    val service = new EnginelessService(atStart = store => {
      store.transitionTo(RUNNING)
      store.statsStore.updateState(
        _.withOperatorInfo(
          Map("limit" -> metrics(COMPLETED, Nil, Seq(0 -> 2L)).withReusedFromCache(true))
        )
      )
    })
    startOn(service, execution)

    val result = new ResourceOn(service).awaitExecution(execution.eid, waitRequest(), syncUser())

    result.success shouldBe true
    result.state shouldBe "Completed"
    result.operators.keySet shouldBe Set("limit")
  }

  it should "answer a run that failed as it started as failed, with its error and the target asked about" in {
    val execution = createdExecution()
    val service =
      new EnginelessService(failure = Some(new IllegalStateException("the engine is gone")))
    // The start is taken, and the run it built failed: the unit holds it as it ended.
    startOn(service, execution)

    val result = new ResourceOn(service).awaitExecution(execution.eid, waitRequest(), syncUser())

    result.success shouldBe false
    result.state shouldBe "Failed"
    // The fatal error is rendered as "<type>: <message>"; dropping the type loses the only
    // machine-readable part of it.
    result.errors shouldBe
      Some(List("EXECUTION_FAILURE: java.lang.IllegalStateException: the engine is gone"))
    // The requested target is still reported, with no stats, so the caller learns which operator
    // it asked about rather than getting an empty map.
    result.operators.keySet shouldBe Set("limit")
    result.operators("limit").state shouldBe "Unknown"
    result.operators("limit").error shouldBe None
    service.records(execution.eid).states shouldBe Seq(("FAILED", None))
  }

  it should "watch the run for as long as it waits for it, as an open session does" in {
    val execution = createdExecution()
    val service = new EnginelessService
    val resource = new ResourceOn(service)
    startOn(service, execution)
    // A start counts no watcher: the Dashboard service hands the plan over and leaves.
    service.mostWatchers shouldBe 0

    resource.awaitExecution(execution.eid, waitRequest(), syncUser()).success shouldBe true

    // Counted while it waited (the clean-up of a run nobody watches spares only a RUNNING one),
    // and no longer once it is answered.
    service.mostWatchers shouldBe 1
    service.watchers shouldBe 0
    // A wait that is refused watches nothing.
    refusalOf(
      resource.awaitExecution(execution.eid, waitRequest(), syncUser(testUid + 1))
    ) shouldBe s"Only the user who started execution ${execution.eid} may wait for it."
    service.mostWatchers shouldBe 1
    service.watchers shouldBe 0
  }

  it should "refuse a wait with no body, for an execution this unit holds no run of, and for one another user started" in {
    val (first, second) = (createdExecution(), createdExecution())
    val service = new EnginelessService(atStart = _.transitionTo(RUNNING))
    val resource = new ResourceOn(service)

    refusalOf(resource.awaitExecution(first.eid, null, syncUser())) shouldBe
      "The request has no body."
    // Before the unit is handed its plan.
    refusalOf(resource.awaitExecution(first.eid, waitRequest(), syncUser())) shouldBe
      s"Execution ${first.eid} is not running here."

    val run = startOn(service, first)
    // Another user's wait is answered nothing of the run, and does not stop it when its time is
    // up: the run stays as it is.
    refusalOf(
      resource.awaitExecution(first.eid, waitRequest(timeoutSeconds = 1), syncUser(testUid + 1))
    ) shouldBe s"Only the user who started execution ${first.eid} may wait for it."
    run.executionStateStore.metadataStore.getState.state shouldBe RUNNING
    service.records(first.eid).states shouldBe Seq(("RUNNING", None))

    // Once the run of another execution has taken its place, it is not running here any more.
    startOn(service, second)
    refusalOf(resource.awaitExecution(first.eid, waitRequest(), syncUser())) shouldBe
      s"Execution ${first.eid} is not running here."
  }

  it should "answer 401 to a wait that names no user, whatever else it carries, and leave the run as it is" in {
    val execution = createdExecution()
    val service = new EnginelessService(atStart = _.transitionTo(RUNNING))
    val resource = new ResourceOn(service)
    val run = startOn(service, execution)

    Seq(
      CallerHeaders.none,
      // A token is nothing a unit reads: the wait still names nobody.
      CallerHeaders.holding(Map("Authorization" -> "Bearer a-users-own-token")),
      CallerHeaders.holding(Map(HeaderField.UserId -> "texera"))
    ).foreach { headers =>
      withClue(s"$headers: ") {
        val refused = the[WebApplicationException] thrownBy
          resource.awaitExecution(execution.eid, waitRequest(timeoutSeconds = 1), headers)
        refused.getResponse.getStatus shouldBe 401
        refused.getResponse.getEntity shouldBe HandoverRefusal(UnitCaller.NoUser)
      }
    }

    // Nobody waited, so nobody watched, and the wait's time ran out on nothing.
    service.mostWatchers shouldBe 0
    run.executionStateStore.metadataStore.getState.state shouldBe RUNNING
  }

  it should "wait, as the unit serves it, for the runs the unit's own workflow services hold" in {
    // The resource Jersey builds looks a run up among the services registered on this unit
    // (`WorkflowService.holding`), which hold no run of an execution nobody started here.
    refusalOf(this.resource.awaitExecution(931799L, waitRequest(), syncUser())) shouldBe
      "Execution 931799 is not running here."
  }

  /** The span of the one wait a case made, as the suite's exporter received it. */
  private def waitSpan(): SpanData =
    exportedSpans.asScala
      .find(_.getName == "SyncExecutionResource.awaitExecution")
      .getOrElse(fail("expected the awaitExecution span to be exported"))

  it should "mark its span ERROR, with the labels of the run, when the run it waits for failed" in {
    val execution = createdExecution()
    val service =
      new EnginelessService(failure = Some(new IllegalStateException("the engine is gone")))
    startOn(service, execution)
    exportedSpans.clear()

    val result = new ResourceOn(service).awaitExecution(execution.eid, waitRequest(), syncUser())

    result.success shouldBe false
    val span = waitSpan()
    span.getStatus.getStatusCode shouldBe StatusCode.ERROR
    span.getAttributes.get(SpanAttrs.ExecutionId) shouldBe execution.eid
    span.getAttributes.get(SpanAttrs.WorkflowId) shouldBe testWid.toLong
    span.getAttributes.get(SpanAttrs.ComputingUnitId) shouldBe testCuid.toLong
  }

  it should "record the exception and mark its span ERROR when finding the run throws" in {
    val resource = new SyncExecutionResource(_ => throw new IllegalStateException("no runs"))
    exportedSpans.clear()

    val result = resource.awaitExecution(931801L, waitRequest(), syncUser())

    result.success shouldBe false
    result.errors shouldBe Some(List("no runs"))
    val span = waitSpan()
    span.getStatus.getStatusCode shouldBe StatusCode.ERROR
    span.getAttributes.get(SpanAttrs.ExecutionId) shouldBe 931801L
    span.getEvents.asScala.exists(_.getName == "exception") shouldBe true
  }

  "expectedExternalInputsOf" should
    "count each external input port of a target once, over the layers of the plan run" in {
    val expectedExternalInputsOf =
      PrivateMethod[Map[String, Int]](Symbol("expectedExternalInputsOf"))
    val join = TestOperators.joinOpDesc("a", "b")
    join.setOperatorId("join")
    val joinPlan = join.getPhysicalPlan(WorkflowIdentity(testWid.toLong), ExecutionIdentity(1L))
    // The build layer takes the left input; the probe layer the right one, and the build
    // layer's output on an internal port: two external input ports, not three.
    joinPlan.getPhysicalOpsOfLogicalOp(OperatorIdentity("join")) should have size 2

    resource invokePrivate expectedExternalInputsOf(joinPlan, List("join", "absent")) shouldBe
      Map("join" -> 2, "absent" -> 0)

    // Two layers of one operator that both take its external input port 0 count it once.
    def layer(name: String): PhysicalOp =
      PhysicalOp(
        id = PhysicalOpIdentity(OperatorIdentity("twice"), name),
        workflowId = WorkflowIdentity(testWid.toLong),
        executionId = ExecutionIdentity(1L),
        opExecInitInfo = OpExecWithClassName("unused")
      ).withInputPorts(List(InputPort(PortIdentity(0))))
    val twice = PhysicalPlan(Set(layer("first"), layer("second")), Set.empty)
    resource invokePrivate expectedExternalInputsOf(twice, List("twice")) shouldBe
      Map("twice" -> 1)
  }
}
