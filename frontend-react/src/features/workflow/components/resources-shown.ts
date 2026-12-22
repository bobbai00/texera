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

// What the editor gives the feature that draws a workflow's canvas, which it does not know: the workflow, or a version
// of it, with what the editor knows of it, and what is changed from the canvas by whoever may change the workflow.
// The canvas's own props are these, so the page that puts the two together passes the one to the other.

import type { ReactNode } from "react";
import type { OperatorProgress, OperatorResult } from "@/lib/execution/client";
import type { PortSchemas } from "@/lib/workflow/compilation";
import type { Marks } from "@/lib/workflow/diff";
import type { OperationNode, Point, WorkflowContent } from "@/lib/workflow/model";
import type { OperatorSchema } from "@/lib/workflow/operator-schema";
import type { Reader } from "@/lib/sign-in";
import type { Collaborator } from "@/lib/workflow/room";

/** A card open on the canvas, one at a time: a result's or an operation's, by its id. */
export interface GraphOpening {
  kind: "result" | "operation";
  id: string;
}

/** Executing the workflow up to an operation, from the feature that executes it: why it cannot now, or how to start. */
export interface ExecutionUpTo {
  problem?: string;
  start: () => void;
}

/** Where the canvas's menu was opened: the place on the canvas, and whether it was on what is selected. */
export interface CanvasTarget {
  at: Point;
  onSelection: boolean;
}

/** A change that was refused, and why: the canvas says so until it is closed, or another one comes. */
export interface Refusal {
  message: string;
  /** What tells one refusal from the next, such as when it was: a new one is said anew, even in the same words. */
  at: number;
}

/** What changes the workflow from its canvas. */
export interface GraphEditing {
  /** Keeps nodes, by their ids, where they were dropped. */
  onMove: (places: Record<string, Point>) => void;
  /** Has an operation read a resource, both by their ids, as a line drawn from the one to the other asks. */
  onRead: (resource: string, operation: string) => void;
  /** Removes nodes and reads, by their ids, as the Delete key asks for what is selected. */
  onDelete: (ids: string[]) => void;
  /** Adds an operation of a type at a place, as one dragged from the menu of operators and dropped there asks. */
  onAddOperation: (operatorType: string, at: Point) => void;
}

export interface ResourcesShown {
  content: WorkflowContent;
  schemas: Map<string, OperatorSchema>;
  /** The columns each operation puts out on each of its outputs, as the compiling service last said. */
  outputSchemas: PortSchemas;
  /** What each operation is doing in the execution being shown: none for a version. */
  progress?: Record<string, OperatorProgress>;
  /** What the execution being shown kept of each operation's output: none for a version. */
  results?: Record<string, OperatorResult>;
  /** What the card of a kept result holds. */
  result?: (operationId: string) => ReactNode;
  /** Others in the workflow's room: none for a version. */
  collaborators?: Collaborator[];
  /** Who reads the workflow, among whose resources a version is looked up: the user's, or, for a guest, the public. */
  reader?: Reader;
  /** An operation's settings: to change, or to read in a version, for a reader, or while someone else edits them. */
  settings: (operation: OperationNode) => ReactNode;
  /** What the canvas says while nothing is on it. */
  empty?: string;
  opened?: GraphOpening;
  onOpen: (opened: GraphOpening | undefined) => void;
  /** How each node and read differs from what it is compared with, for a version. */
  marks?: Marks;
  /** Whether a small map of the whole workflow lies over a corner of the canvas. */
  map?: boolean;
  /** What is selected: nodes and reads, by their ids. */
  selection?: readonly string[];
  /** What to select and bring into view: it is done each time this is given anew. */
  shown?: readonly string[];
  /** Where a note that is being written goes. */
  draftNote?: Point;
  refused?: Refusal;
  onDismissRefusal?: () => void;
  onSelect?: (ids: string[]) => void;
  /** What changes the workflow: none for a version, or for someone who may only view it. */
  editing?: GraphEditing;
  /** The items of the canvas's menu: none for a version. */
  menu?: (target: CanvasTarget) => ReactNode;
  onPoint?: (at: Point | undefined) => void;
  /** Executing the workflow up to a result, by the operation that makes it and, for any but its first, its port: none
   * for a version. */
  executeUpTo?: (operationId: string, port?: string) => ExecutionUpTo;
  /** Adds an operation that reads a version or a result, by its id on the canvas. */
  onAddFrom?: (id: string) => void;
  /** Removes an operation, by its id, with what it makes and what reads into it. */
  onRemove?: (operationId: string) => void;
  /** Takes a resource that no operation reads off the workflow, by its id. */
  onRemoveResource?: (id: string) => void;
}
