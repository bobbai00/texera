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
import type { Size } from "@/components/floating/geometry";
import type { ExecutionUpTo, GraphOpening, Keeping } from "@/lib/resource-graph/canvas";
import type { ResultResource } from "@/lib/resource-graph/graph";
import type { Reader } from "@/lib/sign-in";
import type { OperationNode } from "@/lib/workflow/model";
import type { Collaborator } from "@/lib/workflow/presence";

/**
 * What a page that changes the graph offers on its nodes, as a workflow's does: each, where it is given, is offered on
 * the nodes it is about. Without them, nothing on the graph changes it.
 */
export interface NodeActions {
  /** Adds an operation that reads a version or a result, by its id on the graph. */
  onAddFrom?: (id: string) => void;
  /** Removes an operation, by its id, with what it makes and what reads into it. */
  onRemove?: (operationId: string) => void;
  /** Executing the workflow up to a result, by the operation that makes it and, for any but its first, its port. */
  executeUpTo?: (operationId: string, port?: string) => ExecutionUpTo;
  /** Keeping a result from its card, or ceasing to. */
  keeping?: (result: ResultResource) => Keeping;
}

/** What every node of a resource graph needs of the canvas, rather than of what it draws. */
export interface GraphCanvas extends NodeActions {
  /** The layer in front of the canvas that an open card is drawn in, once it is there. */
  front: HTMLElement | null;
  /** The room an open card is drawn in at most, in pixels on the screen: none of it is left under a docked panel. */
  cardRoom?: Size;
  opened?: GraphOpening;
  /** Opens a card, or, without one, closes the one that is open. */
  onOpen: (opened: GraphOpening | undefined) => void;
  /**
   * What the card of a result holds, by the operation that makes it and the index of its output: without it, a result
   * does not open.
   */
  result?: (operationId: string, port: number) => ReactNode;
  /** What the card of an operation holds under its name: its settings, to read or to change. */
  settings?: (operation: OperationNode) => ReactNode;
  /** What the card of an operation holds of the executions that ran it, by its id: without it, the card shows none. */
  operatorExecutions?: (operationId: string) => ReactNode;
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
