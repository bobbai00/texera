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
import com.typesafe.scalalogging.LazyLogging
import org.apache.texera.amber.core.virtualidentity.EmbeddedControlMessageIdentity
import org.apache.texera.amber.core.workflow.{ExecutionPlan, PhysicalPlan, WorkflowContext}
import org.apache.texera.amber.core.workflowruntimestate.FatalErrorType.EXECUTION_FAILURE
import org.apache.texera.amber.core.workflowruntimestate.WorkflowFatalError
import org.apache.texera.amber.engine.architecture.coordinator.{CoordinatorConfig, Workflow}
import org.apache.texera.amber.engine.architecture.pythonworker.environment.PythonEnvironments
import org.apache.texera.amber.engine.architecture.rpc.controlcommands.{
  ConsoleMessage,
  EmptyRequest
}
import org.apache.texera.amber.engine.architecture.rpc.controlreturns.WorkflowAggregatedState
import org.apache.texera.amber.engine.architecture.rpc.controlreturns.WorkflowAggregatedState._
import org.apache.texera.amber.engine.architecture.worker.WorkflowWorker.{
  FaultToleranceConfig,
  StateRestoreConfig
}
import org.apache.texera.amber.engine.common.Utils
import org.apache.texera.amber.engine.common.client.AmberClient
import org.apache.texera.amber.engine.common.executionruntimestate.ExecutionMetadataStore
import org.apache.texera.amber.operator.udf.UdfRepositoryDirectories
import org.apache.texera.web.model.websocket.event.{
  TexeraWebSocketEvent,
  WorkflowErrorEvent,
  WorkflowStateEvent
}
import org.apache.texera.web.service.ExecutionEnvironmentService.EnvironmentNotReady
import org.apache.texera.web.service.WorkflowExecutionService.RunServices
import org.apache.texera.web.storage.ExecutionStateStore
import org.apache.texera.web.{ComputingUnitMaster, SubscriptionManager, WebsocketInput}

import java.nio.file.Path
import java.time.Instant
import scala.collection.mutable
import scala.util.control.NonFatal
import scala.util.{Failure, Success, Try}

object WorkflowExecutionService {

  /**
    * The configuration the coordinator of a run of `executionPlan` starts with: this unit's, with
    * the replay and the replay log the plan holds, and where the unit has its folder of the
    * file space mounted, in which the run's workers read the plan's input files.
    *
    * @param inputFolder None on a unit that has no folder of the file space
    */
  def coordinatorConfigOf(
      executionPlan: ExecutionPlan,
      inputFolder: Option[Path]
  ): CoordinatorConfig =
    CoordinatorConfig.default.copy(
      inputFolder = inputFolder,
      stateRestoreConfOpt = executionPlan.replay.map(replay =>
        StateRestoreConfig(
          readFrom = replay.logLocation,
          replayDestination = EmbeddedControlMessageIdentity(replay.interaction)
        )
      ),
      faultToleranceConfOpt =
        executionPlan.replayLog.map(location => FaultToleranceConfig(writeTo = location))
    )

  /**
    * `plan` as a computing unit that has its folder of the file space mounted at `inputFolder`
    * runs it: the code of each operator that reads a version of a dataset or of a model as a
    * folder holds the directory the version is at in the unit's folder
    * ([[UdfRepositoryDirectories]]). Done once, when the plan is handed to the engine, so a plan
    * whose code reads one on a unit that has no folder fails before any region runs.
    *
    * @param inputFolder None on a unit that has no folder of the file space
    * @throws IllegalStateException    if the code of an operator reads a dataset or a model on
    *                                  such a unit
    * @throws IllegalArgumentException if what the plan gives as a version's place is not one
    */
  def mountedUnder(plan: PhysicalPlan, inputFolder: Option[Path]): PhysicalPlan =
    plan.copy(operators = plan.operators.map(UdfRepositoryDirectories.mountedUnder(inputFolder)))

  /**
    * What a run is made of once it is set up: the plan as this unit runs it, under the run's
    * context, the client of the engine built on that plan, and the services around the run.
    */
  final case class RunServices(
      workflow: Workflow,
      client: AmberClient,
      reconfiguration: ExecutionReconfigurationService,
      stats: ExecutionStatsService,
      runtime: ExecutionRuntimeService,
      console: ExecutionConsoleService
  )
}

/**
  * One run of a workflow on this computing unit: of an execution the Dashboard service created,
  * started from the plan its start carried ([[startPlan]]). Its operators change, while it is
  * paused, only by the changes the Dashboard made to run
  * ([[ExecutionReconfigurationService.applyUpdate]]).
  *
  * @param environments         where the run's environment versions are made ready before its
  *                             engine starts
  * @param createAmberRuntime   hands a plan to the engine and returns the engine's client, which
  *                             reports what fails to the handler it is given
  */
class WorkflowExecutionService(
    val workflowContext: WorkflowContext,
    resultService: ExecutionResultService,
    val executionStateStore: ExecutionStateStore,
    errorHandler: Throwable => Unit,
    environments: PythonEnvironments = PythonEnvironments.forThisUnit,
    createAmberRuntime: (
        WorkflowContext,
        PhysicalPlan,
        CoordinatorConfig,
        Throwable => Unit
    ) => AmberClient = ComputingUnitMaster.createAmberRuntime
) extends SubscriptionManager
    with LazyLogging {

  // Wire error/state reporting first, before any other construction work, so a
  // fatalErrors update (recorded by errorHandler) always has an emitter.
  // Construction itself does no external work and cannot throw; the throwing
  // work lives in startPlan(), whose failures reach the UI through this same
  // handler.
  addSubscription(
    executionStateStore.metadataStore.registerDiffHandler((oldState, newState) => {
      val outputEvents = new mutable.ArrayBuffer[TexeraWebSocketEvent]()

      if (newState.state != oldState.state || newState.isRecovering != oldState.isRecovering) {
        outputEvents.append(createStateEvent(newState))
      }

      if (newState.fatalErrors != oldState.fatalErrors) {
        outputEvents.append(WorkflowErrorEvent(newState.fatalErrors))
      }

      outputEvents
    })
  )

  val wsInput = new WebsocketInput()

  // The run's state, as every session on the workflow is told it, with the execution the run is
  // of: a session that did not start the run learns from it which execution it watches.
  private def createStateEvent(state: ExecutionMetadataStore): WorkflowStateEvent = {
    val stateName =
      if (state.isRecovering && state.state != COMPLETED) "Recovering"
      else Utils.aggregatedStateToString(state.state)
    WorkflowStateEvent(stateName, Some(workflowContext.executionId.id))
  }

  // Set once, by the start that sets the run up. Read on other threads than that start's.
  @volatile private var built: Option[RunServices] = None
  @volatile private var starter: Option[Int] = None

  /** The user who asked to start the run, once its start was taken ([[startPlan]]). */
  def startedBy: Option[Int] = starter

  /**
    * What the run is made of, once [[startPlan]] has set it up; None before that, and for a run
    * that could not be set up.
    */
  def services: Option[RunServices] = built

  /**
    * Starts the run from `executionPlan`, the plan its start carried, whose start was taken. A
    * plan whose code reads datasets or models fails here on a unit that has no folder of the
    * file space ([[WorkflowExecutionService.mountedUnder]]). The engine and every service around
    * the run are built on the plan, and the run is READY.
    *
    * The engine is asked to start once the environment versions the plan's operators run in are
    * ready on this unit: at once when none runs Python, and otherwise on a thread of the unit's
    * environments, after this has returned, and only if the run still waits for them then. A run
    * that was killed or superseded meanwhile is left as it ended, while the fetches of its builds
    * go on for the runs after it; a run whose environment cannot be made ready ends FAILED, with
    * why as its error.
    *
    * @param startedBy   the user who asked to start it: only they may change its operators
    * @param inputFolder where the unit the start was asked of has its folder of the file space
    *                    mounted, in which the run's operators read their files, and their code
    *                    the versions of datasets and of models it reads as folders
    *                    ([[WorkflowService.inputFolderOf]]); None on a unit that has none, where
    *                    an operator that reads a file fails when it opens it
    * @return Some(failure) when the run could not be set up, once reported through the error
    *         handler: nothing is kept of it, and its engine, if one was built, is shut down.
    *         None once the run is set up
    */
  def startPlan(
      executionPlan: ExecutionPlan,
      startedBy: Int,
      inputFolder: Option[Path] = None
  ): Option[Throwable] = {
    starter = Some(startedBy)
    Try(setUp(executionPlan, startedBy, inputFolder)) match {
      case Failure(failure) =>
        errorHandler(failure)
        Some(failure)
      case Success(run) =>
        built = Some(run)
        start(run)
        None
    }
  }

  /**
    * Builds the engine and every service around the run on `executionPlan`, as this unit runs
    * it. All of them or none: when a service cannot be built, the engine built before it is shut
    * down.
    */
  private def setUp(
      executionPlan: ExecutionPlan,
      startedBy: Int,
      inputFolder: Option[Path]
  ): RunServices = {
    val workflow = Workflow(
      workflowContext,
      WorkflowExecutionService.mountedUnder(executionPlan.plan, inputFolder)
    )
    val coordinatorConfig =
      WorkflowExecutionService.coordinatorConfigOf(executionPlan, inputFolder)
    val client =
      createAmberRuntime(workflowContext, workflow.physicalPlan, coordinatorConfig, errorHandler)
    try {
      val reconfiguration = new ExecutionReconfigurationService(
        client,
        executionStateStore,
        workflow,
        startedBy,
        inputFolder
      )
      RunServices(
        workflow,
        client,
        reconfiguration,
        new ExecutionStatsService(client, executionStateStore),
        new ExecutionRuntimeService(
          client,
          executionStateStore,
          wsInput,
          reconfiguration,
          coordinatorConfig.faultToleranceConfOpt
        ),
        new ExecutionConsoleService(
          client,
          executionStateStore,
          wsInput,
          if (executionPlan.failsOnOperatorError) failOnOperatorError else (_, _) => ()
        )
      )
    } catch {
      case NonFatal(failure) =>
        client.shutdown()
        throw failure
    }
  }

  /**
    * Makes the run READY, and asks its engine to start once the environment versions its plan
    * binds its Python operators to are ready, on the nodes of the unit that may run them: on a
    * unit that is starting, once its nodes are up ([[UnitNodesWait]]).
    */
  private def start(run: RunServices): Unit = {
    logger.info("Starting the workflow execution.")
    resultService.attachToExecution(
      workflowContext.executionId,
      executionStateStore,
      run.workflow.physicalPlan,
      run.client
    )
    executionStateStore.transitionTo(READY)
    executionStateStore.statsStore.updateState(stats =>
      stats.withStartTimeStamp(System.currentTimeMillis())
    )
    val preparing = new ExecutionEnvironmentService(
      run.workflow.physicalPlan,
      run.console,
      environments,
      () => awaitsStart(run)
    )
    UnitNodesWait
      .forThisUnit()
      .thenCompose[Unit](_ => preparing.prepare())
      .whenComplete { (_, failure) =>
        try {
          // A later stage's failure comes wrapped in a CompletionException.
          if (awaitsStart(run)) Option(failure).map(ExecutionEnvironmentService.unwrapped) match {
            case None                                => startEngine(run)
            case Some(notReady: EnvironmentNotReady) => failBeforeStart(notReady)
            case Some(other)                         => errorHandler(other)
          }
        } catch {
          case NonFatal(err) => errorHandler(err)
        }
      }
  }

  /**
    * Whether the run still waits for its engine to start: nothing has killed, superseded or
    * failed it since it was set up.
    */
  private def awaitsStart(run: RunServices): Boolean =
    run.client.isActive && !executionStateStore.hasEnded

  private def startEngine(run: RunServices): Unit =
    run.client.coordinatorInterface
      .startWorkflow(EmptyRequest(), ())
      .onFailure(err => {
        errorHandler(err)
      })
      .onSuccess(resp => executionStateStore.transitionTo(resp.workflowState))

  /**
    * Ends the run before its engine starts, as one of its environment versions cannot be made
    * ready here: FAILED, with why as its error, which names the first operator that runs in the
    * environment. A run that ended meanwhile keeps the state it ended in.
    */
  private def failBeforeStart(notReady: EnvironmentNotReady): Unit = {
    val error = WorkflowFatalError(
      EXECUTION_FAILURE,
      Timestamp(Instant.now),
      notReady.getMessage,
      "",
      notReady.operators.head.id
    )
    if (end(FAILED, errors = Seq(error))) {
      logger.info(
        s"Execution ${workflowContext.executionId.id} fails before its engine starts: " +
          notReady.getMessage
      )
    }
  }

  /**
    * Ends the run, FAILED, at an error its operator `operatorId` raised, `raised` on its console.
    * A run that ended meanwhile keeps the state it ended in.
    */
  private def failOnOperatorError(operatorId: String, raised: ConsoleMessage): Unit = {
    val error = WorkflowFatalError(
      EXECUTION_FAILURE,
      raised.timestamp,
      raised.title,
      raised.message,
      operatorId,
      raised.workerId
    )
    if (end(FAILED, errors = Seq(error))) {
      logger.info(
        s"Execution ${workflowContext.executionId.id} fails, as its operator $operatorId " +
          s"raised an error: ${raised.title}"
      )
    }
  }

  /**
    * Ends the run in `state`, because of `errors` or for `reason`: its engine, if one was built,
    * is shut down. A run that has ended is left as it ended.
    *
    * @return whether this ended the run
    */
  def end(
      state: WorkflowAggregatedState,
      errors: Seq[WorkflowFatalError] = Nil,
      reason: Option[String] = None
  ): Boolean = {
    services.foreach(_.client.shutdown())
    executionStateStore.transitionTo(state, errors, reason)
  }

  override def unsubscribeAll(): Unit = {
    super.unsubscribeAll()
    services.foreach { run =>
      run.client.shutdown()
      run.runtime.unsubscribeAll()
      run.console.unsubscribeAll()
      run.stats.unsubscribeAll()
      run.reconfiguration.unsubscribeAll()
    }
  }

}
