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

// A workflow as it is saved, edited and sent (design/workflow-graph.md): a graph of two kinds of nodes. Resources are
// the versions of datasets and models it reads, the external resources its code was made from, and the results its
// operations make; operations make results from what they read. A result names the operation and the output port that
// make it, its "makes" edge, and a read names what an operation reads and the port it reads it into, its "reads" edge.
// The shape is the contract's (api/workflow.tsp), so nothing is renamed on the way in or out.

import type {
  ExternalResourceNode,
  OperationNode,
  Point,
  Read,
  ResultNode,
  VersionNode,
  WorkflowContent,
  WorkflowSettings,
} from "@/lib/contract/gen";

export type {
  ExecutionMode,
  ExternalResourceNode,
  Note,
  NoteComment,
  OperationNode,
  Point,
  Port,
  Read,
  ResultNode,
  VersionNode,
  WorkflowContent,
  WorkflowSettings,
} from "@/lib/contract/gen";

/** A node of a workflow that an operation reads: a version, an external resource or a result. */
export type ResourceNode = VersionNode | ExternalResourceNode | ResultNode;

/** Some of a workflow, such as what is copied from it, pasted into it or added to it at once. */
export type WorkflowPiece = Omit<WorkflowContent, "settings">;

/** The settings of a new workflow, as the backend's own defaults have them (WorkflowSettings.scala). */
export const defaultSettings: WorkflowSettings = { dataTransferBatchSize: 400 };

export const emptyPiece: WorkflowPiece = {
  versions: [],
  externalResources: [],
  results: [],
  operations: [],
  reads: [],
  notes: [],
};

export const emptyContent: WorkflowContent = { ...emptyPiece, settings: defaultSettings };

/** Reads saved content: a workflow that was never saved, or saved empty, is the empty workflow. */
export function parseContent(json: string | null | undefined): WorkflowContent {
  return contentOf(json ? (JSON.parse(json) as Partial<WorkflowContent>) : {});
}

/** Saved content that was read already, with the parts that a hand-made workflow may leave out filled in. */
export function contentOf(saved: Partial<WorkflowContent>): WorkflowContent {
  return { ...emptyContent, ...saved, settings: { ...defaultSettings, ...saved.settings } };
}

/** Which side of an operation a port is on, and its place there, from its id: "input-0", "output-1". */
export function portIndex(portID: string): { side: "input" | "output"; index: number } {
  const [side, index] = portID.split("-");
  return { side: side === "output" ? "output" : "input", index: Number(index) };
}

/** The id of the result that an output port of an operation makes: the app and the agent make them so. */
export function resultIdOf(operation: string, port: string): string {
  return `${operation}:${port}`;
}

/** A new id of a node or an edge that is not an operation, which says what it is. Nothing reads it back. */
export function newNodeId(kind: "version" | "external-resource" | "read" | "note"): string {
  return `${kind}-${crypto.randomUUID()}`;
}

/** What a port that a read goes into is (WorkflowGraph.scala): what it takes, and how many. */
export type PortKind = "data" | "setting" | "parameter" | "code";

/** The ports that are not data ports, by how a read names them. */
const settingPrefix = "setting:";
const parameterPrefix = "parameter:";
export const codePort = "code";

/** The port of a setting that names a file or a version, as a scan's file: `setting:fileName`. */
export const settingPort = (key: string) => `${settingPrefix}${key}`;

/** The port of a UDF's parameter that takes a version: `parameter:<its name>`. */
export const parameterPort = (name: string) => `${parameterPrefix}${name}`;

/** The setting or the parameter a port stands for, by its key or its name: none for a data port or the code. */
export function portSetting(port: string): string | undefined {
  for (const prefix of [settingPrefix, parameterPrefix]) {
    if (port.startsWith(prefix) && port.length > prefix.length) return port.slice(prefix.length);
  }
  return undefined;
}

/** What port `port` of an operation is, if the operation has it: any setting, parameter or code, and its own inputs. */
export function kindOfPort(operation: Pick<OperationNode, "inputPorts">, port: string): PortKind | undefined {
  if (port === codePort) return "code";
  if (port.startsWith(settingPrefix) && port.length > settingPrefix.length) return "setting";
  if (port.startsWith(parameterPrefix) && port.length > parameterPrefix.length) return "parameter";
  return operation.inputPorts.some(each => each.portID === port) ? "data" : undefined;
}

/** Whether a port of a kind takes one read at most: a setting, a parameter, and a data port that says so. */
export function takesOne(operation: Pick<OperationNode, "inputPorts">, port: string): boolean {
  const kind = kindOfPort(operation, port);
  if (kind === "setting" || kind === "parameter") return true;
  return kind === "data" && operation.inputPorts.some(each => each.portID === port && each.disallowMultiInputs);
}

/** What kind of node a resource is, by where the workflow keeps it; none for an id it does not have. */
export function resourceKind(
  content: Pick<WorkflowContent, "versions" | "externalResources" | "results">,
  id: string
): "version" | "external-resource" | "result" | undefined {
  if (content.results.some(each => each.id === id)) return "result";
  if (content.versions.some(each => each.id === id)) return "version";
  if (content.externalResources.some(each => each.id === id)) return "external-resource";
  return undefined;
}

/** Every node of a workflow that has a place, by its id. */
export function placesOf(content: WorkflowPiece): Record<string, Point> {
  const places: Record<string, Point> = {};
  for (const part of [content.versions, content.externalResources, content.results, content.operations, content.notes])
    for (const node of part) places[node.id] = node.position;
  return places;
}

/** The reads of a workflow into one operation, in the workflow's order. */
export const readsInto = (content: Pick<WorkflowContent, "reads">, operation: string): Read[] =>
  content.reads.filter(read => read.operation === operation);

/** The results an operation makes, in the order of its output ports. */
export function resultsOf(content: Pick<WorkflowContent, "results">, operation: OperationNode): ResultNode[] {
  return operation.outputPorts.flatMap(
    port => content.results.find(result => result.operation === operation.id && result.port === port.portID) ?? []
  );
}
