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

package org.apache.texera.amber.engine.e2e

import org.apache.pekko.actor.{ActorSystem, Props}
import org.apache.pekko.testkit.TestKit
import org.apache.texera.amber.clustering.SingleNodeListener
import org.apache.texera.amber.core.storage.{DocumentFactory, VFSURIFactory}
import org.apache.texera.amber.core.tuple.{Attribute, AttributeType, Tuple}
import org.apache.texera.amber.core.workflow.EnvironmentBuildManifest.Failed
import org.apache.texera.amber.core.workflow.{
  BoundEnvironment,
  EnvironmentBuild,
  EnvironmentBuildManifest,
  GlobalPortIdentity,
  PhysicalPlanCodec,
  PortIdentity,
  PythonEnvironmentRef
}
import org.apache.texera.amber.engine.architecture.pythonworker.environment.{
  MountedEnvironments,
  PythonEnvironments
}
import org.apache.texera.amber.engine.architecture.rpc.controlcommands.ConsoleMessage
import org.apache.texera.amber.engine.architecture.rpc.controlreturns.WorkflowAggregatedState
import org.apache.texera.amber.engine.architecture.rpc.controlreturns.WorkflowAggregatedState.{
  COMPLETED,
  FAILED,
  KILLED,
  READY,
  RUNNING,
  TERMINATED
}
import org.apache.texera.amber.engine.common.AmberRuntime
import org.apache.texera.amber.engine.common.client.AmberClient
import org.apache.texera.amber.engine.common.executionruntimestate.ExecutionMetadataStore
import org.apache.texera.amber.engine.e2e.TestUtils.{
  fixtureBindings,
  fixtureUnitMountRoot,
  readMaterializedResults,
  workflowContext
}
import org.apache.texera.amber.operator.TestOperators
import org.apache.texera.amber.operator.source.scan.text.TextInputSourceOpDesc
import org.apache.texera.amber.operator.udf.python.PythonUDFOpDescV2
import org.apache.texera.amber.tags.IntegrationTest
import org.apache.texera.common.compiler.CompileFor
import org.apache.texera.common.compiler.model.{LogicalLink, LogicalPlanPojo}
import org.apache.texera.common.config.PythonUtils
import org.apache.texera.web.service.{
  ExecutionConsoleService,
  ExecutionResultService,
  WorkflowExecutionService
}
import org.apache.texera.web.storage.{ExecutionStateStore, WorkflowStateStore}
import org.scalatest.BeforeAndAfterAll
import org.scalatest.concurrent.Eventually
import org.scalatest.flatspec.AnyFlatSpecLike
import org.scalatest.matchers.should.Matchers
import org.scalatest.time.{Millis, Minutes, Span}

import java.net.URI
import java.nio.charset.StandardCharsets
import java.nio.file.{Files, Path, Paths}
import java.util.Comparator
import java.util.concurrent.{CopyOnWriteArrayList, Executors, TimeUnit}
import scala.collection.mutable
import scala.concurrent.duration.DurationInt
import scala.jdk.CollectionConverters.CollectionHasAsScala
import scala.util.Using

/**
  * Runs whose Python UDF runs in an environment version, on what a computing unit outside its
  * image runs them with: its one Python, which its workers run for every version
  * (environments.unit.python = "local"). Each run is set up and started as a unit starts one,
  * from its plan saved and read back; only the engine is of this suite's actor system. How a unit
  * in its image finds the builds of a version in the folder it mounts, and its workers run
  * them, is `MountedEnvironmentsSpec`'s and `PythonWorkflowWorkerSpec`'s; that real builds run
  * is the end-to-end checks'.
  *
  * What the suite's runs wrote to the lake is cleared after it.
  *
  * Tagged @IntegrationTest because it spawns Python workers; routed to the `amber-integration`
  * CI job.
  */
@IntegrationTest
class PythonEnvironmentIntegrationSpec
    extends TestKit(ActorSystem("PythonEnvironmentIntegrationSpec", AmberRuntime.pekkoConfig))
    with AnyFlatSpecLike
    with Matchers
    with Eventually
    with BeforeAndAfterAll {

  // 1 to 8 are the other e2e and integration specs'.
  private val specId = 9

  // A Python worker's start takes seconds.
  private val patience = timeout(Span(5, Minutes))

  /** Where the unit of the run that runs builds has them: removed after the suite. */
  private val root: Path = Files.createTempDirectory("python-environment-integration-spec")
  private val threads = Executors.newCachedThreadPool()

  /** What the runs below write to the lake: their results. Their record writes nothing. */
  private val written = mutable.Set.empty[URI]

  override def beforeAll(): Unit = {
    system.actorOf(Props[SingleNodeListener](), "cluster-info")
    // as in the other e2e specs: load the JDBC driver explicitly, which CI occasionally misses
    Class.forName("org.postgresql.Driver")
  }

  override def afterAll(): Unit =
    try {
      threads.shutdownNow()
      written
        .filter(DocumentFactory.documentExists)
        .foreach(uri => DocumentFactory.openDocument(uri)._1.clear())
      Using.resource(Files.walk(root)) { paths =>
        paths.sorted(Comparator.reverseOrder[Path]()).forEach(path => Files.delete(path))
      }
    } finally TestKit.shutdownActorSystem(system)

  /** Where the unit's one Python is installed, as it says itself. */
  private lazy val unitPrefix: Path = {
    val process = new ProcessBuilder(
      PythonUtils.getPythonExecutable,
      "-c",
      "import sys; print(sys.prefix)"
    ).redirectErrorStream(true).start()
    val said = new String(process.getInputStream.readAllBytes(), StandardCharsets.UTF_8).trim
    process.waitFor(1, TimeUnit.MINUTES) shouldBe true
    Paths.get(said).toRealPath()
  }

  /**
    * A run of one line of text through a Python UDF for which its user picked environment
    * `picked`, bound by `bindings`, on a unit whose environments are `environments`. The UDF adds,
    * to the line, where the Python it runs in is installed.
    */
  private final class Run(
      picked: Int,
      environments: PythonEnvironments = PythonEnvironments.forThisUnit,
      bindings: CompileFor.Run = fixtureBindings
  ) {
    private val text = new TextInputSourceOpDesc()
    text.setOperatorId("lines")
    text.textInput = "one line"
    private val udf = new PythonUDFOpDescV2()
    udf.setOperatorId("udf")
    udf.environment = picked
    udf.retainInputColumns = true
    udf.outputColumns = List(new Attribute("prefix", AttributeType.STRING))
    udf.code = """from pytexera import *
        |import sys
        |
        |class ProcessTupleOperator(UDFOperatorV2):
        |    @overrides
        |    def process_tuple(self, tuple_: Tuple, port: int) -> Iterator[Optional[TupleLike]]:
        |        tuple_["prefix"] = sys.prefix
        |        yield tuple_
        |""".stripMargin

    /** The UDF, as the run's errors and consoles name it. */
    val udfId: String = udf.operatorIdentifier.id

    private val planText = TestUtils.planText(
      workflowContext(specId),
      LogicalPlanPojo(
        List(text, udf),
        List(
          LogicalLink(
            text.operatorIdentifier,
            PortIdentity(),
            udf.operatorIdentifier,
            PortIdentity()
          )
        ),
        List(),
        List()
      ),
      bindings
    )
    private val executionPlan = PhysicalPlanCodec.decode(PhysicalPlanCodec.fromJson(planText))
    private val context = executionPlan.context
    written ++= executionPlan.plan.operators.flatMap(op =>
      op.outputPorts.keys.flatMap { port =>
        val base = VFSURIFactory.createPortBaseURI(
          context.workflowId,
          context.executionId,
          GlobalPortIdentity(op.id, port),
          context.warehouse
        )
        Seq(VFSURIFactory.resultURI(base), VFSURIFactory.stateURI(base))
      }
    )

    /** What the plan, read back as the unit reads it, binds the UDF to. */
    val boundTo: PythonEnvironmentRef = executionPlan.plan.operators
      .find(_.id.logicalOpId == udf.operatorIdentifier)
      .map(_.pythonEnvironment)
      .getOrElse(fail("the plan has no UDF"))

    /** What the engine failed with, if it did. */
    val errors = new CopyOnWriteArrayList[Throwable]()

    /** Every state the run was in, in order. */
    val states = new CopyOnWriteArrayList[WorkflowAggregatedState]()

    private val store = new ExecutionStateStore()
    store.metadataStore.updateState(_.withExecutionId(context.executionId))
    private val watchingStates =
      store.metadataStore.getStateObservable.subscribe { metadata: ExecutionMetadataStore =>
        if (states.isEmpty || states.get(states.size - 1) != metadata.state) {
          states.add(metadata.state)
        }
      }
    private val resultService =
      new ExecutionResultService(context.workflowId, new WorkflowStateStore())

    // What fails in the engine ends the run FAILED, as a unit records it.
    private def failed(error: Throwable): Unit = {
      errors.add(error)
      store.transitionTo(FAILED)
    }

    private val service = new WorkflowExecutionService(
      context,
      resultService,
      store,
      failed,
      Some(fixtureUnitMountRoot),
      environments,
      createAmberRuntime = new AmberClient(system, _, _, _, _)
    )

    /**
      * Starts the run, in the namespace of its execution, which is made first as the Dashboard
      * service makes it, and answers what it ended as.
      */
    def end(): ExecutionMetadataStore = {
      TestUtils.makeExecutionNamespace(context.executionId.id, context.warehouse)
      service.startPlan(executionPlan, startedBy = specId) shouldBe None
      eventually(patience, interval(Span(200, Millis))) {
        Set(COMPLETED, FAILED, KILLED, TERMINATED) should contain(
          store.metadataStore.getState.state
        )
      }
      store.metadataStore.getState
    }

    /** What the unit told the UDF's console. */
    def told: Seq[ConsoleMessage] =
      store.consoleStore.getState.operatorConsole
        .get(udfId)
        .toSeq
        .flatMap(_.consoleMessages)
        .filter(_.source == ExecutionConsoleService.ComputingUnitSource)

    /** The tuples the UDF gave. */
    def results: List[Tuple] =
      readMaterializedResults(store.resultUris, Seq(udf.operatorIdentifier), _.get().toList)(
        udf.operatorIdentifier
      )

    def close(): Unit = {
      watchingStates.dispose()
      service.unsubscribeAll()
      resultService.unsubscribeAll()
    }
  }

  private def withRun(run: => Run)(body: Run => Unit): Unit = {
    val made = run
    try body(made)
    finally made.close()
  }

  "A run whose UDF runs in an environment version" should
    "run the UDF to its end in the unit's one Python, outside a unit's image" in {
    val picked = PythonEnvironmentRef.Requested(picked = Some(21))
    withRun(new Run(picked = 21)) { run =>
      val ended = run.end()

      withClue(s"${ended.fatalErrors} ${run.errors}: ")(ended.state shouldBe COMPLETED)
      run.errors shouldBe empty
      // The plan the unit read binds it to a version and its builds.
      run.boundTo shouldBe
        PythonEnvironmentRef.Bound(TestOperators.fixtureEnvironment(picked), picked)
      val results = run.results
      results.map(_.getField[String]("line")) shouldBe List("one line")
      results.map(tuple => Paths.get(tuple.getField[String]("prefix")).toRealPath()) shouldBe
        List(unitPrefix)
      run.states.asScala.dropWhile(_ != READY) shouldBe Seq(READY, RUNNING, COMPLETED)
      // The unit has every version's Python: there is nothing to say of any.
      run.told shouldBe empty
    }
  }

  it should "fail before its engine starts when a build of its version failed after its plan was made, in the builder's words" in {
    val build = EnvironmentBuild("e" * 64, "22/1/cpu-x86_64-eeeeeeeeeeee")
    val broken = BoundEnvironment("broken", 22, 1, Seq(build))
    val why = "Because nosuchpackage was not found in the package registry, it cannot be built."
    // The manager wrote what came of the build after the plan named it, as not yet made: beside
    // the build's place, in the folder the unit mounts.
    val said = root.resolve(EnvironmentBuildManifest.fileOf(build.place))
    Files.createDirectories(said.getParent)
    Files.write(
      said,
      EnvironmentBuildManifest.toJson(Failed(why)).getBytes(StandardCharsets.UTF_8)
    )
    val unit = new MountedEnvironments(root, threads, 1.minute)
    val bindings = fixtureBindings.copy(environments = _ => broken)

    withRun(new Run(picked = 22, unit, bindings)) { run =>
      val ended = run.end()

      ended.state shouldBe FAILED
      // No worker started, and nothing failed in the engine.
      run.states.asScala.dropWhile(_ != READY) shouldBe Seq(READY, FAILED)
      run.errors shouldBe empty
      ended.fatalErrors.map(error => (error.operatorId, error.message)) shouldBe
        Seq((run.udfId, s"broken, version 1 could not be built: $why"))
      // That it failed is the run's error, said once.
      run.told shouldBe empty
    }
  }
}
