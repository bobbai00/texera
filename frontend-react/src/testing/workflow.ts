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

import { resourceGraphOf } from "@/lib/resource-graph/graph";
import { resourceGraphLayout } from "@/lib/resource-graph/layout";
import { resultsMadeBy } from "@/lib/resource-graph/places";
import {
  codePort,
  emptyContent,
  type ExternalResourceNode,
  type Note,
  type NoteComment,
  type OperationNode,
  parameterPort,
  placesOf,
  type Point,
  type Read,
  resultIdOf,
  type ResultVersionNode,
  settingPort,
  type VersionNode,
  type WorkflowContent,
  type WorkflowPiece,
} from "@/lib/workflow/model";
import { newOperation, type OperatorMetadata, type OperatorSchema } from "@/lib/workflow/operator-schema";
import type { UdfParameter } from "@/lib/workflow/udf-parameters";
import metadata from "./fixtures/operator-metadata.json";

/** Fourteen operator types exactly as a Texera backend describes them, with the whole tree of menu groups. */
export const operatorMetadata = metadata as unknown as OperatorMetadata;

export function schemaOf(operatorType: string): OperatorSchema {
  const schema = operatorMetadata.operators.find(candidate => candidate.operatorType === operatorType);
  if (!schema) throw new Error(`The test fixture has no operator type ${operatorType}.`);
  return schema;
}

/** A new operation of a type, with an id that reads well in a test, such as "scan", and these settings. */
export function operation(
  operatorType: string,
  id: string,
  settings: Record<string, unknown> = {},
  position: Point = { x: 0, y: 0 }
): OperationNode {
  const made = newOperation(schemaOf(operatorType), position, id);
  return { ...made, settings: { ...made.settings, ...settings } };
}

/** A read of the result of an output port of one operation into an input port of another. */
export function read(from: string, to: string, inputPort = 0, outputPort = 0): Read {
  return {
    id: `${from}->${to}:${inputPort}`,
    resource: resultIdOf(from, `output-${outputPort}`),
    operation: to,
    port: `input-${inputPort}`,
  };
}

/** A version of a dataset or a model on a workflow, by its ids in the catalog. */
export function version(id: string, rid: number, vno: number, position: Point = { x: -300, y: 0 }): VersionNode {
  return { id, rid, vno, position };
}

/** A read of a file of a version into the setting of an operation that names the file it reads. */
export function readFile(from: string, to: string, file: string, setting = "fileName"): Read {
  return { id: `${from}->${to}:${setting}`, resource: from, operation: to, port: settingPort(setting), file };
}

/**
 * A parameter of a UDF that takes a version of a dataset or a model, as the UDF keeps it among its settings: it holds
 * no value, as the version is read into its port.
 */
export function versionParameter(name: string, inputType: "dataset" | "model" = "model"): UdfParameter {
  return { attribute: { attributeName: name, attributeType: "string" }, value: "", inputType };
}

/** A read of a whole version into a parameter of a UDF that takes one, by the parameter's name. */
export function readParameter(from: string, to: string, parameter: string): Read {
  return { id: `${from}->${to}:${parameter}`, resource: from, operation: to, port: parameterPort(parameter) };
}

/** A read of a version of a result a workflow keeps into an input port of an operation, as a result is read. */
export function readResultVersion(from: string, to: string, inputPort = 0): Read {
  return { id: `${from}->${to}:${inputPort}`, resource: from, operation: to, port: `input-${inputPort}` };
}

/** A version of a result a workflow keeps, by its ids, which a data port reads. */
export function resultVersion(
  id: string,
  rid: number,
  vno: number,
  position: Point = { x: -300, y: 200 }
): ResultVersionNode {
  return { id, rid, vno, position };
}

/** An external resource on a workflow, at a commit, by its id in the catalog and the name it had when put on. */
export function externalResource(
  id: string,
  rid: number,
  revision: string,
  name = "brainglobe-utils",
  position: Point = { x: -300, y: 100 }
): ExternalResourceNode {
  return { id, rid, name, revision, position };
}

/** A read of a file of an external resource into an operation's code, as its code was made from that file. */
export function readCode(from: string, to: string, file: string, symbol?: string): Read {
  return {
    id: `${from}->${to}:code:${file}`,
    resource: from,
    operation: to,
    port: codePort,
    file,
    ...(symbol !== undefined && { symbol }),
  };
}

/** A note on a workflow, at a place, with these comments. */
export function note(id: string, position: Point, ...comments: NoteComment[]): Note {
  return { id, comments, position };
}

/**
 * A workflow of these operations, in a row from left to right, each with the results it makes, these reads, and the
 * versions they read, in a column before the row.
 */
export function workflowContent(
  operations: OperationNode[],
  reads: Read[] = [],
  versions: VersionNode[] = []
): WorkflowContent {
  return { ...emptyContent, ...piece(operations, reads), versions };
}

/** A piece of a workflow, to add to a document: these operations, each at its place or in the row, and these reads. */
export function piece(
  operations: OperationNode[],
  reads: Read[] = [],
  places: Record<string, Point> = {}
): WorkflowPiece {
  const placed = operations.map((each, index) => ({ ...each, position: places[each.id] ?? { x: index * 300, y: 0 } }));
  return {
    versions: [],
    externalResources: [],
    results: placed.flatMap(resultsMadeBy),
    resultVersions: [],
    operations: placed,
    reads,
    notes: [],
  };
}

/** A workflow with each node where "Arrange the workflow" puts it, as someone who arranged it keeps it. */
export function arranged(content: WorkflowContent): WorkflowContent {
  const schemas = new Map(operatorMetadata.operators.map(schema => [schema.operatorType, schema]));
  const places = resourceGraphLayout(resourceGraphOf(content, schemas), placesOf(content));
  const placed = <T extends { id: string; position: Point }>(nodes: T[]) =>
    nodes.map(node => ({ ...node, position: places[node.id] ?? node.position }));
  return {
    ...content,
    versions: placed(content.versions),
    externalResources: placed(content.externalResources),
    results: placed(content.results),
    resultVersions: placed(content.resultVersions),
    operations: placed(content.operations),
    notes: placed(content.notes),
  };
}
