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
import org.apache.texera.amber.engine.architecture.rpc.controlreturns.WorkflowAggregatedState
import org.apache.texera.amber.engine.architecture.scheduling.{Region, RegionIdentity}
import org.apache.texera.amber.engine.architecture.worker.statistics.WorkerState
import org.apache.texera.amber.engine.common.BarePhysicalPlanFixture
import org.scalatest.flatspec.AnyFlatSpec

class WorkflowExecutionSpec extends AnyFlatSpec with BarePhysicalPlanFixture {

  /**
    * A region carrying a single (input) port on `opId`. Because a freshly created
    * `WorkerPortExecution` stays `completed = false`, the region's
    * `RegionExecution.getState` remains RUNNING (never short-circuits to COMPLETED),
    * so its operators' states are actually inspected by `WorkflowExecution.getState`.
    */
  private def regionWithPort(regionId: Long, opId: String): Region =
    region(regionId, opId, Set(globalPort(opId)))

  "WorkflowExecution.initRegionExecution" should "create a new RegionExecution for the given region" in {
    val we = WorkflowExecution()
    val r = region(1, "a")

    val regionExecution = we.initRegionExecution(r)

    assert(regionExecution.region == r)
    assert(we.getRegionExecution(r.id) eq regionExecution)
  }

  it should "throw when called twice for the same region id" in {
    val we = WorkflowExecution()
    val r = region(1, "a")
    we.initRegionExecution(r)

    assertThrows[AssertionError] {
      we.initRegionExecution(r)
    }
  }

  "WorkflowExecution.hasRegionExecution" should "be false before init and true after" in {
    val we = WorkflowExecution()
    val r = region(1, "a")

    assert(!we.hasRegionExecution(r.id))
    we.initRegionExecution(r)
    assert(we.hasRegionExecution(r.id))
  }

  "WorkflowExecution.getRegionExecution" should "throw NoSuchElementException for an unknown region id" in {
    val we = WorkflowExecution()
    assertThrows[NoSuchElementException] {
      we.getRegionExecution(RegionIdentity(99))
    }
  }

  "WorkflowExecution.getAllRegionExecutions" should "preserve the insertion order of region executions" in {
    val we = WorkflowExecution()
    val r0 = region(0, "a")
    val r1 = region(1, "b")
    val r2 = region(2, "c")

    val e0 = we.initRegionExecution(r0)
    val e1 = we.initRegionExecution(r1)
    val e2 = we.initRegionExecution(r2)

    assert(we.getAllRegionExecutions.toList == List(e0, e1, e2))
  }

  "WorkflowExecution.restartRegionExecution" should "behave like a fresh init when no prior region execution exists" in {
    val we = WorkflowExecution()
    val r = region(1, "a")

    val regionExecution = we.restartRegionExecution(r)

    assert(we.hasRegionExecution(r.id))
    assert(we.getRegionExecution(r.id) eq regionExecution)
  }

  it should "replace an existing completed region execution with a fresh one" in {
    val we = WorkflowExecution()
    val r = region(1, "a")
    val original = we.initRegionExecution(r)
    assert(original.isCompleted)

    val replacement = we.restartRegionExecution(r)

    assert(replacement ne original)
    assert(we.getRegionExecution(r.id) eq replacement)
  }

  "WorkflowExecution.getRunningRegionExecutions" should "exclude completed region executions" in {
    val we = WorkflowExecution()
    val r = region(1, "a")
    val regionExecution = we.initRegionExecution(r)
    assert(regionExecution.isCompleted)

    assert(we.getRunningRegionExecutions.toList.isEmpty)
  }

  "WorkflowExecution.getState" should "return UNINITIALIZED when no regions have been initialized" in {
    val we = WorkflowExecution()
    assert(we.getState == WorkflowAggregatedState.UNINITIALIZED)
    assert(!we.isCompleted)
  }

  it should "return COMPLETED when every initialized region is completed" in {
    val we = WorkflowExecution()
    we.initRegionExecution(region(0, "a"))
    we.initRegionExecution(region(1, "b"))

    assert(we.getState == WorkflowAggregatedState.COMPLETED)
    assert(we.isCompleted)
  }

  it should "return PAUSED when the only running region's operators are all paused" in {
    val we = WorkflowExecution()
    val regionExecution = we.initRegionExecution(regionWithPort(0, "a"))

    val operatorExecution = regionExecution.initOperatorExecution(physicalOpId("a"))
    val workerExecution = operatorExecution.initWorkerExecution(ActorVirtualIdentity("w0"))
    workerExecution.updateState(1L, WorkerState.PAUSED)

    assert(we.getState == WorkflowAggregatedState.PAUSED)
    assert(!we.isCompleted)
  }

  it should "return UNKNOWN when a running operator has mixed worker states" in {
    val we = WorkflowExecution()
    val regionExecution = we.initRegionExecution(regionWithPort(0, "a"))

    val operatorExecution = regionExecution.initOperatorExecution(physicalOpId("a"))
    operatorExecution
      .initWorkerExecution(ActorVirtualIdentity("w0"))
      .updateState(1L, WorkerState.PAUSED)
    operatorExecution
      .initWorkerExecution(ActorVirtualIdentity("w1"))
      .updateState(1L, WorkerState.READY)

    assert(we.getState == WorkflowAggregatedState.UNKNOWN)
    assert(!we.isCompleted)
  }

  "WorkflowExecution.getLatestOperatorExecutionOption" should "return None when no operator execution exists for the id" in {
    val we = WorkflowExecution()
    we.initRegionExecution(region(0, "a"))

    assert(we.getLatestOperatorExecutionOption(physicalOpId("never-initialized")).isEmpty)
  }

  it should "return the latest matching operator execution across regions" in {
    val we = WorkflowExecution()
    val regionA = we.initRegionExecution(region(0, "a"))
    val regionB = we.initRegionExecution(region(1, "b"))

    val olderExecution = regionA.initOperatorExecution(physicalOpId("a"))
    val newerExecution = regionB.initOperatorExecution(physicalOpId("a"))

    val result = we.getLatestOperatorExecutionOption(physicalOpId("a"))
    // Use reference identity: OperatorExecution is a no-field case class so
    // instances are structurally equal; only `eq` distinguishes them.
    assert(result.exists(_ eq newerExecution))
    assert(!result.exists(_ eq olderExecution))
  }

  /** A region of the one physical operator `layer` of the logical operator `opId`. */
  private def regionOfLayer(regionId: Long, opId: String, layer: String): Region =
    Region(RegionIdentity(regionId), Set(op(opId, layer)), Set.empty)

  "WorkflowExecution.getAllRegionExecutionsStats" should
    "report a logical operator as completed only once each physical operator its plan has for it has completed" in {
    val we = WorkflowExecution()
    val (build, probe) = (physicalOpId("join", "build"), physicalOpId("join", "probe"))
    we.expectOperators(Seq(build, probe, physicalOpId("scan")))

    // The region of the build has executed; that of the probe has not started.
    we.initRegionExecution(regionOfLayer(0, "join", "build"))
      .initOperatorExecution(build)
      .initWorkerExecution(ActorVirtualIdentity("w0"))
      .updateState(1L, WorkerState.COMPLETED)
    assert(we.getAllRegionExecutionsStats("join").operatorState == WorkflowAggregatedState.RUNNING)

    val probing = we
      .initRegionExecution(regionOfLayer(1, "join", "probe"))
      .initOperatorExecution(probe)
      .initWorkerExecution(ActorVirtualIdentity("w1"))
    probing.updateState(1L, WorkerState.RUNNING)
    assert(we.getAllRegionExecutionsStats("join").operatorState == WorkflowAggregatedState.RUNNING)

    probing.updateState(2L, WorkerState.COMPLETED)
    assert(
      we.getAllRegionExecutionsStats("join").operatorState == WorkflowAggregatedState.COMPLETED
    )
    // An operator no region has started reports nothing yet.
    assert(!we.getAllRegionExecutionsStats.contains("scan"))
  }

  it should "report an operator as reused only once no physical operator of it is left to execute, and each was reused" in {
    val (build, probe) = (physicalOpId("join", "build"), physicalOpId("join", "probe"))

    // Its build is reused, and its probe executes later.
    val partly = WorkflowExecution()
    partly.expectOperators(Seq(build, probe))
    partly
      .initRegionExecution(regionOfLayer(0, "join", "build"))
      .initOperatorExecution(build)
      .completeAsReused(Map.empty)
    val pending = partly.getAllRegionExecutionsStats("join")
    assert(pending.operatorState == WorkflowAggregatedState.RUNNING)
    assert(!pending.reusedFromCache)
    partly
      .initRegionExecution(regionOfLayer(1, "join", "probe"))
      .initOperatorExecution(probe)
      .initWorkerExecution(ActorVirtualIdentity("w1"))
      .updateState(1L, WorkerState.COMPLETED)
    val executed = partly.getAllRegionExecutionsStats("join")
    assert(executed.operatorState == WorkflowAggregatedState.COMPLETED)
    assert(!executed.reusedFromCache)

    // Both are reused.
    val wholly = WorkflowExecution()
    wholly.expectOperators(Seq(build, probe))
    val skipped = wholly.initRegionExecution(
      Region(RegionIdentity(0), Set(op("join", "build"), op("join", "probe")), Set.empty)
    )
    skipped.initOperatorExecution(build).completeAsReused(Map.empty)
    skipped.initOperatorExecution(probe).completeAsReused(Map.empty)
    val reused = wholly.getAllRegionExecutionsStats("join")
    assert(reused.operatorState == WorkflowAggregatedState.COMPLETED)
    assert(reused.reusedFromCache)
  }

  it should "go by the operators that have started alone when it was not told the plan's" in {
    val we = WorkflowExecution()
    we.initRegionExecution(regionOfLayer(0, "join", "build"))
      .initOperatorExecution(physicalOpId("join", "build"))
      .initWorkerExecution(ActorVirtualIdentity("w0"))
      .updateState(1L, WorkerState.COMPLETED)

    assert(
      we.getAllRegionExecutionsStats("join").operatorState == WorkflowAggregatedState.COMPLETED
    )
  }
}
