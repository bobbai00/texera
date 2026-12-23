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

package org.apache.texera.web.service

import com.google.protobuf.timestamp.Timestamp
import com.twitter.util.{Future, Promise}
import io.reactivex.rxjava3.disposables.Disposable
import org.apache.pekko.actor.ActorSystem
import org.apache.pekko.testkit.TestKit
import org.apache.texera.amber.core.executor.{
  InputFile,
  InputVersion,
  OpExecWithClassName,
  OpExecWithCode,
  OperatorInputs
}
import org.apache.texera.amber.core.tuple.{Attribute, AttributeType, Schema}
import org.apache.texera.amber.core.virtualidentity.{
  EmbeddedControlMessageIdentity,
  ExecutionIdentity,
  OperatorIdentity,
  PhysicalOpIdentity,
  WorkflowIdentity
}
import org.apache.texera.amber.core.workflow.{
  ExecutionMode,
  ExecutionPlan,
  GlobalPortIdentity,
  InputPort,
  OutputPort,
  PhysicalLink,
  PhysicalOp,
  PhysicalPlan,
  PhysicalPlanCodec,
  PortIdentity,
  PythonEnvironmentRef,
  ReplaySource,
  WorkflowContext,
  WorkflowSettings
}
import org.apache.texera.amber.core.workflowruntimestate.FatalErrorType.EXECUTION_FAILURE
import org.apache.texera.amber.core.workflowruntimestate.WorkflowFatalError
import org.apache.texera.amber.engine.architecture.coordinator.{
  CoordinatorConfig,
  Workflow => EngineWorkflow
}
import org.apache.texera.amber.engine.architecture.pythonworker.environment.{
  FakeEnvironments,
  PythonEnvironments
}
import org.apache.texera.amber.engine.architecture.rpc.controlcommands.{
  ConsoleMessage,
  ConsoleMessageType
}
import org.apache.texera.amber.engine.architecture.rpc.controlreturns.StartWorkflowResponse
import org.apache.texera.amber.engine.architecture.rpc.controlreturns.WorkflowAggregatedState.{
  COMPLETED,
  FAILED,
  KILLED,
  PAUSED,
  READY,
  RUNNING,
  TERMINATED
}
import org.apache.texera.amber.engine.architecture.rpc.coordinatorservice.CoordinatorServiceFs2Grpc
import org.apache.texera.amber.engine.architecture.worker.WorkflowWorker.{
  FaultToleranceConfig,
  StateRestoreConfig
}
import org.apache.texera.amber.engine.common.executionrecord.RecordingExecutionRecorder
import org.apache.texera.amber.engine.common.executionrecord.RecordingExecutionRecorder.{
  Console,
  StateChange
}
import org.apache.texera.amber.operator.TestOperators
import org.apache.texera.amber.operator.udf.UiUDFParameter
import org.apache.texera.amber.operator.udf.python.PythonUdfUiParameterInjector
import org.apache.texera.web.model.websocket.event.{
  TexeraWebSocketEvent,
  WorkflowErrorEvent,
  WorkflowStateEvent
}
import org.apache.texera.web.model.websocket.request.{
  WorkflowCheckpointRequest,
  WorkflowKillRequest
}
import org.apache.texera.web.storage.{ExecutionStateStore, WorkflowStateStore}
import org.scalatest.BeforeAndAfterAll
import org.scalatest.concurrent.Eventually
import org.scalatest.flatspec.AnyFlatSpecLike
import org.scalatest.matchers.should.Matchers
import org.scalatest.time.{Millis, Seconds, Span}

import java.lang.reflect.{InvocationHandler, Method, Proxy}
import java.net.URI
import java.nio.file.Paths
import java.time.Instant
import scala.collection.concurrent.TrieMap
import scala.collection.mutable
import scala.collection.mutable.ListBuffer
import scala.reflect.ClassTag

/**
  * Regression guard for the consolidated init-error reporting path (#5921):
  * `WorkflowExecutionService` registers its metadata-store diff handler at
  * construction, so a fatalErrors update -- e.g. the one `errorHandler` records
  * when `startPlan` fails -- surfaces as a `WorkflowErrorEvent` through the
  * normal websocket-event observable.
  *
  * The unused `resultService` is passed as `null` on purpose: construction must
  * stay side-effect-free (all throwing work is in `startPlan`), so a future
  * change that dereferences it during construction would fail here.
  *
  * The suite also owns two paths that need more scaffolding than that:
  *
  *   - `unsubscribeAll`, the session-teardown contract. This is what makes the
  *     suite carry a TestKit `ActorSystem`: the method walks the four services of a
  *     run that is set up, each built on the engine's client. There is no second home
  *     for the test -- one spec file per source class -- and stubbing the services out
  *     would leave the four teardown calls unobserved, which is the entire content of
  *     the method.
  *
  *   - `startPlan`, the start of a run from the plan its start carried. Its runs are built as a
  *     computing unit builds one to start it (`UnitRun`), on a plan encoded and read back
  *     here, for a unit that has its folder of the file space at `unitFolder`. Only
  *     the engine is stood in for, by the `createAmberRuntime` the service is given, which hands
  *     back a client on this suite's actor system that answers nothing unless a test answers it:
  *     every service is built around the plan, and nothing starts. They read nothing from the
  *     lake. What a real engine does with the
  *     plan is exercised by the integration suites. The runs of plans whose operators run in
  *     environment versions make them ready on a unit's environments that the suite makes
  *     ready (`FakeEnvironments`): no build is read. A run's record keeps what it is told and writes nothing, so
  *     the runs leave no statistics and no console in the lake.
  *
  * Two further gaps are deliberately described and NOT pinned, because a test that
  * froze the current behaviour would cement it:
  *
  *   - A recovery that ends in failure. `createStateEvent` carves out COMPLETED only,
  *     while the flag itself is lowered only by a `WorkflowRecoveryStatus(false)` from
  *     the engine, which an execution that dies mid-recovery need not ever send. Such an
  *     execution reaches FAILED with the flag still raised and is announced as
  *     "Recovering" from then on.
  *
  *   - `ExecutionReconfigurationService.registerWorkerCompletionCallback` discards the
  *     `Disposable` its `registerCallback` returns instead of handing it to
  *     `addSubscription`, so that one callback outlives the teardown below. Not this
  *     class's defect, and not this suite's to pin.
  */
class WorkflowExecutionServiceSpec
    extends TestKit(ActorSystem("WorkflowExecutionServiceSpec"))
    with AnyFlatSpecLike
    with Matchers
    with BeforeAndAfterAll
    with Eventually {

  // For what the threads that install environments are about to do.
  implicit override val patienceConfig: PatienceConfig =
    PatienceConfig(timeout = Span(10, Seconds), interval = Span(20, Millis))

  // Distinct from every other suite's ids (ExecutionStatsServiceSpec owns 9107/9108).
  private val testUid: Integer = 9207
  private val testWid: Integer = 9207
  private val testEid: Integer = 9208

  /** The computing unit the fixture execution's plan was made for. */
  private val testCuid: Integer = 9209

  /** A dataset version a plan's code reads, as the plan names it: by its place in the file space. */
  private val datasetPlace = "datasets/9221/3"
  private val datasetVersion = InputVersion("/dataset/owner@x.com/sales/v3", datasetPlace)

  /** Where the computing unit of the runs below has its folder of the file space mounted. */
  private val unitFolder = Paths.get("/var/lib/texera/mounts/9209")

  /** Where that unit has the dataset version. */
  private val datasetDirectory = "/var/lib/texera/mounts/9209/datasets/9221/3"

  /** A UDF source's code with a parameter DATA, whose value, as the injector writes it, is `data`. */
  private def udfReading(data: String): OpExecWithCode = {
    val parameter = new UiUDFParameter
    parameter.attribute = new Attribute("DATA", AttributeType.STRING)
    parameter.inputType = "dataset"
    parameter.value = data
    val code =
      """from pytexera import *
        |
        |class GenerateOperator(UDFSourceOperator):
        |    def produce(self):
        |        yield {"line": "a"}
        |""".stripMargin
    OpExecWithCode(PythonUdfUiParameterInjector.inject(code, List(parameter)), "python")
  }

  override protected def afterAll(): Unit = {
    try {
      TestKit.shutdownActorSystem(system)
    } finally super.afterAll()
  }

  /** The context of a run of the fixture execution. */
  private def runContext(): WorkflowContext =
    new WorkflowContext(
      workflowId = WorkflowIdentity(testWid.longValue()),
      executionId = ExecutionIdentity(testEid.longValue())
    )

  /** A run of the fixture execution that was never started, whose states `store` holds. */
  private def buildService(
      store: ExecutionStateStore,
      errorHandler: Throwable => Unit = (_: Throwable) => ()
  ): WorkflowExecutionService =
    new WorkflowExecutionService(runContext(), null, store, errorHandler)

  /** A state as the run of the fixture execution announces it, naming that execution. */
  private def stateEvent(state: String): WorkflowStateEvent =
    WorkflowStateEvent(state, Some(testEid.longValue()))

  /** Subscribe to the metadata store's websocket-event stream and collect events. */
  private def collectEvents(
      store: ExecutionStateStore
  ): mutable.ArrayBuffer[TexeraWebSocketEvent] = {
    val events = mutable.ArrayBuffer.empty[TexeraWebSocketEvent]
    store.metadataStore.getWebsocketEventObservable.subscribe {
      (evts: Iterable[TexeraWebSocketEvent]) => events ++= evts
    }
    events
  }

  /** A subscription whose only job is to report whether the manager holding it let it go. */
  private final class Tracker {
    var disposed = false
    val disposable: Disposable = Disposable.fromAction(() => disposed = true)
  }

  /**
    * The engine a stored run is given: the client the service specs share, whose coordinator
    * answers nothing unless a test answers it, so a run set up on it never starts.
    */
  private class UnansweredClient extends RecordingExecutionClient(system) {

    /** The answer to the last request of each name asked of the engine, for a test to give. */
    val answers: TrieMap[String, Promise[Any]] = TrieMap.empty

    /** The thread that last asked the engine each request. */
    val askedOn: TrieMap[String, Thread] = TrieMap.empty

    override val coordinatorInterface: CoordinatorServiceFs2Grpc[Future, Unit] =
      Proxy
        .newProxyInstance(
          classOf[CoordinatorServiceFs2Grpc[Future, Unit]].getClassLoader,
          Array(classOf[CoordinatorServiceFs2Grpc[Future, Unit]]),
          new InvocationHandler {
            override def invoke(proxy: Any, method: Method, args: Array[AnyRef]): AnyRef =
              method.getName match {
                case "hashCode" => Integer.valueOf(System.identityHashCode(proxy))
                case "equals"   => java.lang.Boolean.valueOf(proxy.asInstanceOf[AnyRef] eq args(0))
                case "toString" => "UnansweredCoordinatorInterface"
                case request =>
                  val answer = Promise[Any]()
                  askedOn(request) = Thread.currentThread()
                  answers(request) = answer
                  answer
              }
          }
        )
        .asInstanceOf[CoordinatorServiceFs2Grpc[Future, Unit]]
  }

  /** The replay log of the execution before the fixture's, replayed up to one interaction. */
  private val replaySource = ReplaySource(
    ExecutionIdentity(testEid.longValue() - 1),
    new URI(s"file:///var/texera/logs/$testWid/${testEid - 1}/"),
    "interaction-7"
  )

  /** Where the fixture execution writes its replay log. */
  private val replayLogLocation = new URI(s"file:///var/texera/logs/$testWid/$testEid/")

  private def sourceOp(name: String): PhysicalOp =
    PhysicalOp.sourcePhysicalOp(
      PhysicalOpIdentity(OperatorIdentity(name), "main"),
      WorkflowIdentity(testWid.longValue()),
      ExecutionIdentity(testEid.longValue()),
      OpExecWithClassName("unused")
    )

  /** A source whose one output port, of one string column, has its results stored. */
  private val storedSource: PhysicalOp =
    sourceOp("stored-text")
      .copy(outputPorts =
        Map(
          PortIdentity() -> (
            OutputPort(),
            List.empty,
            Right(Schema().add("line", AttributeType.STRING))
          )
        )
      )
      .withStorageLocations(None)

  /** The context the Dashboard writes a plan of `storedSource` alone under. */
  private def sourcePlanContext(): WorkflowContext =
    new WorkflowContext(
      workflowId = WorkflowIdentity(testWid.longValue()),
      executionId = ExecutionIdentity(testEid.longValue()),
      workflowSettings = WorkflowSettings(
        dataTransferBatchSize = 50,
        executionMode = ExecutionMode.PIPELINED,
        outputPortsNeedingStorage = Set(GlobalPortIdentity(storedSource.id, PortIdentity()))
      )
    )

  /** A plan of `storedSource` alone, as the Dashboard writes it. */
  private def sourcePlan(
      replay: Option[ReplaySource] = None,
      replayLog: Option[URI] = None
  ): ExecutionPlan =
    ExecutionPlan(
      sourcePlanContext(),
      PhysicalPlan(Set(storedSource), Set.empty),
      replay,
      replayLog
    )

  "WorkflowExecutionService" should
    "surface a recorded fatal error as a WorkflowErrorEvent via the metadata-store handler" in {
    val store = new ExecutionStateStore()
    buildService(store) // registers the diff handler at construction
    val events = collectEvents(store)

    val err =
      WorkflowFatalError(EXECUTION_FAILURE, Timestamp(Instant.now), "boom during init", "", "", "")
    store.metadataStore.updateState(_.addFatalErrors(err))

    val errorEvents = events.collect { case e: WorkflowErrorEvent => e }
    errorEvents should have size 1
    errorEvents.head.fatalErrors should contain(err)
    // The other half of the handler's contract: an update that moves only `fatalErrors` must not
    // also announce a state. `StateStore` filters out updates that change nothing at all, so the
    // guard's whole job is this case -- a write that moves some other field while `state` and
    // `isRecovering` stand still. Without it, recording an error also republishes a redundant
    // WorkflowStateEvent to the session.
    events.collect { case e: WorkflowStateEvent => e } shouldBe empty
  }

  it should "report the error a run fails with through the same handler, and nothing that fails after it" in {
    val store = new ExecutionStateStore()
    // Mirror WorkflowService's real errorHandler, which ends the run FAILED with
    // the error. The service invokes this same handler at every phase (the
    // start, runtime creation, startWorkflow failure), so invoking it
    // repeatedly here stands in for failures arising at different phases.
    val recordError: Throwable => Unit = t =>
      store.transitionTo(
        FAILED,
        errors =
          Seq(WorkflowFatalError(EXECUTION_FAILURE, Timestamp(Instant.now), t.toString, "", "", ""))
      )
    buildService(store, recordError)
    val events = collectEvents(store)

    recordError(new RuntimeException("init phase"))
    // A run fails once: what fails in it after that is not another error of the run.
    recordError(new RuntimeException("runtime phase"))

    events.collect { case e: WorkflowErrorEvent => e.fatalErrors.map(_.message) } shouldBe
      Seq(Seq("java.lang.RuntimeException: init phase"))
    events.collect { case e: WorkflowStateEvent => e } shouldBe Seq(stateEvent("Failed"))
  }

  it should "emit a WorkflowStateEvent that names its execution when the execution state changes" in {
    val store = new ExecutionStateStore()
    buildService(store)
    val events = collectEvents(store)

    store.metadataStore.updateState(_.withState(RUNNING))

    // The state, and the execution the run is of: a session that did not start the run learns
    // from it which execution it watches.
    events.collect { case e: WorkflowStateEvent => e } shouldBe Seq(stateEvent("Running"))
    // The mirror of the assertion in the fatal-error test: a state-only update must not push an
    // empty WorkflowErrorEvent at the frontend. This is the suite's only update that leaves
    // `fatalErrors` alone, so it is the only place the errors guard can be observed suppressing.
    events.collect { case e: WorkflowErrorEvent => e } shouldBe empty
  }

  it should "tell a session that subscribes later the state as it stands, with its execution" in {
    // A browser that reconnects, or opens the workflow in another tab, while the run is paused:
    // subscribing hands it the state the run is in, and the execution to change operators of.
    val store = new ExecutionStateStore()
    buildService(store)
    store.metadataStore.updateState(_.withState(RUNNING))
    store.metadataStore.updateState(_.withState(PAUSED))

    collectEvents(store) shouldBe Seq(stateEvent("Paused"))
  }

  it should "report a recovering execution as Recovering instead of as its aggregated state" in {
    // Recovery is a banner the frontend keeps up over whatever the engine is otherwise doing:
    // the execution really is RUNNING throughout, and the three updates are kept apart so that the
    // recovery flag has to carry the second and third events on its own -- the aggregated state
    // does not move with it, and a handler that only watched `state` would go quiet exactly when
    // the banner needs to go up.
    //
    // The flag is driven in BOTH directions on purpose. Raising it is what a guard that merely
    // read `newState.isRecovering` would also do; only clearing it separates that from the
    // `!=` the guard actually needs, and a missing third event is the banner never coming down.
    val store = new ExecutionStateStore()
    buildService(store)
    val events = collectEvents(store)

    store.metadataStore.updateState(_.withState(RUNNING))
    store.metadataStore.updateState(_.withIsRecovering(true))
    store.metadataStore.updateState(_.withIsRecovering(false))

    events.collect { case e: WorkflowStateEvent => e } shouldBe
      Seq(stateEvent("Running"), stateEvent("Recovering"), stateEvent("Running"))
  }

  it should "report the aggregated state of a completed execution still marked as recovering" in {
    // The recovery flag is not cleared on the way to COMPLETED, so without the COMPLETED
    // carve-out a finished execution would be announced as still recovering and the frontend
    // would never take the banner down.
    //
    // COMPLETED is the only sentinel this pins, and deliberately so. `createStateEvent`'s
    // carve-out lists exactly that one terminal state, so an execution that dies mid-recovery
    // (FAILED / KILLED with the flag still raised) is still announced as "Recovering" -- see the
    // note in the class header. Adding FAILED to the expectation here would cement that; adding
    // it to the guard is a production question, not this suite's to answer.
    val store = new ExecutionStateStore()
    buildService(store)
    val events = collectEvents(store)

    store.metadataStore.updateState(_.withState(COMPLETED).withIsRecovering(true))

    events.collect { case e: WorkflowStateEvent => e } shouldBe Seq(stateEvent("Completed"))
  }

  it should "shut the client down and unsubscribe every runtime service on teardown" in {
    // The end of a websocket session. Everything the execution owns has to be let go here:
    // the engine client, and the four services that hold callbacks on it and diff handlers on
    // the shared state store. A survivor keeps publishing into a store nobody reads.
    //
    // What is asserted is the SET of teardown effects, not their order. `AmberClient.shutdown`
    // only flips a flag and posts a PoisonPill, so whether it runs before or after the four
    // unsubscribes changes only a race against the client actor's mailbox -- nothing a
    // deterministic test can observe, and not an order any contract here states.
    val executionPlan = readBack(sourcePlan())
    val run = new UnitRun(executionPlan)
    try {
      run.service.startPlan(executionPlan, testUid.intValue()) shouldBe
        None
      val services = run.service.services.getOrElse(fail("the run was not set up"))
      val events = collectEvents(run.store)

      // One tracker per manager, so a teardown call that goes missing names its own service.
      val ownTracker = new Tracker
      val reconfigurationTracker = new Tracker
      val statsTracker = new Tracker
      val runtimeTracker = new Tracker
      val consoleTracker = new Tracker
      run.service.addSubscription(ownTracker.disposable)
      services.reconfiguration.addSubscription(reconfigurationTracker.disposable)
      services.stats.addSubscription(statsTracker.disposable)
      services.runtime.addSubscription(runtimeTracker.disposable)
      services.console.addSubscription(consoleTracker.disposable)

      run.service.unsubscribeAll()

      withClue("the engine client: ") { run.engine.get.shutdownCount shouldBe 1 }
      withClue("the execution's own subscriptions: ") { ownTracker.disposed shouldBe true }
      withClue("the runtime service: ") { runtimeTracker.disposed shouldBe true }
      withClue("the console service: ") { consoleTracker.disposed shouldBe true }
      withClue("the statistics service: ") { statsTracker.disposed shouldBe true }
      withClue("the reconfiguration service: ") { reconfigurationTracker.disposed shouldBe true }

      // The constructor-registered diff handler is part of "its own subscriptions": after
      // teardown the store is inert, which is what stops a closed session from still producing
      // websocket events for its (now disconnected) client.
      events.clear()
      run.store.metadataStore.updateState(_.withState(RUNNING))
      events shouldBe empty
    } finally run.close()
  }

  it should "leave a never-started execution alone on teardown" in {
    // `unsubscribeAll` also runs for a run that was never set up, which is made of nothing:
    // teardown of that run must not throw, and its own subscriptions must still be let go.
    val store = new ExecutionStateStore()
    val service = buildService(store)
    val events = collectEvents(store)
    val ownTracker = new Tracker
    service.addSubscription(ownTracker.disposable)

    noException should be thrownBy service.unsubscribeAll()

    ownTracker.disposed shouldBe true
    events.clear()
    store.metadataStore.updateState(_.withState(RUNNING))
    events shouldBe empty
  }

  /**
    * A run built as a computing unit builds one to start it: on the context its plan was read
    * back with, for this unit. Only the engine is an `UnansweredClient`, so nothing starts.
    *
    * @param environments makes the plan's environment versions ready; the unit's own when not
    *                     given, which a plan whose operators run no Python asks nothing of
    * @param newEngine makes the engine the run is given
    */
  private final class UnitRun(
      executionPlan: ExecutionPlan,
      environments: Option[PythonEnvironments] = None,
      newEngine: () => UnansweredClient = () => new UnansweredClient
  ) {
    val errors: ListBuffer[Throwable] = ListBuffer.empty
    var engineWorkflow: Option[EngineWorkflow] = None
    var coordinatorConfig: Option[CoordinatorConfig] = None
    // the engine the run was given; `client` would name the service's own field below
    var engine: Option[UnansweredClient] = None
    val resultService =
      new ExecutionResultService(WorkflowIdentity(testWid.longValue()), new WorkflowStateStore())
    val recorder = new RecordingExecutionRecorder
    val store = new ExecutionStateStore(recorder)
    store.metadataStore.updateState(_.withExecutionId(executionPlan.context.executionId))
    val service: WorkflowExecutionService = new WorkflowExecutionService(
      executionPlan.context,
      resultService,
      store,
      errors += _,
      environments.getOrElse(PythonEnvironments.forThisUnit),
      createAmberRuntime = (context, plan, config, _) => {
        engineWorkflow = Some(EngineWorkflow(context, plan))
        coordinatorConfig = Some(config)
        val built = newEngine()
        engine = Some(built)
        built
      }
    )

    def close(): Unit = {
      service.unsubscribeAll()
      resultService.unsubscribeAll()
    }
  }

  /** `executionPlan` saved as text and read back, as a unit reads the plan its start carries. */
  private def readBack(executionPlan: ExecutionPlan): ExecutionPlan =
    PhysicalPlanCodec.decode(
      PhysicalPlanCodec.fromJson(PhysicalPlanCodec.toJson(PhysicalPlanCodec.encode(executionPlan)))
    )

  "WorkflowExecutionService.startPlan" should
    "build the engine and every service around the run on the plan it is handed, and make the run READY" in {
    val executionPlan =
      readBack(sourcePlan(Some(replaySource), Some(replayLogLocation)))
    val run = new UnitRun(executionPlan)
    try {
      // Nobody started it yet.
      run.service.startedBy shouldBe None
      run.service.startPlan(executionPlan, testUid.intValue(), Some(unitFolder)) shouldBe
        None
      run.errors shouldBe empty
      // It is the run of the user its start was taken for.
      run.service.startedBy shouldBe Some(testUid.intValue())

      // The engine is handed the plan as it was handed to the run, under its context: the one it
      // was read back with. Read back, not compiled: no operator keeps a schema function a
      // compile gave it, which the saved text does not hold.
      val engineWorkflow = run.engineWorkflow.getOrElse(fail("the engine was handed no workflow"))
      engineWorkflow.physicalPlan shouldBe executionPlan.plan
      engineWorkflow.physicalPlan.operators.map(_.propagateSchema) shouldBe
        Set(PhysicalPlanCodec.ReadBackSchemaPropagation)
      engineWorkflow.context should be theSameInstanceAs executionPlan.context
      // Every service is built around that same plan, under that context.
      val services = run.service.services.getOrElse(fail("the run was not set up"))
      services.workflow.physicalPlan should be theSameInstanceAs engineWorkflow.physicalPlan
      services.workflow.context should be theSameInstanceAs engineWorkflow.context
      services.client should be theSameInstanceAs run.engine.get
      // The run replays what the plan replays, and writes its replay log where the plan says.
      // Its workers read the plan's files in the folder the start named: the unit's.
      run.coordinatorConfig shouldBe Some(
        WorkflowExecutionService.coordinatorConfigOf(executionPlan, Some(unitFolder))
      )
      run.coordinatorConfig.flatMap(_.inputFolder) shouldBe Some(unitFolder)
      // The run is READY, which its record is told, and the engine was asked to start.
      run.store.metadataStore.getState.state shouldBe READY
      run.recorder.states shouldBe Seq(("READY", None))
      run.engine.getOrElse(fail("no engine")).answers.keySet should contain("startWorkflow")
      // The run checkpoints into its replay log: a checkpoint request is taken.
      run.service.wsInput.onNext(WorkflowCheckpointRequest(), None)
      run.errors shouldBe empty
      run.engine.get.answers.keySet should contain("takeGlobalCheckpoint")
    } finally run.close()
  }

  it should "start a run whose plan replays nothing and writes no replay log with neither" in {
    val executionPlan = readBack(sourcePlan())
    val run = new UnitRun(executionPlan)
    try {
      run.service.startPlan(executionPlan, testUid.intValue()) shouldBe
        None
      run.errors shouldBe empty
      val config = run.coordinatorConfig.getOrElse(fail("the engine was not built"))
      config.stateRestoreConfOpt shouldBe None
      config.faultToleranceConfOpt shouldBe None
      // So it cannot checkpoint: a checkpoint request is its sender's to hear refused, and is
      // no error of the run.
      the[UnsupportedOperationException] thrownBy
        run.service.wsInput.onNext(WorkflowCheckpointRequest(), None) should have message
        "This computing unit keeps no replay logs, so it cannot take a checkpoint."
      run.errors shouldBe empty
      run.engine.get.answers.keySet should not contain "takeGlobalCheckpoint"
    } finally run.close()
  }

  /** A plan of `storedSource` alone, a UDF in Default whose code reads the dataset version. */
  private def datasetReadingPlan(): ExecutionPlan = {
    val reading = storedSource.copy(
      opExecInitInfo = udfReading(datasetPlace),
      inputs = storedSource.inputs.withVersions(Seq(datasetVersion)),
      pythonEnvironment = PythonEnvironmentRef.Bound(
        TestOperators.fixtureEnvironment(PythonEnvironmentRef.Default)
      )
    )
    readBack(ExecutionPlan(sourcePlanContext(), PhysicalPlan(Set(reading), Set.empty)))
  }

  it should "run a plan's code with the directory each dataset is at in the folder of the unit its start names" in {
    val executionPlan = datasetReadingPlan()
    val run = new UnitRun(executionPlan)
    try {
      run.service.startPlan(executionPlan, testUid.intValue(), Some(unitFolder)) shouldBe
        None
      run.errors shouldBe empty
      // The engine and the services around the run hold the one plan, whose code names the
      // directory, and whose operator still says what it reads by its place: a worker is told
      // both.
      val started = run.engineWorkflow.getOrElse(fail("the engine was not built")).physicalPlan
      started.getOperator(storedSource.id).opExecInitInfo shouldBe udfReading(datasetDirectory)
      started.getOperator(storedSource.id).inputs.versions shouldBe Seq(datasetVersion)
      run.service.services.get.workflow.physicalPlan shouldBe started
      // The folder the workers read the plan's files in is the one the code reads in.
      run.coordinatorConfig.flatMap(_.inputFolder) shouldBe Some(unitFolder)
    } finally run.close()
  }

  it should "give the code of two runs the folder of the unit each start names" in {
    // A unit of a single-node deployment runs for every unit a request names: the folder is
    // the start's, and nothing of the service's.
    val otherFolder = Paths.get("/var/lib/texera/mounts/9210")
    Seq(unitFolder, otherFolder).foreach { folder =>
      val executionPlan = datasetReadingPlan()
      val run = new UnitRun(executionPlan)
      try {
        run.service.startPlan(executionPlan, testUid.intValue(), Some(folder)) shouldBe None
        run.engineWorkflow.get.physicalPlan
          .getOperator(storedSource.id)
          .opExecInitInfo shouldBe udfReading(folder.resolve(datasetPlace).toString)
      } finally run.close()
    }
  }

  it should "refuse a plan whose code reads a dataset on a unit that has no folder of the file space, through the error handler, before it builds the engine" in {
    val executionPlan = datasetReadingPlan()
    val run = new UnitRun(executionPlan)
    try {
      val failure = run.service
        .startPlan(executionPlan, testUid.intValue(), inputFolder = None)
        .getOrElse(fail("the run started"))
      failure shouldBe an[IllegalStateException]
      failure.getMessage shouldBe s"Operator stored-text reads datasets or models " +
        s"($datasetPlace), and this computing unit has no folder of the file space to read " +
        "them in."
      run.errors shouldBe Seq(failure)
      run.engineWorkflow shouldBe None
      run.service.services shouldBe None
      // Its start was taken all the same: it is the run of the user who asked.
      run.service.startedBy shouldBe Some(testUid.intValue())
    } finally run.close()
  }

  it should "start a plan that reads files, handing the engine the plan as it is" in {
    // The files are the operator's own, among what the plan says it reads: the engine hands
    // them to the operator's executors, and the run does nothing else with them. It does not
    // look for them either: this unit has none of them.
    def file(name: String): InputFile =
      InputFile(s"dataset:///12/3/$name", s"datasets/12/3/$name")
    val reads = OperatorInputs(files = Seq(file("a.csv"), file("b.csv")))
    val executionPlan = readBack(
      ExecutionPlan(
        sourcePlanContext(),
        PhysicalPlan(Set(storedSource.withInputs(reads)), Set.empty)
      )
    )
    executionPlan.plan.getOperator(storedSource.id).inputs shouldBe reads
    val run = new UnitRun(executionPlan)
    try {
      run.service.startPlan(executionPlan, testUid.intValue()) shouldBe
        None
      run.errors shouldBe empty
      run.engineWorkflow.getOrElse(fail("the engine was handed no workflow")).physicalPlan shouldBe
        executionPlan.plan
      run.engine.getOrElse(fail("no engine")).answers.keySet should contain("startWorkflow")
    } finally run.close()
  }

  it should "shut the engine down and keep nothing of a run when a service around it cannot be built" in {
    val executionPlan = readBack(sourcePlan())
    // The console service, the last one built, registers for the operators' console messages.
    val engine = new UnansweredClient {
      override def registerCallback[T](callback: T => Unit)(implicit ct: ClassTag[T]): Disposable =
        if (ct.runtimeClass == classOf[ConsoleMessage]) {
          throw new IllegalStateException("the engine takes no console")
        } else super.registerCallback(callback)
    }
    val run = new UnitRun(executionPlan, newEngine = () => engine)
    try {
      val failure = run.service
        .startPlan(executionPlan, testUid.intValue())
        .getOrElse(fail("the run was set up"))

      failure.getMessage shouldBe "the engine takes no console"
      run.errors shouldBe Seq(failure)
      // The engine built before that service is shut down, and the run is made of nothing.
      engine.shutdownCount shouldBe 1
      run.service.services shouldBe None
      run.store.metadataStore.getState.state should not be READY
      startWorkflowAsked(run) shouldBe false
      // So it can be let go of, as the start of the workflow's next run lets go of it.
      noException should be thrownBy run.service.unsubscribeAll()
      engine.shutdownCount shouldBe 1
    } finally run.close()
  }

  it should "keep the state a run ended in when its start is answered after that" in {
    def started(): UnitRun = {
      val executionPlan = readBack(sourcePlan())
      val run = new UnitRun(executionPlan)
      run.service.startPlan(executionPlan, testUid.intValue()) shouldBe
        None
      run
    }
    def answerStart(run: UnitRun): Unit =
      run.engine
        .getOrElse(fail("no engine"))
        .answers("startWorkflow")
        .setValue(StartWorkflowResponse(RUNNING))
    // A run killed, superseded or ended otherwise before the engine answered its start.
    Seq(KILLED, COMPLETED, FAILED, TERMINATED).foreach { ended =>
      withClue(s"a run that is $ended: ") {
        val run = started()
        try {
          run.store.metadataStore.updateState(_.withState(ended))

          answerStart(run)

          run.store.metadataStore.getState.state shouldBe ended
          run.recorder.states shouldBe Seq(("READY", None))
        } finally run.close()
      }
    }
    // A run still starting takes the state the answer gives.
    val run = started()
    try {
      run.store.metadataStore.getState.state shouldBe READY
      answerStart(run)
      run.store.metadataStore.getState.state shouldBe RUNNING
      run.recorder.states shouldBe Seq(("READY", None), ("RUNNING", None))
    } finally run.close()
  }

  /** What a worker of `storedSource` says of an error its operator raises, as `title`. */
  private def raisedByTheSource(title: String): ConsoleMessage =
    ConsoleMessage(
      workerId = s"Worker:WF$testWid-stored-text-main-0",
      timestamp = Timestamp(Instant.now),
      msgType = ConsoleMessageType.ERROR,
      source = "udf-v1:process_tuple:5",
      title = title,
      message = s"Traceback (most recent call last):\n  ...\n$title\n"
    )

  it should "fail a run at the first error an operator raises, when its plan says so" in {
    val executionPlan = readBack(sourcePlan().copy(failsOnOperatorError = true))
    val run = new UnitRun(executionPlan)
    try {
      run.service.startPlan(executionPlan, testUid.intValue()) shouldBe None
      run.store.transitionTo(RUNNING)
      val raised = raisedByTheSource("ValueError: 3")

      run.engine.get.fire(raised)
      run.engine.get.fire(raisedByTheSource("ValueError: 4"))

      val state = run.store.metadataStore.getState
      state.state shouldBe FAILED
      state.fatalErrors shouldBe Seq(
        WorkflowFatalError(
          EXECUTION_FAILURE,
          raised.timestamp,
          "ValueError: 3",
          raised.message,
          "stored-text",
          raised.workerId
        )
      )
      run.engine.get.isActive shouldBe false
      // The record has the operator's message by the time it hears of the run's end, after which
      // it takes nothing.
      run.recorder.told.take(4) shouldBe Seq(
        StateChange("READY", Nil, None),
        StateChange("RUNNING", Nil, None),
        Console("stored-text", raised),
        StateChange("FAILED", state.fatalErrors, None)
      )
      run.recorder.changes should have size 3
      // The operator's failure is no failure of the unit's: the error handler is not asked.
      run.errors shouldBe empty
    } finally run.close()
  }

  it should "leave a run whose operator raises an error for a person to change it, when its plan does not say otherwise" in {
    val executionPlan = readBack(sourcePlan())
    val run = new UnitRun(executionPlan)
    try {
      run.service.startPlan(executionPlan, testUid.intValue()) shouldBe None
      run.store.transitionTo(RUNNING)

      run.engine.get.fire(raisedByTheSource("ValueError: 3"))

      run.store.metadataStore.getState.state shouldBe RUNNING
      run.store.metadataStore.getState.fatalErrors shouldBe empty
      run.engine.get.isActive shouldBe true
      titlesOn(run, "stored-text") shouldBe Seq("ValueError: 3")
    } finally run.close()
  }

  "WorkflowExecutionService.end" should
    "end a run in the state asked, with why, at the time it ends, and shut its engine down" in {
    val executionPlan = readBack(sourcePlan())
    val run = new UnitRun(executionPlan)
    try {
      run.service.startPlan(executionPlan, testUid.intValue()) shouldBe
        None

      val before = System.currentTimeMillis()
      run.service.end(FAILED, reason = Some("the computing unit was stopped")) shouldBe true
      val after = System.currentTimeMillis()

      run.store.metadataStore.getState.state shouldBe FAILED
      run.store.statsStore.getState.endTimeStamp should (be >= before and be <= after)
      run.engine.get.shutdownCount shouldBe 1
      run.recorder.states shouldBe
        Seq(("READY", None), ("FAILED", Some("the computing unit was stopped")))

      // A run ends once: asked again, it stays as it ended.
      val error =
        WorkflowFatalError(EXECUTION_FAILURE, Timestamp(Instant.now), "too late", "", "", "")
      run.service.end(FAILED, errors = Seq(error)) shouldBe false
      run.service.end(KILLED, reason = Some("killed by the user")) shouldBe false
      run.store.metadataStore.getState.state shouldBe FAILED
      run.store.metadataStore.getState.fatalErrors shouldBe empty
      run.recorder.changes should have size 2
    } finally run.close()
  }

  it should "end a run that was never set up, which has no engine to shut down" in {
    val recorder = new RecordingExecutionRecorder
    val store = new ExecutionStateStore(recorder)
    val service = buildService(store)
    val error =
      WorkflowFatalError(EXECUTION_FAILURE, Timestamp(Instant.now), "the node left", "", "", "")

    service.end(FAILED, errors = Seq(error)) shouldBe true

    store.metadataStore.getState.state shouldBe FAILED
    store.metadataStore.getState.fatalErrors shouldBe Seq(error)
    store.statsStore.getState.endTimeStamp should be > 0L
    recorder.changes shouldBe Seq(StateChange("FAILED", Seq(error), None))
  }

  it should "give a change the Dashboard made the directory its dataset is at in the unit's folder, as it gives the plan" in {
    val executionPlan = readBack(sourcePlan())
    val changed = storedSource.copy(
      opExecInitInfo = udfReading(datasetPlace),
      inputs = storedSource.inputs.withVersions(Seq(datasetVersion))
    )
    val change = PhysicalPlanCodec.updateToJson(
      PhysicalPlanCodec.encodeUpdate(ExecutionIdentity(testEid.longValue()), changed)
    )
    val run = new UnitRun(executionPlan)
    try {
      run.service.startPlan(executionPlan, testUid.intValue(), Some(unitFolder)) shouldBe None

      run.service.services.get.reconfiguration
        .applyUpdate(change, Some(testUid.intValue())) shouldBe
        Right(storedSource.id.logicalOpId.id)
      // In the folder the run was started with: the one its workers read in.
      val queued = run.store.reconfigurationStore.getState.unscheduledReconfigurations
      queued.map(_.opExecInitInfo) shouldBe List(udfReading(datasetDirectory))
      queued.map(_.inputs.versions) shouldBe List(Seq(datasetVersion))
    } finally run.close()
  }

  it should "refuse a change whose code reads a dataset to a run that was started with no folder of the file space" in {
    val executionPlan = readBack(sourcePlan())
    val changed = storedSource.copy(
      opExecInitInfo = udfReading(datasetPlace),
      inputs = storedSource.inputs.withVersions(Seq(datasetVersion))
    )
    val change = PhysicalPlanCodec.updateToJson(
      PhysicalPlanCodec.encodeUpdate(ExecutionIdentity(testEid.longValue()), changed)
    )
    val run = new UnitRun(executionPlan)
    try {
      run.service.startPlan(executionPlan, testUid.intValue()) shouldBe None

      run.service.services.get.reconfiguration
        .applyUpdate(change, Some(testUid.intValue())) shouldBe
        Left(
          s"Operator stored-text reads datasets or models ($datasetPlace), and this computing " +
            "unit has no folder of the file space to read them in."
        )
      run.store.reconfigurationStore.getState.unscheduledReconfigurations shouldBe empty
    } finally run.close()
  }

  // ----- the plan's Python environments -----

  private val picked = PythonEnvironmentRef.Requested(picked = Some(12))
  private val nlp = TestOperators.fixtureEnvironment(picked)

  /** A unit's environments that hold `nlp` until a case makes it ready. */
  private def holdingNlp(): FakeEnvironments = {
    val environments = new FakeEnvironments()
    environments.hold(nlp)
    environments
  }

  /**
    * A plan of the fixture execution in which `<name>-first` feeds `<name>-second`, both running
    * in `environment`. The names are a case's own: an execution's operators each have one console.
    */
  private def environmentPlan(
      name: String,
      environment: PythonEnvironmentRef = PythonEnvironmentRef.Bound(nlp, picked)
  ): ExecutionPlan = {
    val (workflowId, executionId) =
      (WorkflowIdentity(testWid.longValue()), ExecutionIdentity(testEid.longValue()))
    val lines = Schema().add("line", AttributeType.STRING)
    val firstId = PhysicalOpIdentity(OperatorIdentity(s"$name-first"), "main")
    val secondId = PhysicalOpIdentity(OperatorIdentity(s"$name-second"), "main")
    val link = PhysicalLink(firstId, PortIdentity(), secondId, PortIdentity())
    val first = PhysicalOp
      .sourcePhysicalOp(firstId, workflowId, executionId, OpExecWithClassName("unused"))
      .copy(
        outputPorts = Map(PortIdentity() -> (OutputPort(), List(link), Right(lines))),
        pythonEnvironment = environment
      )
      .withStorageLocations(None)
    val second = PhysicalOp
      .oneToOnePhysicalOp(secondId, workflowId, executionId, OpExecWithClassName("unused"))
      .copy(
        inputPorts = Map(PortIdentity() -> (InputPort(), List(link), Right(lines))),
        outputPorts = Map(PortIdentity() -> (OutputPort(), List.empty, Right(lines))),
        pythonEnvironment = environment
      )
      .withStorageLocations(None)
    ExecutionPlan(
      new WorkflowContext(
        workflowId,
        executionId,
        WorkflowSettings(
          dataTransferBatchSize = 50,
          executionMode = ExecutionMode.PIPELINED,
          outputPortsNeedingStorage = Set(GlobalPortIdentity(secondId, PortIdentity()))
        )
      ),
      PhysicalPlan(Set(first, second), Set(link))
    )
  }

  /** What the run's console of `operator` was told, in order. */
  private def consoleOf(run: UnitRun, operator: String): Seq[ConsoleMessage] =
    run.store.consoleStore.getState.operatorConsole.get(operator).toSeq.flatMap(_.consoleMessages)

  private def titlesOn(run: UnitRun, operator: String): Seq[String] =
    consoleOf(run, operator).map(_.title)

  private def startWorkflowAsked(run: UnitRun): Boolean =
    run.engine.getOrElse(fail("no engine")).answers.contains("startWorkflow")

  /** The prepare of `nlp` on `environments`, once the run asked for it. */
  private def preparingNlp(environments: FakeEnvironments): FakeEnvironments#Preparing =
    eventually(environments.preparing(nlp).getOrElse(fail("nlp was not asked for")))

  it should "make its plan's environment ready before its engine starts, off the thread that asks" in {
    val environments = holdingNlp()
    val executionPlan = readBack(environmentPlan("waits"))
    val run = new UnitRun(executionPlan, Some(environments))
    try {
      // The start returns while a build is still being made: the run is set up and READY, its
      // engine built and not started.
      run.service.startPlan(executionPlan, testUid.intValue()) shouldBe None
      val building = preparingNlp(environments)
      run.store.metadataStore.getState.state shouldBe READY
      startWorkflowAsked(run) shouldBe false
      building.waits()
      eventually(
        titlesOn(run, "waits-first") shouldBe
          Seq("Waiting for environment 12, version 1 to be built")
      )

      building.done()

      // Once the environment is ready the engine is asked to start, on a thread of the unit's.
      eventually(startWorkflowAsked(run) shouldBe true)
      run.engine.get.askedOn("startWorkflow") should not be Thread.currentThread()
      Seq("waits-first", "waits-second").foreach { operator =>
        val titles = titlesOn(run, operator)
        titles should have size 2
        titles.head shouldBe "Waiting for environment 12, version 1 to be built"
        titles.last should fullyMatch regex """environment 12, version 1 is ready \(\d+\.\d s\)"""
      }
      environments.prepared.map(_.environment) shouldBe Seq(nlp)
      run.errors shouldBe empty
      run.store.metadataStore.getState.fatalErrors shouldBe empty
      run.store.metadataStore.getState.state shouldBe READY
    } finally run.close()
  }

  it should "start a run whose environment is on the unit already, telling its operators nothing of it" in {
    val environments = new FakeEnvironments()
    val executionPlan = readBack(environmentPlan("present"))
    val run = new UnitRun(executionPlan, Some(environments))
    try {
      run.service.startPlan(executionPlan, testUid.intValue()) shouldBe None

      eventually(startWorkflowAsked(run) shouldBe true)
      Seq("present-first", "present-second").foreach(operator =>
        titlesOn(run, operator) shouldBe empty
      )
      environments.prepared.map(_.environment) shouldBe Seq(nlp)
      run.errors shouldBe empty
    } finally run.close()
  }

  it should "fail a run whose environment cannot be made ready, before its engine starts, with why" in {
    val environments = holdingNlp()
    val executionPlan = readBack(environmentPlan("fails"))
    val run = new UnitRun(executionPlan, Some(environments))
    val waiting = "Waiting for environment 12, version 1 to be built"
    val why = "environment 12, version 1 could not be built: Because nosuchpackage was not found."
    try {
      val before = System.currentTimeMillis()
      run.service.startPlan(executionPlan, testUid.intValue()) shouldBe None
      val building = preparingNlp(environments)
      building.waits()
      building.fails(why)
      eventually(run.store.metadataStore.getState.state shouldBe FAILED)
      val after = System.currentTimeMillis()

      // The run ends FAILED, when its environment did. Its one error is why, of the first
      // operator that runs in the environment.
      val state = run.store.metadataStore.getState
      state.state shouldBe FAILED
      run.store.statsStore.getState.endTimeStamp should (be >= before and be <= after)
      state.fatalErrors should have size 1
      val error = state.fatalErrors.head
      error.`type` shouldBe EXECUTION_FAILURE
      error.message shouldBe why
      error.details shouldBe ""
      error.operatorId shouldBe "fails-first"
      error.workerId shouldBe ""
      // Its engine, built, was shut down without being asked to start. The workflow's own
      // failure is no failure of the unit's: the error handler is not asked.
      startWorkflowAsked(run) shouldBe false
      run.engine.get.shutdownCount shouldBe 1
      run.errors shouldBe empty
      // Its record is told of this end as of any other, with the error.
      run.recorder.changes shouldBe
        Seq(StateChange("READY", Nil, None), StateChange("FAILED", Seq(error), None))
      // The failure is reported once, as the run's error: no console repeats it.
      Seq("fails-first", "fails-second").foreach { operator =>
        consoleOf(run, operator).map(message => (message.msgType, message.title)) shouldBe
          Seq((ConsoleMessageType.PRINT, waiting))
      }
      // The record was told what the consoles were told of the wait before it was told of the
      // run's end, so it stores them with that end, although no engine reports it.
      val toldInOrder = run.recorder.told
      toldInOrder.last shouldBe StateChange("FAILED", Seq(error), None)
      toldInOrder.init.collect {
        case Console(operator, message) => (operator, message.title)
      } should contain theSameElementsAs Seq("fails-first", "fails-second").map((_, waiting))
    } finally run.close()
  }

  it should "leave a run that is killed while it waits for its environment as it ended" in {
    val environments = holdingNlp()
    val executionPlan = readBack(environmentPlan("killed"))
    val run = new UnitRun(executionPlan, Some(environments))
    try {
      run.service.startPlan(executionPlan, testUid.intValue()) shouldBe None
      val building = preparingNlp(environments)
      building.waits()
      eventually(titlesOn(run, "killed-first") should have size 1)

      // Stop, while a build is still being made.
      run.service.wsInput.onNext(WorkflowKillRequest(executionPlan.context.executionId.id), None)
      run.store.metadataStore.getState.state shouldBe KILLED
      run.recorder.states shouldBe Seq(("READY", None), ("KILLED", Some("killed by the user")))
      building.done()

      // The run stays as it was killed: its engine is never asked to start, and its consoles
      // are told nothing more.
      Thread.sleep(300)
      run.store.metadataStore.getState.state shouldBe KILLED
      run.store.metadataStore.getState.fatalErrors shouldBe empty
      run.recorder.changes should have size 2
      startWorkflowAsked(run) shouldBe false
      run.errors shouldBe empty
      titlesOn(run, "killed-first") shouldBe
        Seq("Waiting for environment 12, version 1 to be built")
    } finally run.close()
  }

  it should "leave a run whose environment cannot be made ready after it was killed as it was killed" in {
    val environments = holdingNlp()
    val executionPlan = readBack(environmentPlan("killed-then-failed"))
    val run = new UnitRun(executionPlan, Some(environments))
    try {
      run.service.startPlan(executionPlan, testUid.intValue()) shouldBe None
      val building = preparingNlp(environments)
      building.waits()
      eventually(titlesOn(run, "killed-then-failed-first") should have size 1)
      run.service.wsInput.onNext(WorkflowKillRequest(executionPlan.context.executionId.id), None)
      building.fails("environment 12, version 1 could not be built: no wheels today.")

      // It fails once the run no longer waits for it: nothing of it reaches the run.
      Thread.sleep(300)
      run.store.metadataStore.getState.state shouldBe KILLED
      run.store.metadataStore.getState.fatalErrors shouldBe empty
      run.recorder.states shouldBe Seq(("READY", None), ("KILLED", Some("killed by the user")))
      titlesOn(run, "killed-then-failed-first") should have size 1
      run.errors shouldBe empty
    } finally run.close()
  }

  it should "start nothing for a run that is let go of while its environment is made ready" in {
    val environments = holdingNlp()
    val executionPlan = readBack(environmentPlan("superseded"))
    val run = new UnitRun(executionPlan, Some(environments))
    try {
      run.service.startPlan(executionPlan, testUid.intValue()) shouldBe None
      val building = preparingNlp(environments)

      // As the start of the workflow's next run lets go of it.
      run.service.unsubscribeAll()
      building.done()

      Thread.sleep(300)
      startWorkflowAsked(run) shouldBe false
      run.errors shouldBe empty
      run.store.metadataStore.getState.fatalErrors shouldBe empty
    } finally run.close()
  }

  it should "start nothing for a run that failed while its environment is made ready, though its engine is still there" in {
    val environments = holdingNlp()
    val executionPlan = readBack(environmentPlan("failed-meanwhile"))
    val run = new UnitRun(executionPlan, Some(environments))
    try {
      run.service.startPlan(executionPlan, testUid.intValue()) shouldBe None
      val building = preparingNlp(environments)

      // As the workflow's error handler records what fails in a run: the run ends FAILED, and
      // its engine is left to whoever lets go of the run.
      run.store.transitionTo(FAILED) shouldBe true
      run.engine.getOrElse(fail("no engine")).isActive shouldBe true
      building.done()

      Thread.sleep(300)
      startWorkflowAsked(run) shouldBe false
      run.store.metadataStore.getState.state shouldBe FAILED
      run.recorder.states shouldBe Seq(("READY", None), ("FAILED", None))
      run.errors shouldBe empty
    } finally run.close()
  }

  "WorkflowExecutionService.coordinatorConfigOf" should
    "start the coordinator replaying the plan's replay log, and writing its own where the plan says" in {
    val config = WorkflowExecutionService.coordinatorConfigOf(
      ExecutionPlan(
        sourcePlanContext(),
        PhysicalPlan(Set(storedSource), Set.empty),
        Some(replaySource),
        Some(replayLogLocation)
      ),
      inputFolder = None
    )

    config.stateRestoreConfOpt shouldBe Some(
      StateRestoreConfig(
        readFrom = replaySource.logLocation,
        replayDestination = EmbeddedControlMessageIdentity(replaySource.interaction)
      )
    )
    config.faultToleranceConfOpt shouldBe Some(FaultToleranceConfig(writeTo = replayLogLocation))
    // The rest is this unit's own.
    config.copy(stateRestoreConfOpt = None, faultToleranceConfOpt = None) shouldBe
      CoordinatorConfig.default
  }

  it should "start the coordinator of a plan that replays nothing and writes no replay log as this unit's" in {
    val config = WorkflowExecutionService.coordinatorConfigOf(
      ExecutionPlan(sourcePlanContext(), PhysicalPlan(Set(storedSource), Set.empty)),
      inputFolder = None
    )

    config shouldBe CoordinatorConfig.default
    // On a unit with no folder of the file space, its workers are told of none.
    config.inputFolder shouldBe None
  }

  it should "tell the coordinator where the unit has its folder of the file space, and change nothing else" in {
    val config = WorkflowExecutionService.coordinatorConfigOf(
      ExecutionPlan(sourcePlanContext(), PhysicalPlan(Set(storedSource), Set.empty)),
      Some(unitFolder)
    )

    // The run's workers read the plan's files there (`RegionExecutionManagerSpec`).
    config.inputFolder shouldBe Some(unitFolder)
    config.copy(inputFolder = None) shouldBe CoordinatorConfig.default
  }

  "WorkflowExecutionService.startPlan" should
    "start a run that reads no file on a unit it is told no folder of" in {
    val executionPlan = readBack(sourcePlan(None, None))
    val run = new UnitRun(executionPlan)
    try {
      run.service.startPlan(executionPlan, testUid.intValue()) shouldBe None
      run.coordinatorConfig.map(_.inputFolder) shouldBe Some(None)
    } finally run.close()
  }

  /** `op`, a UDF whose code reads the dataset version, as its plan names it. */
  private def readingTheDataset(op: PhysicalOp): PhysicalOp =
    op.copy(
      opExecInitInfo = udfReading(datasetPlace),
      inputs = op.inputs.withVersions(Seq(datasetVersion))
    )

  "WorkflowExecutionService.mountedUnder" should
    "give each operator's code the directory what it reads is at in the unit's folder, and leave the rest of the plan as it is" in {
    val readsNothing = sourceOp("reads-nothing")
    val readsADataset = readingTheDataset(sourceOp("reads-a-dataset"))
    val plan = PhysicalPlan(Set(readsNothing, readsADataset), Set.empty)

    // The operator goes on saying what it reads by its place, whatever unit runs it.
    WorkflowExecutionService.mountedUnder(plan, Some(unitFolder)) shouldBe
      PhysicalPlan(
        Set(readsNothing, readsADataset.copy(opExecInitInfo = udfReading(datasetDirectory))),
        Set.empty
      )
  }

  it should "return a plan whose code reads no dataset or model as it is, on a unit that has no folder of the file space" in {
    // A scan's file is no version the code reads: it is opened where its executor is told.
    val scans = sourceOp("scans").withInputs(
      OperatorInputs(files = Seq(InputFile("dataset:///9221/3/a.csv", s"$datasetPlace/a.csv")))
    )
    val plan = PhysicalPlan(Set(sourceOp("reads-nothing"), scans), Set.empty)

    WorkflowExecutionService.mountedUnder(plan, None) shouldBe plan
    WorkflowExecutionService.mountedUnder(plan, Some(unitFolder)) shouldBe plan
  }

  it should "refuse a plan whose code reads a dataset on a unit that has no folder of the file space" in {
    val plan = PhysicalPlan(Set(readingTheDataset(sourceOp("reads-a-dataset"))), Set.empty)

    val failure = the[IllegalStateException] thrownBy
      WorkflowExecutionService.mountedUnder(plan, None)

    failure.getMessage shouldBe s"Operator reads-a-dataset reads datasets or models " +
      s"($datasetPlace), and this computing unit has no folder of the file space to read them in."
  }

  it should "refuse a plan that gives as a version's place what is none, so that no code is given a directory outside the unit's folder" in {
    Seq("../../etc", "datasets/9221/3/../../..", "mounts/9210/datasets/9221/3", "/etc").foreach {
      place =>
        withClue(s"$place: ") {
          val op = sourceOp("reads-a-dataset").copy(
            opExecInitInfo = udfReading(place),
            inputs = OperatorInputs(versions = Seq(datasetVersion.copy(place = place)))
          )

          val failure = the[IllegalArgumentException] thrownBy
            WorkflowExecutionService.mountedUnder(
              PhysicalPlan(Set(op), Set.empty),
              Some(unitFolder)
            )

          failure.getMessage shouldBe s"Operator reads-a-dataset reads '$place', which is " +
            "not the place of a version of a dataset or of a model in the file space."
        }
    }
  }
}
