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
import { sentWorkflow, upstreamFirst } from "@/lib/workflow/graph";
import { type Execution, unitProblem } from "./use-execution";

/** Executing a workflow up to one of its results: why it cannot be done now, or else how to start it. */
export interface ExecutionUpTo {
  /** Why the workflow cannot be executed up to the result now. */
  problem?: string;
  /** Starts the execution, if it can be started. */
  start: () => void;
}

/**
 * Executing the workflow up to a result, as its tile and the canvas's menu offer: the whole workflow is sent, with the
 * result as the target, and the services execute the operation that makes it and what that needs, each result that is
 * marked to be kept being kept. A result is named by the operation that makes it and its output port: a tile names its
 * own, and the menu, which offers it for an operation, leaves the port out for the operation's first. Gives whether it
 * can be done now and how.
 */
export function useExecutionUpTo(
  execution: Execution,
  content: WorkflowContent,
  /** Why each operation that cannot be executed cannot, by its id. */
  problems: Record<string, string>
): (operationId: string, port?: string) => ExecutionUpTo {
  const { client, snapshot, warehouse, warehouseMissing } = execution;
  return useCallback(
    (operationId: string, port?: string) => {
      const workflow = sentWorkflow(content);
      const target = workflow.results.find(
        result => result.operation === operationId && (port === undefined || result.port === port)
      );
      const problem = problemOf({ client, snapshot, warehouseMissing }, workflow, operationId, problems, target);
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

/** What keeps the workflow from being executed up to a result now: the unit, or what the workflow holds. */
function problemOf(
  execution: Pick<Execution, "client" | "snapshot" | "warehouseMissing">,
  workflow: WorkflowContent,
  operationId: string,
  problems: Record<string, string>,
  target: WorkflowContent["results"][number] | undefined
): string | undefined {
  const unit = unitProblem(execution);
  if (unit) return unit;
  // An operation left out of executions is executed by nothing.
  const needed = upstreamFirst(workflow, operationId);
  if (!needed.includes(operationId)) return "It is left out of executions.";
  if (target === undefined) return "It makes no result to execute up to.";
  if (operationId in problems) return problems[operationId];
  if (needed.some(id => id in problems)) return "An operation it needs cannot be executed as it is.";
  return undefined;
}
