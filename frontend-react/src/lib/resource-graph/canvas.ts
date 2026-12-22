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

// What a workflow's canvas and the page around it tell each other, which the feature that draws the canvas, the
// editor and the feature that executes the workflow each know without knowing one another: the card that is open, where
// the canvas's menu was opened, a change that was refused, what changes the workflow from the canvas, and executing
// the workflow up to a result.

import type { Point } from "@/lib/workflow/model";

/** A card open on the canvas, one at a time: a result's or an operation's, by its id. */
export interface GraphOpening {
  kind: "result" | "operation";
  id: string;
}

/** Executing a workflow up to one of its results, from the feature that executes it: why it cannot now, or how to start. */
export interface ExecutionUpTo {
  /** Why the workflow cannot be executed up to the result now. */
  problem?: string;
  /** Starts the execution, if it can be started. */
  start: () => void;
}

/** Keeping a result, from its card, on a workflow the user may change: why it cannot be changed now, or how. */
export interface Keeping {
  /** Why whether the result is kept cannot be changed now: someone else is editing its operation. */
  problem?: string;
  /** Keeps the result, so that each execution that computes it makes a version of it, or ceases to keep it. */
  keep: (kept: boolean) => void;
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

/** What changes the workflow from its canvas, on a workflow the user may change. */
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
