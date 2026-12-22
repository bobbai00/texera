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

// A workflow's content read as a graph (design/workflow-graph.md, "The Shape"), as the compiler's WorkflowGraph reads
// it: an operation makes a result for each of its output ports, and reads resources into its input ports. Only the
// results an operation reads tie it to another operation: what is read is found by the ids its reads name, and a
// result's operation by its `operation`, never from the shape of an id.

import type { OperationNode, Read, ResultNode, WorkflowContent } from "../../types/workflow";

/** The results an operation makes, in the order of its output ports. */
export function resultsOf(content: WorkflowContent, operationId: string): ResultNode[] {
  const operation = content.operations.find(each => each.id === operationId);
  if (!operation) return [];
  return operation.outputPorts.flatMap(
    port => content.results.find(result => result.operation === operationId && result.port === port.portID) ?? []
  );
}

/** The reads into an operation, in the workflow's order: into one of its ports, where one is named. */
export function readsInto(content: WorkflowContent, operationId: string, port?: string): Read[] {
  return content.reads.filter(read => read.operation === operationId && (port === undefined || read.port === port));
}

/** The operation that makes a result, by the result's id; none for what is not a result of the workflow. */
export function makerOf(content: WorkflowContent, resourceId: string): string | undefined {
  return content.results.find(result => result.id === resourceId)?.operation;
}

/** The operations whose results an operation reads, each once, in the order of its reads: into one port, where named. */
export function readFrom(content: WorkflowContent, operationId: string, port?: string): string[] {
  const makers = readsInto(content, operationId, port).flatMap(read => makerOf(content, read.resource) ?? []);
  return [...new Set(makers)];
}

/** The operations that read a result of an operation, each once. */
export function readersOf(content: WorkflowContent, operationId: string): string[] {
  const made = new Set(resultsOf(content, operationId).map(result => result.id));
  return [...new Set(content.reads.filter(read => made.has(read.resource)).map(read => read.operation))];
}

/**
 * An operation and every operation it reads from, directly or through others: what executing it executes. With
 * `executed`, only through the operations an execution executes, as the compiler leaves out a disabled one and what
 * it would have given.
 */
export function upstreamOf(
  content: WorkflowContent,
  operationId: string,
  executed: (operation: OperationNode) => boolean = () => true
): Set<string> {
  const byId = new Map(content.operations.map(operation => [operation.id, operation]));
  const reached = new Set<string>();
  const pending = [operationId];
  while (pending.length > 0) {
    const next = pending.pop()!;
    const operation = byId.get(next);
    if (reached.has(next) || !operation || !executed(operation)) continue;
    reached.add(next);
    pending.push(...readFrom(content, next));
  }
  return reached;
}

/** Whether an execution executes an operation: every one that is not disabled. */
export const isExecuted = (operation: OperationNode): boolean => operation.disabled !== true;

/**
 * The operations an execution executes, in the workflow's order: up to a result, the operation that makes it and
 * those it reads from; the whole workflow, without one. A disabled operation is executed in neither.
 */
export function executedOperations(content: WorkflowContent, target?: string): string[] {
  if (target === undefined) return content.operations.filter(isExecuted).map(operation => operation.id);
  const maker = makerOf(content, target);
  if (maker === undefined) return [];
  const reached = upstreamOf(content, maker, isExecuted);
  return content.operations.filter(operation => reached.has(operation.id)).map(operation => operation.id);
}

/**
 * The operations in an order in which each comes after those it reads from, and otherwise in the workflow's order.
 * Operations that read each other in a circle come in the workflow's order.
 */
export function inReadingOrder(content: WorkflowContent): OperationNode[] {
  const byId = new Map(content.operations.map(operation => [operation.id, operation]));
  const ordered: OperationNode[] = [];
  const placed = new Set<string>();
  const visiting = new Set<string>();
  const place = (operationId: string): void => {
    const operation = byId.get(operationId);
    if (!operation || placed.has(operationId) || visiting.has(operationId)) return;
    visiting.add(operationId);
    readFrom(content, operationId).forEach(place);
    visiting.delete(operationId);
    placed.add(operationId);
    ordered.push(operation);
  };
  content.operations.forEach(operation => place(operation.id));
  return ordered;
}

/**
 * Operations that read in a circle, each reading a result of the one before it and the first a result of the last,
 * as the room and the compiler refuse them; none where there are no such operations.
 */
export function cycleIn(content: WorkflowContent): string[] | undefined {
  const state = new Map<string, "visiting" | "done">();
  const path: string[] = [];
  const visit = (operationId: string): string[] | undefined => {
    if (state.get(operationId) === "done") return undefined;
    if (state.get(operationId) === "visiting") return [...path.slice(path.indexOf(operationId)), operationId];
    state.set(operationId, "visiting");
    path.push(operationId);
    for (const reader of readersOf(content, operationId)) {
      const found = visit(reader);
      if (found) return found;
    }
    path.pop();
    state.set(operationId, "done");
    return undefined;
  };
  for (const operation of content.operations) {
    const found = visit(operation.id);
    if (found) return found;
  }
  return undefined;
}
