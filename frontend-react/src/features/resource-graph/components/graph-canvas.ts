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
import type { Operator } from "@/lib/workflow/model";
import type { Collaborator } from "@/lib/workflow/room";

/** What is open on a resource graph, one at a time: a result's card, or an operation's, by its id on the graph. */
export interface Opened {
  kind: "result" | "operation";
  id: string;
}

/** What every node of a resource graph needs of the canvas, rather than of what it draws. */
export interface GraphCanvas {
  /** The layer in front of the canvas that an open card is drawn in, once it is there. */
  front: HTMLElement | null;
  opened?: Opened;
  /** Opens a card, or, without one, closes the one that is open. */
  onOpen: (opened: Opened | undefined) => void;
  /** What the card of a kept result holds, by its operator: without it, a result does not open. */
  result?: (operatorId: string) => ReactNode;
  /** What the card of an operation holds under its name: its operator's settings, to read. */
  settings?: (operator: Operator) => ReactNode;
  /** Who opens a version, among whose resources it is looked up then. */
  reader: Reader;
  /** Who else is at each operation, by its id: whoever selected its operator, or edits it. */
  present: Readonly<Record<string, Collaborator[]>>;
}

export const GraphCanvasContext = createContext<GraphCanvas>({
  front: null,
  onOpen: () => {},
  reader: "user",
  present: {},
});
