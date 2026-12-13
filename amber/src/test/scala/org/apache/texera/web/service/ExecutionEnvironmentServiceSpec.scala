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

import io.reactivex.rxjava3.disposables.Disposable
import org.apache.pekko.actor.{ActorSystem, Address}
import org.apache.pekko.pattern.AskTimeoutException
import org.apache.pekko.testkit.TestKit
import org.apache.texera.amber.core.executor.OpExecWithClassName
import org.apache.texera.amber.core.virtualidentity.{
  ExecutionIdentity,
  OperatorIdentity,
  PhysicalOpIdentity,
  WorkflowIdentity
}
import org.apache.texera.amber.core.workflow.{
  BoundEnvironment,
  EnvironmentBuild,
  OnRole,
  PhysicalLink,
  PhysicalOp,
  PhysicalPlan,
  PortIdentity,
  PreferCoordinator,
  PythonEnvironmentRef,
  WorkflowContext
}
import org.apache.texera.amber.engine.architecture.coordinator.CoordinatorConfig
import org.apache.texera.amber.engine.architecture.pythonworker.environment.{
  EnvironmentAgent,
  FakeEnvironments
}
import org.apache.texera.amber.engine.architecture.pythonworker.environment.PythonEnvironments.{
  Building,
  Fetched,
  Fetching,
  Present
}
import org.apache.texera.amber.engine.architecture.rpc.controlcommands.ConsoleMessageType
import org.apache.texera.amber.engine.common.client.AmberClient
import org.apache.texera.web.WebsocketInput
import org.apache.texera.web.service.ExecutionEnvironmentService.{EnvironmentNotReady, UnitNodes}
import org.apache.texera.web.storage.ExecutionStateStore
import org.scalatest.BeforeAndAfterAll
import org.scalatest.concurrent.Eventually
import org.scalatest.flatspec.AnyFlatSpecLike
import org.scalatest.matchers.should.Matchers
import org.scalatest.time.{Millis, Seconds, Span}

import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.{
  CompletableFuture,
  CopyOnWriteArrayList,
  ExecutionException,
  TimeUnit,
  TimeoutException
}
import scala.concurrent.duration.{DurationInt, FiniteDuration}
import scala.jdk.CollectionConverters.CollectionHasAsScala
import scala.reflect.ClassTag

/**
  * What a run tells its operators' consoles while the environment versions of its plan are made
  * ready, on a unit's environments that the spec makes ready ([[FakeEnvironments]]): no build is
  * fetched. What the consoles are told is recorded here, on an [[ExecutionConsoleService]] that
  * no engine is behind; what a console does with a message of the unit's is
  * `ExecutionConsoleServiceSpec`'s, how a unit fetches builds is `EnvironmentCacheSpec`'s, and
  * what a run does once its environments are ready, or one is not, is
  * `WorkflowExecutionServiceSpec`'s.
  */
class ExecutionEnvironmentServiceSpec
    extends TestKit(ActorSystem("ExecutionEnvironmentServiceSpec"))
    with AnyFlatSpecLike
    with Matchers
    with BeforeAndAfterAll
    with Eventually {

  // For what the environments' threads are about to do.
  implicit override val patienceConfig: PatienceConfig =
    PatienceConfig(timeout = Span(10, Seconds), interval = Span(20, Millis))

  override def afterAll(): Unit = TestKit.shutdownActorSystem(system)

  private def build(digit: Char): EnvironmentBuild =
    EnvironmentBuild(digit.toString * 64, None, None)

  private val default = build('d')

  /** A version of `nlp`, and one of `charts`, each on its own build and Default's. */
  private val nlp = BoundEnvironment("nlp", 12, 3, Seq(build('a'), default))
  private val charts = BoundEnvironment("charts", 13, 1, Seq(build('c'), default))

  private def opId(name: String, layer: String = "main"): PhysicalOpIdentity =
    PhysicalOpIdentity(OperatorIdentity(name), layer)

  private def operator(
      name: String,
      environment: PythonEnvironmentRef = PythonEnvironmentRef.Default,
      layer: String = "main"
  ): PhysicalOp =
    PhysicalOp(
      opId(name, layer),
      WorkflowIdentity(1),
      ExecutionIdentity(1),
      OpExecWithClassName("unused"),
      pythonEnvironment = environment
    )

  private def in(
      environment: BoundEnvironment,
      requested: PythonEnvironmentRef.Requested = PythonEnvironmentRef.Default
  ): PythonEnvironmentRef =
    PythonEnvironmentRef.Bound(environment, requested)

  /** A plan of `operators`, each feeding the next. */
  private def chain(operators: PhysicalOp*): PhysicalPlan =
    PhysicalPlan(
      operators.toSet,
      operators
        .sliding(2)
        .collect {
          case Seq(from, to) => PhysicalLink(from.id, PortIdentity(), to.id, PortIdentity())
        }
        .toSet
    )

  /** A message of the unit's that an operator's console was told. */
  private case class Told(msgType: ConsoleMessageType, title: String, message: String)

  /**
    * The consoles of a run that no engine is behind, and the service that tells them what
    * becomes of the environments of the run's plan on `environments`.
    */
  private final class Run(
      plan: PhysicalPlan,
      val environments: FakeEnvironments,
      reminderInterval: FiniteDuration = 1.hour,
      unitNodes: Option[UnitNodes] = None,
      askNode: (Address, BoundEnvironment) => CompletableFuture[Any] = (node, _) =>
        CompletableFuture.failedFuture(new AssertionError(s"$node was asked"))
  ) {
    val awaited = new AtomicBoolean(true)
    private val told = new CopyOnWriteArrayList[(String, Told)]()
    private val client = new AmberClient(
      system,
      new WorkflowContext(),
      PhysicalPlan(Set.empty, Set.empty),
      CoordinatorConfig(None, None, None, None),
      _ => ()
    ) {
      override def registerCallback[T](callback: T => Unit)(implicit ct: ClassTag[T]): Disposable =
        Disposable.empty()
    }
    private val console = new ExecutionConsoleService(
      client,
      new ExecutionStateStore(),
      new WebsocketInput()
    ) {
      override def addUnitMessage(
          operatorId: String,
          msgType: ConsoleMessageType,
          title: String,
          message: String
      ): Unit = told.add(operatorId -> Told(msgType, title, message))
    }
    val service = new ExecutionEnvironmentService(
      plan,
      console,
      environments,
      () => awaited.get(),
      reminderInterval,
      () => unitNodes,
      askNode
    )

    /** The operators whose consoles were told anything. */
    def operatorsTold: Set[String] = told.asScala.map(_._1).toSet

    /** What `operator`'s console was told, in order. */
    def toldTo(operator: String): Seq[Told] =
      told.asScala.collect { case (`operator`, message) => message }.toList

    def titlesTo(operator: String): Seq[String] = toldTo(operator).map(_.title)

    def close(): Unit = {
      console.unsubscribeAll()
      client.shutdown()
    }
  }

  /** Runs `body` on a run of `plan`, on a unit whose environments hold `held`. */
  private def withRun(
      plan: PhysicalPlan,
      held: Seq[BoundEnvironment] = Seq.empty,
      reminderInterval: FiniteDuration = 1.hour
  )(body: Run => Any): Unit = {
    val environments = new FakeEnvironments()
    held.foreach(environments.hold)
    val run = new Run(plan, environments, reminderInterval)
    try body(run)
    finally run.close()
  }

  /** The prepare of `environment` on `run`'s unit, once it was asked for. */
  private def preparing(run: Run, environment: BoundEnvironment) =
    eventually(run.environments.preparing(environment).getOrElse(fail(s"${environment.title}?")))

  private def await(prepared: CompletableFuture[Unit]): Unit = prepared.get(30, TimeUnit.SECONDS)

  private def failureOf(prepared: CompletableFuture[Unit]): Throwable =
    intercept[ExecutionException](await(prepared)).getCause

  // ----- which environments a plan needs -----

  "ExecutionEnvironmentService.environmentsOf" should
    "name each environment version once, with the operators that run in it, as the plan reaches them" in {
    val plan = chain(
      operator("scan"),
      operator("udf-b", in(charts)),
      operator("udf-a", in(nlp)),
      operator("udf-c", in(charts)),
      // Two layers of one operator are one operator to its console.
      operator("udf-d", in(nlp), layer = "first"),
      operator("udf-d", in(nlp), layer = "second"),
      // Bound to the same version, whatever it asked for.
      operator("udf-e", in(nlp, PythonEnvironmentRef.Requested(Some(12), Some("hugging-face"))))
    )

    ExecutionEnvironmentService.environmentsOf(plan) shouldBe Seq(
      charts -> Seq(OperatorIdentity("udf-b"), OperatorIdentity("udf-c")),
      nlp -> Seq(OperatorIdentity("udf-a"), OperatorIdentity("udf-d"), OperatorIdentity("udf-e"))
    )
  }

  it should "name none for a plan whose operators run no Python" in {
    ExecutionEnvironmentService.environmentsOf(chain(operator("scan"), operator("limit"))) shouldBe
      empty
  }

  // ----- what the consoles are told -----

  "ExecutionEnvironmentService" should "have nothing to prepare for a plan that runs no Python" in {
    withRun(chain(operator("scan"))) { run =>
      val prepared = run.service.prepare()

      // Ready where it is asked, with nothing asked of the unit.
      prepared.isDone shouldBe true
      await(prepared)
      run.environments.prepared shouldBe empty
      run.operatorsTold shouldBe empty
    }
  }

  it should "say nothing of an environment whose builds are on the unit already, and ask for each environment once" in {
    withRun(chain(operator("scan"), operator("udf-a", in(nlp)), operator("udf-b", in(nlp)))) {
      run =>
        await(run.service.prepare())

        run.environments.prepared.map(_.environment) shouldBe Seq(nlp)
        run.operatorsTold shouldBe empty
    }
  }

  it should "tell each operator of an environment that the run waits for its builds to be made, then fetched, then that it is ready" in {
    val plan = chain(operator("scan"), operator("udf-a", in(nlp)), operator("udf-b", in(nlp)))
    withRun(plan, held = Seq(nlp)) { run =>
      val prepared = run.service.prepare()
      val making = preparing(run, nlp)

      // Asked for off the run's way: prepare returned, and the run is not ready.
      prepared.isDone shouldBe false
      making.waits(Building)
      making.waits(Fetching(Some(340123456L)))
      making.done(Fetched(340123456L, 12.34))
      await(prepared)

      Seq("udf-a", "udf-b").foreach { udf =>
        run.toldTo(udf) shouldBe Seq(
          Told(ConsoleMessageType.PRINT, "Waiting for nlp, version 3 to be built", ""),
          Told(ConsoleMessageType.PRINT, "Fetching nlp, version 3 (340.1 MB)", ""),
          Told(
            ConsoleMessageType.PRINT,
            "nlp, version 3 is ready (12.3 s)",
            "Its builds, 340.1 MB, were fetched to this computing unit."
          )
        )
      }
      // An operator that runs no Python is told nothing.
      run.operatorsTold shouldBe Set("udf-a", "udf-b")
    }
  }

  it should "say no size for builds whose size is not known yet, and none for builds another run fetched" in {
    withRun(chain(operator("udf", in(nlp))), held = Seq(nlp)) { run =>
      val prepared = run.service.prepare()
      val making = preparing(run, nlp)

      making.waits(Fetching(None))
      making.done(Fetched(0L, 2.0))
      await(prepared)

      run.toldTo("udf").map(told => (told.title, told.message)) shouldBe Seq(
        ("Fetching nlp, version 3", ""),
        (
          "nlp, version 3 is ready (2.0 s)",
          "Another run fetched its builds to this computing unit."
        )
      )
    }
  }

  it should "be ready only once every environment of its plan is" in {
    withRun(chain(operator("plot", in(charts)), operator("train", in(nlp))), Seq(nlp, charts)) {
      run =>
        val prepared = run.service.prepare()

        // One environment is ready while the other is not: the run is not.
        preparing(run, charts).done(Present)
        a[TimeoutException] should be thrownBy prepared.get(300, TimeUnit.MILLISECONDS)
        preparing(run, nlp).done(Present)
        await(prepared)
    }
  }

  it should "remind the operators of a long wait, until it ends" in {
    withRun(chain(operator("udf", in(nlp))), Seq(nlp), reminderInterval = 50.millis) { run =>
      val prepared = run.service.prepare()

      eventually(run.titlesTo("udf").size should be >= 2)
      run.titlesTo("udf").foreach { reminder =>
        reminder should fullyMatch regex """Still waiting for nlp, version 3 \(\d+ s\)"""
      }
      preparing(run, nlp).done(Fetched(1000L, 0.5))
      await(prepared)

      // Once it is ready, the reminders end.
      eventually(run.titlesTo("udf").last shouldBe "nlp, version 3 is ready (0.5 s)")
      Thread.sleep(150)
      val told = run.titlesTo("udf").size
      Thread.sleep(250)
      run.titlesTo("udf") should have size told
    }
  }

  it should "tell a run that is no longer awaited nothing more, while its environment is made ready" in {
    withRun(chain(operator("udf", in(nlp))), Seq(nlp), reminderInterval = 50.millis) { run =>
      val prepared = run.service.prepare()
      val making = preparing(run, nlp)
      making.waits(Building)

      // Killed, say: from here on its consoles are left alone, reminders included.
      run.awaited.set(false)
      Thread.sleep(150)
      val toldUntilThen = run.titlesTo("udf")
      making.waits(Fetching(Some(1000L)))
      Thread.sleep(150)
      making.done(Fetched(1000L, 1.0))
      await(prepared)

      run.titlesTo("udf") shouldBe toldUntilThen
      toldUntilThen should contain("Waiting for nlp, version 3 to be built")
    }
  }

  // ----- an environment that cannot be made ready -----

  it should "fail with the environment that cannot be made ready, its operators, and why" in {
    val plan = chain(operator("udf-first", in(nlp)), operator("udf-second", in(nlp)))
    withRun(plan, Seq(nlp)) { run =>
      val prepared = run.service.prepare()
      val making = preparing(run, nlp)
      making.waits(Building)
      making.fails("nlp, version 3 could not be built: Because nosuchpackage was not found.")

      val failure = failureOf(prepared)

      failure shouldBe an[EnvironmentNotReady]
      val notReady = failure.asInstanceOf[EnvironmentNotReady]
      notReady.environment shouldBe nlp
      notReady.operators shouldBe Seq(OperatorIdentity("udf-first"), OperatorIdentity("udf-second"))
      notReady.getMessage shouldBe
        "nlp, version 3 could not be built: Because nosuchpackage was not found."
      // The failure is the run's to report: the consoles are told nothing of it.
      run.titlesTo("udf-first") shouldBe Seq("Waiting for nlp, version 3 to be built")
    }
  }

  it should "fail as soon as one environment cannot be made ready, while another is made ready to its end" in {
    withRun(chain(operator("plot", in(charts)), operator("train", in(nlp))), Seq(nlp, charts)) {
      run =>
        val prepared = run.service.prepare()
        val fetchingCharts = preparing(run, charts)
        fetchingCharts.waits(Fetching(None))

        preparing(run, nlp).fails("nlp, version 3 was not built within 60 minutes.")

        val notReady = failureOf(prepared).asInstanceOf[EnvironmentNotReady]
        notReady.environment shouldBe nlp
        notReady.operators shouldBe Seq(OperatorIdentity("train"))
        // The other is still being fetched, to its end: the next run finds it.
        fetchingCharts.done(Fetched(2000L, 3.0))
        eventually(run.titlesTo("plot") should have size 2)
        run.titlesTo("plot").last shouldBe "charts, version 1 is ready (3.0 s)"
    }
  }

  // ----- on a unit with worker nodes -----

  private def node(host: String): Address = Address("pekko", "Amber", host, 2552)

  private val master = node("master")
  private val worker1 = node("10.0.0.11")
  private val worker2 = node("10.0.0.12")

  /** A master and two worker nodes, the second with a GPU. */
  private val unit = UnitNodes(
    master,
    Seq(master, worker1, worker2),
    Map(master -> Set("master"), worker1 -> Set("worker"), worker2 -> Set("worker", "gpu"))
  )

  /** The other nodes of a unit, as a spec answers for them, and what each was asked. */
  private final class OtherNodes {
    private val answers =
      new java.util.concurrent.ConcurrentHashMap[Address, CompletableFuture[Any]]()
    val asked = new CopyOnWriteArrayList[(Address, BoundEnvironment)]()

    /** What `node` answers each ask: an answer the spec gives it. */
    def answer(node: Address): CompletableFuture[Any] =
      answers.computeIfAbsent(node, _ => new CompletableFuture[Any]())

    def ask(node: Address, environment: BoundEnvironment): CompletableFuture[Any] = {
      asked.add(node -> environment)
      answer(node)
    }

    def askedFor(environment: BoundEnvironment): Set[Address] =
      asked.asScala.collect { case (node, `environment`) => node }.toSet
  }

  private def withUnitRun(plan: PhysicalPlan, held: Seq[BoundEnvironment] = Seq.empty)(
      body: (Run, OtherNodes) => Any
  ): Unit = {
    val environments = new FakeEnvironments()
    held.foreach(environments.hold)
    val others = new OtherNodes
    val run = new Run(plan, environments, 1.hour, Some(unit), others.ask)
    try body(run, others)
    finally run.close()
  }

  it should "make an environment ready on every node that may run its operators' workers, and say which node fetched builds" in {
    withUnitRun(chain(operator("udf", in(nlp)))) { (run, others) =>
      val prepared = run.service.prepare()

      eventually(others.askedFor(nlp) shouldBe Set(worker1, worker2))
      // Here too: the master's builds were here already.
      run.environments.preparing(nlp) should not be empty
      prepared.isDone shouldBe false
      others.answer(worker1).complete(EnvironmentAgent.Prepared("unit-7-worker-1", 2500000L, 2.5))
      prepared.isDone shouldBe false
      others.answer(worker2).complete(EnvironmentAgent.Prepared("unit-7-worker-2", 0L, 0))

      await(prepared)
      // Only the node that fetched builds is spoken of.
      run.toldTo("udf") shouldBe Seq(
        Told(
          ConsoleMessageType.PRINT,
          "nlp, version 3 is ready on unit-7-worker-1 (2.5 s)",
          "Its builds, 2.5 MB, were fetched to that node."
        )
      )
    }
  }

  it should "make an environment ready only on the nodes its operators prefer" in {
    val plan = chain(
      operator("train", in(nlp)).withLocationPreference(Some(OnRole("gpu"))),
      operator("plot", in(charts)).withLocationPreference(Some(PreferCoordinator))
    )
    withUnitRun(plan) { (run, others) =>
      val prepared = run.service.prepare()
      others.answer(worker2).complete(EnvironmentAgent.Prepared("unit-7-worker-2", 0L, 0))

      await(prepared)
      // The GPU node alone, for the operator that runs on GPU nodes: not here.
      others.askedFor(nlp) shouldBe Set(worker2)
      run.environments.preparing(nlp) shouldBe empty
      // Here alone, for the operator that runs where the coordinator is.
      others.askedFor(charts) shouldBe empty
      run.environments.preparing(charts) should not be empty
    }
  }

  it should "fail with the environment, its operators, and the node's reason when a node cannot make it ready" in {
    withUnitRun(chain(operator("udf", in(nlp)))) { (run, others) =>
      val prepared = run.service.prepare()
      others.answer(worker2).complete(EnvironmentAgent.Prepared("unit-7-worker-2", 0L, 0))
      others
        .answer(worker1)
        .complete(
          EnvironmentAgent.NotPrepared(
            "unit-7-worker-1",
            "nlp, version 3 could not be fetched: the disk is full."
          )
        )

      val notReady = failureOf(prepared).asInstanceOf[EnvironmentNotReady]
      notReady.environment shouldBe nlp
      notReady.operators shouldBe Seq(OperatorIdentity("udf"))
      notReady.getMessage shouldBe
        "On unit-7-worker-1: nlp, version 3 could not be fetched: the disk is full."
    }
  }

  it should "fail when a node does not answer whether it has an environment" in {
    withUnitRun(chain(operator("udf", in(nlp)))) { (run, others) =>
      val prepared = run.service.prepare()
      others.answer(worker2).complete(EnvironmentAgent.Prepared("unit-7-worker-2", 0L, 0))
      others.answer(worker1).completeExceptionally(new AskTimeoutException("Ask timed out"))

      val notReady = failureOf(prepared).asInstanceOf[EnvironmentNotReady]
      notReady.environment shouldBe nlp
      notReady.getMessage shouldBe
        "The node at 10.0.0.11 did not say whether it has nlp, version 3: Ask timed out"
    }
  }
}
