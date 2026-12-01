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

package org.apache.texera.amber.engine.architecture.scheduling

import org.apache.texera.amber.core.virtualidentity.PhysicalOpIdentity
import org.apache.texera.amber.core.workflow.{
  CachedResult,
  GlobalPortIdentity,
  PhysicalPlan,
  WorkflowContext
}

/**
  * What an execution reuses of the saved results found for its plan's output ports.
  *
  * @param read    the saved results the execution reads, each in place of the output of a port
  *                whose operator it skips: what the operators it executes read through the
  *                port, and the result of a port the execution must have results for
  * @param skipped the operators the execution skips: it starts no worker for them
  */
final case class ResultReuse(
    read: Map[GlobalPortIdentity, CachedResult],
    skipped: Set[PhysicalOpIdentity]
)

object ResultReuse {

  /** An execution that reads no saved result, and skips no operator. */
  val Empty: ResultReuse = ResultReuse(Map.empty, Set.empty)

  /**
    * What an execution of `plan` under `context` reuses of `matched`, the saved results found
    * for output ports of the plan: what [[CostBasedScheduleGenerator]] decides before it
    * searches for a schedule, which the search leaves as it is, since it only changes how the
    * operators that are executed are joined.
    *
    * A saved result is read only for a port whose operator is skipped. An operator executed
    * for another of its ports computes this one again, and sends that to whatever reads the
    * port, so the saved result of such a port is left out: the execution writes a result of its
    * own for it.
    *
    * A computing unit that is handed `read` as the plan's saved results schedules the same
    * execution: it skips the same operators and reads the same results. So the service that
    * finds the saved results says with this which tables an execution reads, and can keep each
    * of them for as long as the execution may read it.
    *
    * @throws IllegalArgumentException if `matched` names a port that is no output port of `plan`
    */
  def of(
      context: WorkflowContext,
      plan: PhysicalPlan,
      matched: Map[GlobalPortIdentity, CachedResult]
  ): ResultReuse =
    if (matched.isEmpty) Empty
    else {
      val required = SearchState.requiredOutputPorts(context, plan)
      val seed = SearchState.eagerSeed(plan, matched, required)
      val skipped = seed.skippedOperators(plan, required)
      ResultReuse(
        seed.cacheReadPorts(plan, matched, required).filter {
          case (port, _) => skipped.contains(port.opId)
        },
        skipped
      )
    }
}
