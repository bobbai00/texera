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

import { createContext, type ReactNode } from "react";
import type { Reader } from "@/lib/sign-in";
import type { OperationNode, Point } from "@/lib/workflow/model";
import type { Collaborator } from "@/lib/workflow/room";

/** What is open on a resource graph, one at a time: a result's card, or an operation's, by its id on the graph. */
export interface Opened {
  kind: "result" | "operation";
  id: string;
}

/** Executing up to an operation, as a page offers it: why it cannot be done now, or else how to start it. */
export interface ExecutionUpTo {
  problem?: string;
  start: () => void;
}

/** Where the canvas's menu was opened: the place on the canvas, and whether it was on what is selected. */
export interface CanvasTarget {
  at: Point;
  onSelection: boolean;
}

/**
 * What a page that changes the graph does on it, as a workflow's does: each, where it is given, is offered on the nodes
 * it is about. Without them, nothing on the graph changes it.
 */
export interface GraphChanges {
  /** Adds an operation that reads a version or a result, by its id on the graph. */
  onAddFrom?: (id: string) => void;
  /** Removes an operation, by its id, with what it makes and what reads into it. */
  onRemove?: (operationId: string) => void;
  /** Executing the workflow up to a result, by the operation that makes it and, for any but its first, its port. */
  executeUpTo?: (operationId: string, port?: string) => ExecutionUpTo;
}

/** What every node of a resource graph needs of the canvas, rather than of what it draws. */
export interface GraphCanvas extends GraphChanges {
  /** The layer in front of the canvas that an open card is drawn in, once it is there. */
  front: HTMLElement | null;
  opened?: Opened;
  /** Opens a card, or, without one, closes the one that is open. */
  onOpen: (opened: Opened | undefined) => void;
  /** What the card of a kept result holds, by the operation that makes it: without it, a result does not open. */
  result?: (operationId: string) => ReactNode;
  /** What the card of an operation holds under its name: its settings, to read or to change. */
  settings?: (operation: OperationNode) => ReactNode;
  /** Who opens a version, among whose resources it is looked up then. */
  reader: Reader;
  /** Who else is at each node, by its id: whoever selected it, or edits the operation. */
  present: Readonly<Record<string, Collaborator[]>>;
  /** Whether nodes are moved, joined by reads and removed here: on a workflow the user may change. */
  editable: boolean;
}

export const GraphCanvasContext = createContext<GraphCanvas>({
  front: null,
  onOpen: () => {},
  reader: "user",
  present: {},
  editable: false,
});
