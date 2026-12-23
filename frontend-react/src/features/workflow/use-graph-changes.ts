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

import { useState } from "react";
import type { GraphEditing } from "@/lib/resource-graph/canvas";
import { newOperationPiece, operationPieceAt, type PortToRead, portsToRead } from "@/lib/resource-graph/edit";
import { resourceGraphOf } from "@/lib/resource-graph/graph";
import { resourceGraphLayout } from "@/lib/resource-graph/layout";
import { underEverything } from "@/lib/resource-graph/places";
import type { WorkflowDocument } from "@/lib/workflow/document";
import {
  newNodeId,
  type Point,
  placesOf,
  type VersionNode,
  type WorkflowContent,
  type WorkflowPiece,
} from "@/lib/workflow/model";
import { operatorName } from "@/lib/workflow/operator-name";
import type { OperatorSchema } from "@/lib/workflow/operator-schema";
import type { Collaborator } from "@/lib/workflow/presence";
import { cycleProblem } from "@/lib/workflow/rules";
import type { PutChoice } from "./components/put-resource";

interface GraphChangesOptions {
  document: WorkflowDocument;
  content: WorkflowContent;
  schemas: Map<string, OperatorSchema>;
  /** The operations someone else holds (holds.ts): a deletion leaves them as they are. */
  held: ReadonlyMap<string, Collaborator>;
  /** An operation was added, by its id: its card opens, to set it. */
  onAdded: (operationId: string) => void;
  /** A resource that is on the workflow, put there now or before, by its id: it is selected and brought into view. */
  onPut: (id: string) => void;
  /** Why a change was refused, as one that would close a cycle: the canvas says so. */
  onRefused: (problem: string) => void;
}

/** What an operation is being added from, while its type is chosen: a version, or a result by its maker's name. */
export type AddingFrom = { version: VersionNode } | { result: string };

/** A line drawn from a resource to an operation, while the port it reads into, or the file of a version, is chosen. */
export interface ReadingInto {
  /** What is read, by its id, and as a person names it: a version names itself. */
  resource: string;
  what: string;
  version?: VersionNode;
  operation: string;
  /** The name of the operation. */
  operationName: string;
  ports: PortToRead[];
}

export interface GraphChanges {
  /** What changes the workflow on its canvas: moving, drawing reads, deleting, dropping an operator there. */
  editing: GraphEditing;
  /** Adds an operation of a type, under everything, as the menu of operators asks when one is chosen there. */
  addOperator: (operatorType: string) => void;
  /** Puts a resource on the workflow, under everything, or shows the one that is there already. */
  put: (choice: PutChoice) => void;
  /** Places every node anew, each after what it reads. */
  arrange: () => void;
  /** Starts adding an operation that reads a resource, by its id on the canvas. */
  addFrom: (id: string) => void;
  adding?: AddingFrom;
  /** Adds an operation of the type chosen, which reads what it is added from: a file of it, for a version. */
  add: (operatorType: string, file?: string) => void;
  reading?: ReadingInto;
  /** Draws the read waiting for its port, into the port chosen, of the file chosen, for one that reads a file. */
  read: (port: string, file?: string) => void;
  /** Leaves what is being added or read as it is. */
  cancel: () => void;
}

/**
 * What a person changes on a workflow's canvas, through its document, with what the canvas asks of them on the way:
 * which operator an operation added from a resource is, and which input or setting a drawn line reads into. A change
 * that would break a rule of the workflow's shape (rules.ts), as one that closes a cycle, is refused, and why is said.
 */
export function useGraphChanges({
  document,
  content,
  schemas,
  held,
  onAdded,
  onPut,
  onRefused,
}: GraphChangesOptions): GraphChanges {
  /** The resource an operation is being added from, by its id, while its type is chosen. */
  const [addingFrom, setAddingFrom] = useState<string>();
  /** A line drawn from a resource to an operation, both by their ids, while the port it reads into is chosen. */
  const [drawn, setDrawn] = useState<{ resource: string; operation: string }>();

  /** Adds a piece made of one operation, with its card open, or says why it was refused. */
  function addPiece(piece: WorkflowPiece) {
    const problem = document.add(piece);
    if (problem === undefined) onAdded(piece.operations[0].id);
    else onRefused(problem);
  }

  /**
   * What a resource on the workflow is called, by its id: a version names itself, from the catalog. None for one that
   * is not on the workflow.
   */
  function nameOf(id: string): { what: string; version?: VersionNode } | undefined {
    const version = content.versions.find(each => each.id === id);
    if (version) return { what: "this version", version };
    const external = content.externalResources.find(each => each.id === id);
    if (external) return { what: external.name };
    const kept = content.resultVersions.find(each => each.id === id);
    if (kept) return { what: `version ${kept.vno} of a kept result` };
    const result = content.results.find(each => each.id === id);
    if (!result) return undefined;
    const maker = content.operations.find(each => each.id === result.operation);
    return { what: maker ? `the result of ${operatorName(maker, schemas)}` : "a result" };
  }

  /**
   * The read of a line drawn from a resource to an operation, as the workflow has them now: none once either is gone,
   * or once the operation has no input or setting left free for what is read.
   */
  function readingInto(resource: string, operationId: string): ReadingInto | undefined {
    const operation = content.operations.find(each => each.id === operationId);
    const named = nameOf(resource);
    if (!operation || !named) return undefined;
    const ports = portsToRead(content, schemas.get(operation.operatorType), resource, operation);
    if (ports.length === 0) return undefined;
    return { resource, ...named, operation: operationId, operationName: operatorName(operation, schemas), ports };
  }

  function drawRead(resource: string, operation: string, port: string, file?: string) {
    const problem = document.read({
      id: newNodeId("read"),
      resource,
      operation,
      port,
      ...(file !== undefined && { file }),
    });
    if (problem !== undefined) onRefused(problem);
  }

  const editing: GraphEditing = {
    onMove: places => document.move(places),
    onRead: (resource, operationId) => {
      const operation = content.operations.find(each => each.id === operationId);
      const named = nameOf(resource);
      if (!operation || !named) return;
      const cycle = cycleProblem(content, resource, operationId);
      if (cycle !== undefined) return onRefused(cycle);
      const ports = portsToRead(content, schemas.get(operation.operatorType), resource, operation);
      const operationName = operatorName(operation, schemas);
      if (ports.length === 0) return onRefused(`${operationName} has no input or setting free to read ${named.what}.`);
      if (ports.length === 1 && !ports[0].file) return drawRead(resource, operationId, ports[0].port);
      setDrawn({ resource, operation: operationId });
    },
    // What someone else holds stays: they change it until they are done. Where nodes stand and what reads what stay
    // anyone's to change.
    onDelete: ids => document.remove(ids.filter(id => !held.has(id))),
    onAddOperation: (operatorType, at) => {
      const schema = schemas.get(operatorType);
      if (schema) addPiece(operationPieceAt(schema, at));
    },
  };

  // What an operation is added from, and what a drawn line reads, are read from the workflow as it is now. Once someone
  // removes what either is for, it is given up for good: it does not come back with what an undo brings back.
  const from = addingFrom === undefined ? undefined : addedFrom(content, schemas, addingFrom);
  if (addingFrom !== undefined && from === undefined) setAddingFrom(undefined);
  const reading = drawn && readingInto(drawn.resource, drawn.operation);
  if (drawn && !reading) setDrawn(undefined);

  return {
    editing,
    addOperator: operatorType => {
      const schema = schemas.get(operatorType);
      if (schema) addPiece(newOperationPiece(content, schema));
    },
    put: choice => {
      const there = putAlready(content, choice);
      if (there) return onPut(there.id);
      const id = newNodeId(choice.kind);
      const problem = document.add(pieceOf(choice, id, underEverything(content)));
      if (problem === undefined) onPut(id);
      else onRefused(problem);
    },
    arrange: () => document.move(resourceGraphLayout(resourceGraphOf(content, schemas), placesOf(content))),
    addFrom: setAddingFrom,
    adding: from,
    add: (operatorType, file) => {
      const schema = schemas.get(operatorType);
      const id = addingFrom;
      setAddingFrom(undefined);
      if (!schema || id === undefined || !from) return;
      if ("version" in from) {
        if (file !== undefined) addPiece(newOperationPiece(content, schema, { version: id, file }));
      } else addPiece(newOperationPiece(content, schema, { result: id }));
    },
    reading,
    read: (port, file) => {
      if (reading) drawRead(reading.resource, reading.operation, port, file);
      setDrawn(undefined);
    },
    cancel: () => {
      setAddingFrom(undefined);
      setDrawn(undefined);
    },
  };
}

/** The node on the workflow that a choice of what to put on it is already, if one is. */
function putAlready(content: WorkflowContent, choice: PutChoice): { id: string } | undefined {
  switch (choice.kind) {
    case "version":
      return content.versions.find(each => each.rid === choice.rid && each.vno === choice.vno);
    case "result-version":
      return content.resultVersions.find(each => each.rid === choice.rid && each.vno === choice.vno);
    case "external-resource":
      return content.externalResources.find(each => each.rid === choice.rid && each.revision === choice.revision);
  }
}

/** What a choice of what to put on a workflow adds to it: the node it chose, by `id`, at `at`. */
function pieceOf(choice: PutChoice, id: string, at: Point): Partial<WorkflowPiece> {
  switch (choice.kind) {
    case "version":
      return { versions: [{ id, rid: choice.rid, vno: choice.vno, position: at }] };
    case "result-version":
      return { resultVersions: [{ id, rid: choice.rid, vno: choice.vno, position: at }] };
    case "external-resource":
      return {
        externalResources: [{ id, rid: choice.rid, name: choice.name, revision: choice.revision, position: at }],
      };
  }
}

/**
 * What an operation is added from, by its id on the canvas: a version, or a result, named by what made it, or a version
 * of a result a workflow keeps, which is read as a result is.
 */
function addedFrom(content: WorkflowContent, schemas: Map<string, OperatorSchema>, id: string): AddingFrom | undefined {
  const version = content.versions.find(each => each.id === id);
  if (version) return { version };
  const kept = content.resultVersions.find(each => each.id === id);
  if (kept) return { result: `version ${kept.vno} of a kept result` };
  const result = content.results.find(each => each.id === id);
  if (!result) return undefined;
  const maker = content.operations.find(each => each.id === result.operation);
  return { result: maker ? operatorName(maker, schemas) : "an operation" };
}
