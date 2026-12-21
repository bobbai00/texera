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

// The plan the mock services make of a workflow, as the compiling service makes the engine's (WorkflowToPlan.scala):
// each operation that is not disabled becomes an operator, its settings beside its id and type; each read of a
// result into a data port becomes a link from the port that makes the result; and an operation whose result is kept
// has its output viewed. The mock engine computes what such a plan puts out (engine.ts).

import { portIndex } from "@/lib/workflow/model";
import type { SentWorkflow } from "@/lib/workflow/plan";

/** A port by its place on its side of the operator (PortIdentity in workflow.proto). */
export interface PortIdentity {
  id: number;
  internal: boolean;
}

export interface LogicalLink {
  fromOpId: string;
  fromPortId: PortIdentity;
  toOpId: string;
  toPortId: PortIdentity;
}

export interface LogicalPlan {
  operators: Record<string, unknown>[];
  links: LogicalLink[];
  /** The operators whose output an execution keeps for viewing. */
  opsToViewResult: string[];
}

/**
 * The plan of `workflow` or, with a target, of the operation that makes the target and those it reads from, which
 * views the target's result and those kept upstream of it.
 */
export function planOf(workflow: SentWorkflow, target?: string): LogicalPlan {
  const executed = workflow.operations.filter(operation => operation.disabled !== true);
  const ids = new Set(executed.map(operation => operation.id));
  const results = new Map(workflow.results.map(result => [result.id, result]));
  const links = workflow.reads.flatMap(read => {
    const made = results.get(read.resource);
    if (!made || !ids.has(made.operation) || !ids.has(read.operation) || !read.port.startsWith("input-")) return [];
    return [
      {
        fromOpId: made.operation,
        fromPortId: { id: portIndex(made.port).index, internal: false },
        toOpId: read.operation,
        toPortId: { id: portIndex(read.port).index, internal: false },
      },
    ];
  });
  const viewed = executed
    .map(operation => operation.id)
    .filter(id => workflow.results.some(result => result.operation === id && result.kept));
  const whole: LogicalPlan = {
    operators: executed.map(operation => ({
      ...operation.settings,
      operatorID: operation.id,
      operatorType: operation.operatorType,
      inputPorts: operation.inputPorts,
      outputPorts: operation.outputPorts,
    })),
    links,
    opsToViewResult: viewed,
  };
  const maker = target === undefined ? undefined : results.get(target)?.operation;
  if (maker === undefined || !ids.has(maker)) return whole;
  const needed = new Set<string>();
  const visit = (id: string) => {
    if (needed.has(id)) return;
    needed.add(id);
    for (const link of links) if (link.toOpId === id) visit(link.fromOpId);
  };
  visit(maker);
  return {
    operators: whole.operators.filter(operator => needed.has(operator.operatorID as string)),
    links: links.filter(link => needed.has(link.toOpId)),
    opsToViewResult: [...new Set([...viewed.filter(id => needed.has(id)), maker])],
  };
}
