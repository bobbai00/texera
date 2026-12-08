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

import { createContext } from "react";
import type { WorkflowCanvasProps } from "./workflow-canvas";

/**
 * What an operator's card and the chips around it know of the canvas they are on, the same for every card there: how
 * much the cards say, whether the canvas is only looked at, which card is open, whether its operator was just added,
 * what it holds, what the card's buttons do, whose datasets and models a chip looks up, what the card of a result
 * holds, whose result is open, and where its card is drawn. React Flow gives a node only its own data, so the canvas
 * puts this where each of its cards and chips finds it.
 */
export interface CardCanvas extends Pick<
  WorkflowCanvasProps,
  | "density"
  | "readOnly"
  | "onPatch"
  | "editing"
  | "justAdded"
  | "openToRead"
  | "onEdit"
  | "card"
  | "executeUpTo"
  | "reader"
  | "result"
> {
  /** The operator whose result is open, in a card under its chip. One result is open at a time. */
  openResult?: string;
  /** Opens an operator's result, as a click on its chip does, or closes the one that is open. */
  onOpenResult?: (operatorId: string | undefined) => void;
  /**
   * Where the card of the open result is drawn: a layer as large as the canvas, in front of it and of the panels that
   * float over it, so that none of them covers what the user opened. A place on the canvas is the same place in it.
   */
  front?: HTMLElement | null;
}

export const CardCanvasContext = createContext<CardCanvas>({});

/**
 * The handle on the top edge of a card where the lines end from the chips of the datasets and models it reads, and of
 * the code it was made from.
 */
export const resourcesHandle = "resources";

/**
 * The parts of an operator's card that the canvas names: those that say something of the operator, which describe it
 * to whoever comes to it with the keyboard, and the open card, which Enter on its operator gives the keyboard.
 */
export type CardPart = "held" | "left-out" | "summary" | "settings" | "problem" | "execution" | "properties";

/** The id of a part of an operator's card, by which the canvas names it. */
export const cardPartId = (operatorId: string, part: CardPart) => `operator-${operatorId}-${part}`;
