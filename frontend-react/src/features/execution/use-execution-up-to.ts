/**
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

import { useCallback } from "react";
import type { WorkflowContent } from "@/lib/workflow/model";
import { type SentWorkflow, sentWorkflow, upstreamFirst } from "@/lib/workflow/plan";
import { type Execution, unitProblem } from "./use-execution";

/** Executing a workflow up to one of its operators: why it cannot be done now, or else how to start it. */
export interface ExecutionUpTo {
  /** Why the workflow cannot be executed up to the operator now. */
  problem?: string;
  /** Starts the execution, if it can be started. */
  start: () => void;
}

/**
 * Executing the workflow up to an operator, as its card and the canvas's menu offer: the whole workflow is sent, with
 * the operator's result as the target, and the services execute the operator and what it needs, each of them that is
 * marked to keep its result keeping it. Gives, for an operator, whether it can be done now and how.
 */
export function useExecutionUpTo(
  execution: Execution,
  content: WorkflowContent,
  /** Why each operator that cannot be executed cannot, by its id. */
  problems: Record<string, string>
): (operatorId: string) => ExecutionUpTo {
  const { client, snapshot, warehouse, warehouseMissing } = execution;
  return useCallback(
    (operatorId: string) => {
      const workflow = sentWorkflow(content);
      const target = workflow.results.find(result => result.operation === operatorId);
      const problem = problemOf({ client, snapshot, warehouseMissing }, workflow, operatorId, problems, target);
      return {
        problem,
        start: () => {
          if (problem === undefined) void client?.start(workflow, warehouse?.id, target?.id);
        },
      };
    },
    [client, snapshot, warehouse, warehouseMissing, content, problems]
  );
}

/** What keeps the workflow from being executed up to an operator now: the unit, or what the workflow holds. */
function problemOf(
  execution: Pick<Execution, "client" | "snapshot" | "warehouseMissing">,
  workflow: SentWorkflow,
  operatorId: string,
  problems: Record<string, string>,
  target: SentWorkflow["results"][number] | undefined
): string | undefined {
  const unit = unitProblem(execution);
  if (unit) return unit;
  // An operator left out of executions is executed by nothing.
  const needed = upstreamFirst(workflow, operatorId);
  if (!needed.includes(operatorId)) return "It is left out of executions.";
  if (target === undefined) return "It makes no result to execute up to.";
  if (operatorId in problems) return problems[operatorId];
  if (needed.some(id => id in problems)) return "An operator it needs cannot be executed as it is.";
  return undefined;
}
