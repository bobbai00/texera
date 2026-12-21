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

import { Subject, type Observable, type Subscription } from "rxjs";
import type {
  ExternalResourceNode,
  OperationNode,
  Point,
  ResultNode,
  VersionNode,
  WorkflowContent,
} from "../types/workflow";
import { emptyWorkflow } from "../api/workflow-api";
import { codePort } from "./util/operation-ports";
import { isExecuted, upstreamOf } from "./util/workflow-graph";

/**
 * The workflow the agent works on across a conversation, in the shape its room holds (design/workflow-graph.md): read
 * from the room, changed by the agent's tools, and written back there. Whoever subscribes, as the save of a workflow
 * that is not edited in a room, is told each time a tool changes it.
 */
export class WorkflowState {
  private content: WorkflowContent = emptyWorkflow();
  private readonly changed = new Subject<void>();
  private subscriptions: Subscription[] = [];

  /** Tells of each change a tool made. */
  getWorkflowChangedStream(): Observable<void> {
    return this.changed.asObservable();
  }

  /** The workflow as it is now: a copy, which the state does not see changed. */
  getWorkflowContent(): WorkflowContent {
    return structuredClone(this.content);
  }

  /** Takes the workflow as it was read, from its room or where it is saved: nothing was changed here to tell of. */
  setWorkflowContent(content: WorkflowContent): void {
    this.content = structuredClone(content);
  }

  /** Takes the workflow as a tool changed it, and tells of the change. */
  changeWorkflowContent(content: WorkflowContent): void {
    this.content = structuredClone(content);
    this.changed.next();
  }

  getOperations(): OperationNode[] {
    return this.content.operations;
  }

  getOperation(id: string): OperationNode | undefined {
    return this.content.operations.find(operation => operation.id === id);
  }

  getResult(id: string): ResultNode | undefined {
    return this.content.results.find(result => result.id === id);
  }

  getVersion(id: string): VersionNode | undefined {
    return this.content.versions.find(version => version.id === id);
  }

  getExternalResource(id: string): ExternalResourceNode | undefined {
    return this.content.externalResources.find(resource => resource.id === id);
  }

  /** Where a node of the workflow is: a resource, a result, an operation or a note. */
  positionOf(id: string): Point | undefined {
    const { versions, externalResources, results, operations, notes } = this.content;
    return [...versions, ...externalResources, ...results, ...operations, ...notes].find(node => node.id === id)
      ?.position;
  }

  /**
   * What executing an operation depends on: it and every operation it reads from, with their types and settings,
   * and what each of them reads, a version by its ids and the file read of it. A result stays current while this is
   * unchanged. Where code was made from is not part of it: an execution does not read it.
   */
  executionFingerprint(operationId: string): string {
    const { operations, reads, versions } = this.content;
    const executed = upstreamOf(this.content, operationId, isExecuted);
    const versionOf = new Map(versions.map(version => [version.id, `${version.rid}/${version.vno}`]));
    return stableStringify({
      operations: operations
        .filter(operation => executed.has(operation.id))
        .map(operation => [operation.id, operation.operatorType, operation.operatorVersion, operation.settings])
        .sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
      reads: reads
        .filter(read => executed.has(read.operation) && read.port !== codePort)
        .map(read => [read.operation, read.port, versionOf.get(read.resource) ?? read.resource, read.file].join(" "))
        .sort(),
    });
  }

  addSubscription(subscription: Subscription): void {
    this.subscriptions.push(subscription);
  }

  reset(): void {
    this.content = emptyWorkflow();
  }

  destroy(): void {
    for (const subscription of this.subscriptions) subscription.unsubscribe();
    this.subscriptions = [];
    this.changed.complete();
    this.reset();
  }
}

/** JSON with object keys sorted at every level, so equal values always give the same text. */
function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}
