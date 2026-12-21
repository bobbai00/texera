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

// A workflow as the services take it (api/workflow.tsp, design/workflow-graph.md): its operations, the result each
// output port makes, and the reads of those results. Until the room holds that shape (part b of step 2), the app
// holds the document it has held since stage 1, and makes this from it where it sends a workflow: each operator an
// operation, each output port's result a result, and each link a read of that result. It makes no version or
// external resource node: the app's document has none.

import type { PortDescription, WorkflowContent } from "./model";
import type { WorkflowContent as SentWorkflow } from "@/lib/contract/gen";

export type { SentWorkflow };

const origin = { x: 0, y: 0 };

/** The id of the result that output port `portID` of operator `operatorID` makes. */
export function resultIdOf(operatorID: string, portID: string): string {
  return `${operatorID}:${portID}`;
}

/** The workflow of `content`, as a run, a compile and an export send it. */
export function sentWorkflow(content: WorkflowContent): SentWorkflow {
  const ports = new Map(
    content.operators.map(operator => [
      operator.operatorID,
      new Set([...operator.inputPorts, ...operator.outputPorts].map(port => port.portID)),
    ])
  );
  const hasPort = (operatorID: string, portID: string) => ports.get(operatorID)?.has(portID) === true;
  return {
    versions: [],
    externalResources: [],
    results: content.operators.flatMap(operator =>
      operator.outputPorts.map(port => ({
        id: resultIdOf(operator.operatorID, port.portID),
        operation: operator.operatorID,
        port: port.portID,
        kept: operator.viewResult === true,
        position: content.operatorPositions[operator.operatorID] ?? origin,
      }))
    ),
    operations: content.operators.map(operator => ({
      id: operator.operatorID,
      operatorType: operator.operatorType,
      operatorVersion: operator.operatorVersion,
      ...(operator.customDisplayName !== undefined && { name: operator.customDisplayName }),
      settings: operator.operatorProperties,
      inputPorts: operator.inputPorts.map(sentPort),
      outputPorts: operator.outputPorts.map(sentPort),
      ...(operator.isDisabled === true && { disabled: true }),
      position: content.operatorPositions[operator.operatorID] ?? origin,
    })),
    // A link whose end is gone reads nothing: the services refuse a read of a result no port makes.
    reads: content.links
      .filter(
        ({ source, target }) => hasPort(source.operatorID, source.portID) && hasPort(target.operatorID, target.portID)
      )
      .map(({ linkID, source, target }) => ({
        id: linkID,
        resource: resultIdOf(source.operatorID, source.portID),
        operation: target.operatorID,
        port: target.portID,
      })),
    notes: content.commentBoxes.map(box => ({
      id: box.commentBoxID,
      comments: box.comments,
      position: box.commentBoxPosition,
    })),
    settings: {
      dataTransferBatchSize: content.settings.dataTransferBatchSize,
      ...(isExecutionMode(content.settings.executionMode) && { executionMode: content.settings.executionMode }),
    },
  };
}

/**
 * The workflow with each operation that cannot be executed disabled, as `problems` names them by id, and every
 * operation that reads a result of one, which cannot be executed either. The services leave a disabled operation out.
 */
export function executablePart(workflow: SentWorkflow, problems: Record<string, unknown>): SentWorkflow {
  const out = new Set(workflow.operations.map(operation => operation.id).filter(id => id in problems));
  const makers = new Map(workflow.results.map(result => [result.id, result.operation]));
  let grew = out.size > 0;
  while (grew) {
    grew = false;
    for (const read of workflow.reads) {
      const maker = makers.get(read.resource);
      if (maker !== undefined && out.has(maker) && !out.has(read.operation)) {
        out.add(read.operation);
        grew = true;
      }
    }
  }
  if (out.size === 0) return workflow;
  return {
    ...workflow,
    operations: workflow.operations.map(operation =>
      out.has(operation.id) ? { ...operation, disabled: true } : operation
    ),
  };
}

/**
 * The ids of a workflow's operations that are executed, each after those whose results it reads, and otherwise in
 * the workflow's order. Up to an operation, only it and those it needs, the operation last.
 */
export function upstreamFirst(workflow: SentWorkflow, upTo?: string): string[] {
  const executed = workflow.operations.filter(operation => operation.disabled !== true).map(operation => operation.id);
  // The makers of results an executed operation reads: a disabled one is left out, and what it reads with it.
  const makers = new Map(
    workflow.results.filter(result => executed.includes(result.operation)).map(result => [result.id, result.operation])
  );
  const ordered: string[] = [];
  const visiting = new Set<string>();
  const place = (id: string) => {
    if (ordered.includes(id) || visiting.has(id)) return;
    visiting.add(id);
    for (const read of workflow.reads) {
      const maker = makers.get(read.resource);
      if (read.operation === id && maker !== undefined) place(maker);
    }
    visiting.delete(id);
    ordered.push(id);
  };
  if (upTo === undefined) executed.forEach(place);
  else if (executed.includes(upTo)) place(upTo);
  return ordered;
}

function sentPort({ portID, displayName, disallowMultiInputs, isDynamicPort }: PortDescription) {
  return {
    portID,
    ...(displayName !== undefined && { displayName }),
    ...(disallowMultiInputs !== undefined && { disallowMultiInputs }),
    ...(isDynamicPort !== undefined && { isDynamicPort }),
  };
}

function isExecutionMode(mode: string | undefined): mode is "PIPELINED" | "MATERIALIZED" {
  return mode === "PIPELINED" || mode === "MATERIALIZED";
}
