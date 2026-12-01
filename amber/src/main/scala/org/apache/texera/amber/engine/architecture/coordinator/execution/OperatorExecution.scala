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

package org.apache.texera.amber.engine.architecture.coordinator.execution

import org.apache.texera.amber.core.virtualidentity.ActorVirtualIdentity
import org.apache.texera.amber.core.workflow.PortIdentity
import org.apache.texera.amber.engine.architecture.coordinator.execution.ExecutionUtils.aggregateStates
import org.apache.texera.amber.engine.architecture.deploysemantics.layer.WorkerExecution
import org.apache.texera.amber.engine.architecture.rpc.controlreturns.WorkflowAggregatedState
import org.apache.texera.amber.engine.architecture.worker.statistics.{
  PortTupleMetricsMapping,
  TupleMetrics,
  WorkerState
}
import org.apache.texera.amber.engine.common.executionruntimestate.{
  OperatorMetrics,
  OperatorStatistics
}

import java.util
import scala.jdk.CollectionConverters._

case class OperatorExecution() {

  private val workerExecutions =
    new util.concurrent.ConcurrentHashMap[ActorVirtualIdentity, WorkerExecution]()

  // What the operator reports once it stands as completed without having been executed; null
  // for one that is executed, whose workers say what it reports. Held as it is, in no Option:
  // an execution is copied field by field when a later region takes its operator over
  // (RegionExecution.initOperatorExecution), and the copy of None is no None.
  @volatile private var reusedMetrics: OperatorMetrics = _

  private def reused: Option[OperatorMetrics] = Option(reusedMetrics)

  /**
    * Has the operator stand as completed without a worker: the execution reads what an earlier
    * execution saved of it in place of executing it. It reports COMPLETED, as reused, with the
    * saved row count of each output port in `savedOutputCounts`, no input, no worker and no
    * time spent; each of its ports is completed.
    *
    * @param savedOutputCounts the rows of each output port whose saved result the execution
    *                          reads, where they were counted
    * @throws java.lang.IllegalStateException if the operator has a worker
    */
  def completeAsReused(savedOutputCounts: Map[PortIdentity, Option[Long]]): Unit = {
    if (!workerExecutions.isEmpty) {
      throw new IllegalStateException("An operator that has workers is executed, not reused.")
    }
    reusedMetrics = OperatorMetrics(
      WorkflowAggregatedState.COMPLETED,
      OperatorStatistics(
        inputMetrics = Seq.empty,
        outputMetrics = savedOutputCounts.toSeq
          .collect { case (portId, Some(count)) => (portId, count) }
          .sortBy { case (portId, _) => (portId.id, portId.internal) }
          .map { case (portId, count) => PortTupleMetricsMapping(portId, TupleMetrics(count, 0L)) },
        numWorkers = 0,
        dataProcessingTime = 0L,
        controlProcessingTime = 0L,
        idleTime = 0L
      ),
      reusedFromCache = true
    )
  }

  /** Whether the operator stands as completed without workers ([[completeAsReused]]). */
  def isReused: Boolean = reused.isDefined

  /**
    * Initializes a `WorkerExecution` for the specified workerId and adds it to the workerExecutions map.
    * If a `WorkerExecution` for the given workerId already exists, an AssertionError is thrown.
    * After successfully adding the new `WorkerExecution`, it retrieves and returns the newly added instance.
    *
    * @param workerId The `ActorVirtualIdentity` representing the unique identity of the worker.
    * @return The `WorkerExecution` instance associated with the specified workerId.
    * @throws java.lang.AssertionError if a `WorkerExecution` already exists for the given workerId.
    */
  def initWorkerExecution(workerId: ActorVirtualIdentity): WorkerExecution = {
    assert(
      !workerExecutions.containsKey(workerId),
      s"WorkerExecution already exists for workerId: $workerId"
    )
    assert(!isReused, s"An operator that is reused has no worker: $workerId")
    workerExecutions.put(workerId, WorkerExecution())
    getWorkerExecution(workerId)
  }

  /**
    * Retrieves the `WorkerExecution` instance associated with the specified workerId.
    */
  def getWorkerExecution(workerId: ActorVirtualIdentity): WorkerExecution =
    workerExecutions.get(workerId)

  /**
    * Retrieves the set of all workerIds for which `WorkerExecution` instances have been initialized.
    */
  def getWorkerIds: Set[ActorVirtualIdentity] = workerExecutions.keys.asScala.toSet

  def getState: WorkflowAggregatedState =
    reused.map(_.operatorState).getOrElse {
      val workerStates = workerExecutions.values.asScala.map(_.getState)
      aggregateStates(
        workerStates,
        WorkerState.COMPLETED,
        WorkerState.TERMINATED,
        WorkerState.RUNNING,
        WorkerState.UNINITIALIZED,
        WorkerState.PAUSED,
        WorkerState.READY
      )
    }

  private[this] def computeOperatorPortStats(
      workerPortStats: Iterable[PortTupleMetricsMapping]
  ): Seq[PortTupleMetricsMapping] = {
    ExecutionUtils.aggregatePortMetrics(workerPortStats)
  }

  def getStats: OperatorMetrics =
    reused.getOrElse {
      val workerRawStats = workerExecutions.values.asScala.map(_.getStats)
      val inputMetrics = workerRawStats.flatMap(_.inputTupleMetrics)
      val outputMetrics = workerRawStats.flatMap(_.outputTupleMetrics)
      OperatorMetrics(
        getState,
        OperatorStatistics(
          inputMetrics = computeOperatorPortStats(inputMetrics),
          outputMetrics = computeOperatorPortStats(outputMetrics),
          getWorkerIds.size,
          dataProcessingTime = workerRawStats.map(_.dataProcessingTime).sum,
          controlProcessingTime = workerRawStats.map(_.controlProcessingTime).sum,
          idleTime = workerRawStats.map(_.idleTime).sum
        )
      )
    }

  def isInputPortCompleted(portId: PortIdentity): Boolean =
    isReused || workerExecutions
      .values()
      .asScala
      .map(workerExecution => workerExecution.getInputPortExecution(portId))
      .forall(_.completed)

  def isOutputPortCompleted(portId: PortIdentity): Boolean =
    isReused || workerExecutions
      .values()
      .asScala
      .map(workerExecution => workerExecution.getOutputPortExecution(portId))
      .forall(_.completed)
}
