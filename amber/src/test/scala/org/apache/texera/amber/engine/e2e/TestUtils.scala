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

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.node.ObjectNode
import com.twitter.util.{Await, Duration, Promise, Return, Throw, Try}
import org.apache.pekko.actor.ActorSystem
import org.apache.texera.amber.core.executor.OpExecInitInfo
import org.apache.texera.amber.core.state.StateReferencing
import org.apache.texera.amber.core.storage.{
  DocumentFactory,
  ExecutionNamespace,
  ExecutionTables,
  IcebergCatalogInstance,
  VFSURIFactory
}
import org.apache.texera.amber.core.storage.model.VirtualDocument
import org.apache.texera.amber.core.tuple.Tuple
import org.apache.texera.amber.core.virtualidentity.{
  ExecutionIdentity,
  OperatorIdentity,
  WorkflowIdentity
}
import org.apache.texera.amber.core.workflow.{
  ExecutionPlan,
  GlobalPortIdentity,
  PhysicalOp,
  PhysicalPlan,
  PhysicalPlanCodec,
  PortIdentity,
  ReplaySource,
  WorkflowContext,
  WorkflowSettings
}
import org.apache.texera.amber.engine.architecture.coordinator.{
  CoordinatorConfig,
  ExecutionStateUpdate,
  FatalError,
  OperatorPortResultUriAvailable,
  Workflow
}
import org.apache.texera.amber.engine.architecture.rpc.controlcommands.{
  EmptyRequest,
  UpdateExecutorRequest,
  WorkflowReconfigureRequest
}
import org.apache.texera.amber.engine.architecture.rpc.controlreturns.WorkflowAggregatedState
import org.apache.texera.amber.engine.architecture.rpc.controlreturns.WorkflowAggregatedState.{
  COMPLETED,
  PAUSED
}
import org.apache.texera.amber.engine.common.client.AmberClient
import org.apache.texera.amber.operator.{FixtureInputs, LogicalOp, TestOperators}
import org.apache.texera.amber.util.IcebergUtil
import org.apache.texera.amber.util.JSONUtils.objectMapper
import org.apache.texera.common.compiler.model.LogicalPlanPojo
import org.apache.texera.web.service.WorkflowExecutionService
import org.apache.texera.web.service.execution.FixtureCompilingService
import org.apache.texera.web.storage.ResultUris
import org.apache.texera.common.compiler.model.LogicalLink
import org.apache.texera.common.compiler.workflow.{ExecutionMode => SettingsMode}
import org.apache.texera.common.compiler.{
  CompileFor,
  CompileSettings,
  PlanToRun,
  WorkflowCompiler,
  WorkflowOf
}
import org.scalatest.Assertions

import java.net.URI

object TestUtils {

  /**
    * A WorkflowContext whose workflow- and execution-id are both `id`. Each e2e
    * suite passes a distinct id so its results land in a disjoint storage
    * keyspace (`vfs:///wid/{id}/eid/{id}/...`), letting the suites run
    * concurrently without colliding on the shared Iceberg catalog.
    */
  def workflowContext(
      id: Int,
      workflowSettings: WorkflowSettings = WorkflowSettings()
  ): WorkflowContext =
    new WorkflowContext(
      workflowId = WorkflowIdentity(id.toLong),
      executionId = ExecutionIdentity(id.toLong),
      workflowSettings = workflowSettings
    )

  /**
    * Makes the namespace of execution `eid` in `warehouse` (None: the shared warehouse), as the
    * Dashboard service makes it when it creates the execution: a run's engine, its record and
    * its Python workers write their tables there, and make no namespace. Making it again does
    * nothing.
    */
  def makeExecutionNamespace(eid: Long, warehouse: Option[String] = None): Unit =
    IcebergUtil.createNamespace(
      IcebergCatalogInstance.getInstance(warehouse),
      ExecutionNamespace.of(eid)
    )

  /**
    * Drops the namespace of execution `eid` in `warehouse`, with every table in it, as deleting
    * the execution does. One that is not there is left as it is.
    */
  def dropExecutionNamespace(eid: Long, warehouse: Option[String] = None): Unit =
    ExecutionTables.dropNamespace(eid, warehouse)

  /**
    * What a plan compiled in a spec is bound to: its scan sources read fixture files, kept on
    * the local disk, as a run reads a dataset's files kept in the object store; its File Listers
    * list the fixture dataset version, whose files are kept there too; a UDF's datasets and
    * models are the fixture versions; the site's settings are the defaults; and each operator
    * that runs Python is bound to a fixture environment version, which a spec's unit, running
    * Python locally, runs in its one Python. A plan made names each fixture file by its
    * place in the fixture's folder, which stands for the unit's ([[readingFixtureFiles]]).
    */
  val fixtureBindings: CompileFor.Run = CompileFor.Run(
    files = TestOperators.fixtureFileResolver,
    settings = CompileSettings.Default,
    locator = FixtureInputs.locator,
    lister = FixtureInputs.lister,
    repositories = TestOperators.fixtureRepositoryResolver,
    environments = TestOperators.fixtureEnvironment(_)
  )

  /** The compiling service of a spec that binds its plans to the fixtures. */
  def fixtureCompiling: FixtureCompilingService = new FixtureCompilingService()

  /**
    * `config`, the configuration of a run's coordinator, for a spec whose plan is bound to the
    * fixtures: its workers read files in the fixture's folder, where the fixture locator says
    * they are, as a computing unit's read them in the unit's folder of the file space.
    */
  def readingFixtureFiles(
      config: CoordinatorConfig = CoordinatorConfig.default
  ): CoordinatorConfig =
    config.copy(inputFolder = Some(FixtureInputs.unitFolder))

  /** `plan` as a request to change a paused operator sends the workflow the execution ran. */
  def sentPlan(plan: LogicalPlanPojo): JsonNode = objectMapper.readTree(plan.toJson)

  /**
    * The workflow whose plan is `plan` ([[WorkflowOf.ofPlan]]), with `settings`, as a request to
    * create an execution sends it: the document of its room.
    *
    * @param versions the versions the paths the plan's operators hold are in, by the path of each
    */
  def sentWorkflow(
      plan: LogicalPlanPojo,
      settings: WorkflowSettings = WorkflowSettings(),
      versions: Map[String, (Int, Int)] = WorkflowOf.versions
  ): ObjectNode = {
    val workflow = WorkflowOf.ofPlan(plan, versions)
    workflow.getSettings
      .dataTransferBatchSize(settings.dataTransferBatchSize)
      .executionMode(SettingsMode.valueOf(settings.executionMode.name))
    WorkflowOf.json(workflow)
  }

  /** `operator` as a request to change a paused operator sends it. */
  def sentOperator(operator: LogicalOp): JsonNode =
    StateReferencing.restoreReferences(objectMapper.valueToTree[ObjectNode](operator))

  /**
    * The plan of `logicalPlan` made to run under `context`, as the Dashboard service answers an
    * execution's: compiled as the compiling service compiles it (`PlanToRun.make`), then the
    * context's cost hints, the replay and the replay log added.
    */
  def planText(
      context: WorkflowContext,
      logicalPlan: LogicalPlanPojo,
      bindings: CompileFor.Run = fixtureBindings,
      replay: Option[ReplaySource] = None,
      replayLog: Option[URI] = None
  ): String = {
    val made = PhysicalPlanCodec.decode(
      PhysicalPlanCodec.fromJson(PlanToRun.make(context, bindings, logicalPlan))
    )
    made.context.costHints = context.costHints
    PhysicalPlanCodec.toJson(
      PhysicalPlanCodec.encode(ExecutionPlan(made.context, made.plan, replay, replayLog))
    )
  }

  /**
    * The workflow of `operators` and `links`, made to run under `context` as a run's is: its plan
    * made and saved as text ([[planText]]), and the engine's plan read back from that as
    * the fixture unit runs it (`WorkflowExecutionService.mountedUnder`), so a spec runs what a
    * run would. `context` takes the settings and cost hints saved with the plan, the ports whose
    * results are stored among them.
    *
    * @param fromPlanText false to keep the plan as the compile made it, never saved. Only for
    *                     comparing a run of that plan with a run of the plan read back.
    */
  def buildWorkflow(
      operators: List[LogicalOp],
      links: List[LogicalLink],
      context: WorkflowContext,
      fromPlanText: Boolean = true
  ): Workflow = {
    val logicalPlan = LogicalPlanPojo(operators, links, List(), List())
    if (fromPlanText) {
      val readBack =
        PhysicalPlanCodec.decode(PhysicalPlanCodec.fromJson(planText(context, logicalPlan)))
      context.workflowSettings = readBack.context.workflowSettings
      context.costHints = readBack.context.costHints
      Workflow(
        context,
        WorkflowExecutionService.mountedUnder(readBack.plan, Some(FixtureInputs.unitFolder))
      )
    } else {
      // The compile PlanToRun.make makes a run's plan with, not saved: for a run, so an error
      // throws rather than leaving no physical plan.
      val result = new WorkflowCompiler(context, fixtureBindings).compile(logicalPlan)
      context.workflowSettings = context.workflowSettings.copy(
        outputPortsNeedingStorage = result.outputPortsNeedingStorage
      )
      Workflow(context, result.physicalPlan.get)
    }
  }

  /**
    * Fails unless `saved` is `compiled` read back from its saved form: every operator of `saved`
    * was read back, none of `compiled` was, and but for that the plans are the same, down to the
    * order the engine finds each operator's ports and each port's links in.
    */
  def assertReadBackFrom(compiled: PhysicalPlan, saved: PhysicalPlan): Unit = {
    def readBack(op: PhysicalOp): Boolean =
      op.propagateSchema == PhysicalPlanCodec.ReadBackSchemaPropagation
    Assertions.assert(
      !compiled.operators.exists(readBack),
      "the compiled plan was read back from a saved plan: it was meant to run as compiled"
    )
    Assertions.assert(
      saved.operators.forall(readBack),
      "the plan to run was not read back from its saved form"
    )
    // the schema functions, the one part of a plan that is not saved, set aside
    def withoutPropagation(plan: PhysicalPlan): PhysicalPlan =
      PhysicalPlan(
        plan.operators.map(_.copy(propagateSchema = PhysicalPlanCodec.ReadBackSchemaPropagation)),
        plan.links
      )
    Assertions.assert(
      withoutPropagation(saved) == withoutPropagation(compiled),
      "the plan read back is not the compiled plan"
    )
    // An Attribute equals one whose name differs only in case; a saved name must not.
    def ports(op: PhysicalOp): List[Any] =
      (op.inputPorts.toList ++ op.outputPorts.toList).map {
        case (id, (_, links, schema)) =>
          (id, links, schema.toOption.map(_.getAttributes.map(a => (a.getName, a.getType))))
      }
    compiled.operators.foreach { op =>
      Assertions.assert(
        ports(saved.getOperator(op.id)) == ports(op),
        s"the ports of operator ${op.id.logicalOpId.id}-${op.id.layerName} differ in their " +
          "order, the order of their links, or the case of a column's name"
      )
    }
  }

  /**
    * Resolve and read each operator's external RESULT document among `resultUris`,
    * applying `extract` to the opened document. Operators with no external
    * RESULT uri (e.g. one whose output wasn't materialized) are omitted. Shared
    * by the e2e specs so the lookup-open-extract block doesn't drift between
    * copies.
    */
  def readMaterializedResults[T](
      resultUris: ResultUris,
      operatorIds: Iterable[OperatorIdentity],
      extract: VirtualDocument[Tuple] => T
  ): Map[OperatorIdentity, T] =
    operatorIds.flatMap { opId =>
      resultUris.of(opId, PortIdentity()).map { uri =>
        opId -> extract(
          DocumentFactory.openDocument(uri)._1.asInstanceOf[VirtualDocument[Tuple]]
        )
      }
    }.toMap

  /**
    * The operators `plan` ends in: those no other operator reads from, whose results a run stores.
    */
  def terminalOperatorIds(plan: PhysicalPlan): List[OperatorIdentity] = {
    val readFrom = plan.links.collect {
      case link if link.fromOpId.logicalOpId != link.toOpId.logicalOpId => link.fromOpId.logicalOpId
    }
    (plan.operators.map(_.id.logicalOpId) -- readFrom).toList
  }

  /**
    * Convenience over `readMaterializedResults` for the common case: read each
    * terminal operator's result of `workflow` as a `List[Tuple]`.
    */
  def readMaterializedResults(
      resultUris: ResultUris,
      workflow: Workflow
  ): Map[OperatorIdentity, List[Tuple]] =
    readMaterializedResults(
      resultUris,
      terminalOperatorIds(workflow.physicalPlan),
      _.get().toList
    )

  /**
    * Run `workflow` to COMPLETED, then read the requested operators' materialized
    * results via `readMaterializedResults`. A FatalError aborts the run and is
    * surfaced as the exception from the completion await. Specs that drive the
    * run differently (e.g. a pause/resume flow) read results directly inside
    * their own completion callback instead. The run's execution has its namespace
    * made first ([[makeExecutionNamespace]]).
    */
  def runWorkflowAndReadResults[T](
      system: ActorSystem,
      workflow: Workflow,
      operatorIds: Iterable[OperatorIdentity],
      extract: VirtualDocument[Tuple] => T,
      completionTimeout: Duration = Duration.fromMinutes(1)
  ): Map[OperatorIdentity, T] = {
    makeExecutionNamespace(workflow.context.executionId.id, workflow.context.warehouse)
    // The Promise carries the result so completing the run and handing back the
    // value are atomic. Every terminal path uses `updateIfEmpty`, so a second
    // event (a late FatalError after COMPLETED, or a repeated state update)
    // can't throw inside a callback and get swallowed -- which would otherwise
    // mask the real failure as a timeout. A read failure inside the COMPLETED
    // callback fails the Promise (via `Try`) instead of hanging, and
    // `shutdown()` runs in a `finally` so a timeout or error can't leak the
    // client's actors.
    val completion = Promise[Map[OperatorIdentity, T]]()
    val client = new AmberClient(
      system,
      workflow.context,
      workflow.physicalPlan,
      readingFixtureFiles(),
      e => completion.updateIfEmpty(Throw(e))
    )
    try {
      client.registerCallback[FatalError](evt => completion.updateIfEmpty(Throw(evt.e)))
      val resultUris = resultUrisOf(client)
      client.registerCallback[ExecutionStateUpdate](evt => {
        if (evt.state == COMPLETED) {
          completion.updateIfEmpty(Try(readMaterializedResults(resultUris, operatorIds, extract)))
        }
      })
      Await.result(client.coordinatorInterface.startWorkflow(EmptyRequest(), ()))
      Await.result(completion, completionTimeout)
    } finally {
      client.shutdown()
    }
  }

  /**
    * Where the results of the run of `client`'s engine are: kept as the engine reports each
    * materialized output port, the way a computing unit keeps those of the run it holds
    * (`ExecutionResultService.attachToExecution`), but driven from a test-owned `AmberClient`.
    * To be called before the run starts: a port reported earlier is not kept.
    */
  def resultUrisOf(client: AmberClient): ResultUris = {
    val resultUris = new ResultUris
    client.registerCallback[OperatorPortResultUriAvailable](evt =>
      resultUris.add(evt.globalPortId, evt.uri)
    )
    resultUris
  }

  /**
    * Convenience over `runWorkflowAndReadResults` for the common case: run
    * `workflow` and read each terminal operator's result as a `List[Tuple]`.
    */
  def runWorkflowAndReadTerminalResults(
      system: ActorSystem,
      workflow: Workflow,
      completionTimeout: Duration = Duration.fromMinutes(1)
  ): Map[OperatorIdentity, List[Tuple]] =
    runWorkflowAndReadResults(
      system,
      workflow,
      terminalOperatorIds(workflow.physicalPlan),
      _.get().toList,
      completionTimeout
    )

  /**
    * The workflow of `operators` and `links` built twice, each under a context `newContext` makes:
    * first with the plan its compile made, never saved, then as every run's is, with that plan
    * saved as text and read back. Fails unless the second plan is the first read back
    * ([[assertReadBackFrom]]), under the same settings.
    */
  def buildCompiledAndFromText(
      operators: List[LogicalOp],
      links: List[LogicalLink],
      newContext: () => WorkflowContext
  ): (Workflow, Workflow) = {
    val compiled = buildWorkflow(operators, links, newContext(), fromPlanText = false)
    val fromText = buildWorkflow(operators, links, newContext())
    assertReadBackFrom(compiled.physicalPlan, fromText.physicalPlan)
    val (compiledSettings, readSettings) =
      (compiled.context.workflowSettings, fromText.context.workflowSettings)
    Assertions.assert(
      readSettings == compiledSettings,
      "the plan read back runs under other settings than the compiled plan"
    )
    Assertions.assert(
      readSettings.outputPortsNeedingStorage.toList ==
        compiledSettings.outputPortsNeedingStorage.toList,
      "the ports whose results are stored are in another order"
    )
    (compiled, fromText)
  }

  /**
    * `runWorkflowAndReadTerminalResults`, as if no run of `workflow`'s execution came before:
    * what an earlier run stored for `workflow`'s output ports is dropped. A port that keeps its
    * storage over a loop's iterations (`reuseStorage`) would otherwise keep it over runs of one
    * execution, too, which production never makes: it gives each run an execution of its own.
    */
  def runAfresh(
      system: ActorSystem,
      workflow: Workflow,
      completionTimeout: Duration = Duration.fromMinutes(1)
  ): Map[OperatorIdentity, List[Tuple]] = {
    for {
      op <- workflow.physicalPlan.operators
      portId <- op.outputPorts.keys
      base = VFSURIFactory.createPortBaseURI(
        workflow.context.workflowId,
        workflow.context.executionId,
        GlobalPortIdentity(op.id, portId),
        workflow.context.warehouse
      )
      uri <- List(VFSURIFactory.resultURI(base), VFSURIFactory.stateURI(base))
      if DocumentFactory.documentExists(uri)
    } DocumentFactory.openDocument(uri)._1.clear()
    runWorkflowAndReadTerminalResults(system, workflow, completionTimeout)
  }

  /**
    * Runs the workflow of `operators` and `links` twice, as `buildCompiledAndFromText` builds
    * it: first from the plan its compile made, then as every run runs, from that plan saved as
    * text and read back. Fails unless the two runs give each terminal operator the same results,
    * as multisets.
    *
    * @return the terminal results of the run from the plan's text
    */
  def runCompiledAndFromText(
      system: ActorSystem,
      operators: List[LogicalOp],
      links: List[LogicalLink],
      newContext: () => WorkflowContext,
      completionTimeout: Duration = Duration.fromMinutes(1)
  ): Map[OperatorIdentity, List[Tuple]] = {
    val (compiled, fromText) = buildCompiledAndFromText(operators, links, newContext)
    val fromCompiled = runAfresh(system, compiled, completionTimeout)
    val fromReadBack = runAfresh(system, fromText, completionTimeout)

    def counted(tuples: List[Tuple]): Map[Tuple, Int] =
      tuples.groupMapReduce(identity)(_ => 1)(_ + _)
    Assertions.assert(fromReadBack.keySet == fromCompiled.keySet, "the runs read other operators")
    fromCompiled.foreach {
      case (opId, tuples) =>
        val (fromCompiledPlan, fromPlanText) = (counted(tuples), counted(fromReadBack(opId)))
        val differing = (fromCompiledPlan.keySet ++ fromPlanText.keySet).toSeq.collect {
          case tuple if fromCompiledPlan.get(tuple) != fromPlanText.get(tuple) =>
            s"$tuple, ${fromCompiledPlan.getOrElse(tuple, 0)} times from the compiled plan and " +
              s"${fromPlanText.getOrElse(tuple, 0)} from the plan's text"
        }
        Assertions.assert(
          differing.isEmpty,
          s"operator ${opId.id} gave other results from the plan's text: ${tuples.size} rows " +
            s"from the compiled plan, ${fromReadBack(opId).size} from its text; " +
            s"${differing.take(5).mkString("; ")}"
        )
    }
    fromReadBack
  }

  /**
    * Returns a Promise that completes the next time the client emits an
    * ExecutionStateUpdate with the given target state. Must be called BEFORE
    * the action that triggers the state change, since AmberClient observables
    * do not replay past events.
    */
  def stateReached(
      client: AmberClient,
      target: WorkflowAggregatedState
  ): Promise[Unit] = {
    val p = Promise[Unit]()
    client.registerCallback[ExecutionStateUpdate](evt => {
      if (evt.state == target) {
        p.updateIfEmpty(Return(()))
      }
    })
    p
  }

  /**
    * Pause a freshly-started workflow, swap the executor for the given target
    * operators via WorkflowReconfigureRequest, resume, and collect the
    * terminal-port outputs once the run completes. Shared by ReconfigurationSpec
    * (pure-Scala) and ReconfigurationIntegrationSpec (Python-tagged), so an
    * earlier in-spec copy doesn't drift between the two as new e2e specs
    * land. The caller passes its own `system` (TestKit) and `ctx`
    * (WorkflowContext) since both are tied to the spec lifecycle.
    */
  def shouldReconfigure(
      system: ActorSystem,
      ctx: WorkflowContext,
      operators: List[LogicalOp],
      links: List[LogicalLink],
      targetOps: Seq[LogicalOp],
      newOpExecInitInfo: OpExecInitInfo
  ): Map[OperatorIdentity, List[Tuple]] = {
    val workflow = buildWorkflow(operators, links, ctx)
    makeExecutionNamespace(ctx.executionId.id, ctx.warehouse)
    val client = new AmberClient(
      system,
      workflow.context,
      workflow.physicalPlan,
      readingFixtureFiles(),
      error => {}
    )
    // Timeout for control-command acks (start/pause/reconfigure/resume).
    val commandTimeout = Duration.fromSeconds(30)
    val resultUris = resultUrisOf(client)
    val completion = Promise[Unit]()
    var result: Map[OperatorIdentity, List[Tuple]] = null
    client.registerCallback[ExecutionStateUpdate](evt => {
      if (evt.state == COMPLETED) {
        result = readMaterializedResults(resultUris, workflow)
        completion.setDone()
      }
    })
    Await.result(
      client.coordinatorInterface.startWorkflow(EmptyRequest(), ()),
      commandTimeout
    )
    val pausedReached = stateReached(client, PAUSED)
    Await.result(
      client.coordinatorInterface.pauseWorkflow(EmptyRequest(), ()),
      commandTimeout
    )
    Await.result(pausedReached, commandTimeout)
    val physicalOps = targetOps.flatMap(op =>
      workflow.physicalPlan.getPhysicalOpsOfLogicalOp(op.operatorIdentifier)
    )
    // Production dispatches the reconfiguration without awaiting its ack and it
    // only takes effect on resume (see ExecutionReconfigurationService), so the
    // harness must not await the ack while still paused — that await is what
    // used to deadlock for the full 30s command timeout. The reconfigure ack is
    // awaited only after the resume ack, which ResumeHandler completes once
    // every worker has acknowledged the resume. (There is no RUNNING event to
    // wait for: the engine only pushes ExecutionStateUpdate to the client for
    // PAUSED and terminal states.)
    val reconfigured = client.coordinatorInterface.reconfigureWorkflow(
      WorkflowReconfigureRequest(
        reconfiguration = physicalOps.map(op =>
          UpdateExecutorRequest(op.id, newOpExecInitInfo, op.inputs.versions)
        ),
        reconfigurationId = "test-reconfigure-1"
      ),
      ()
    )
    Await.result(
      client.coordinatorInterface.resumeWorkflow(EmptyRequest(), ()),
      commandTimeout
    )
    Await.result(reconfigured, commandTimeout)
    Await.result(completion, Duration.fromMinutes(1))
    result
  }

}
