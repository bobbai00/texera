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

import { useViewport } from "@xyflow/react";
import type { ReactNode } from "react";
import { createPortal } from "react-dom";

/** The room between a node and the card it opens, which the card's stem crosses. In pixels on the screen. */
const stem = 8;

export interface UnderNodeProps {
  /** The layer it is drawn in, in front of the canvas and of what floats over it. */
  front: HTMLElement;
  /** The node it hangs under: the canvas finds what hangs under a node by it. */
  nodeId: string;
  /** The middle of the node's bottom edge, where the canvas places it. */
  x: number;
  y: number;
  children: ReactNode;
}

/**
 * What hangs under a node of a canvas, such as the card a result opens, centered on it and a stem's length below it.
 * It is drawn in the layer in front of the canvas, at the place the node has on the screen: so it is as large at any
 * zoom, goes where the node goes when the canvas is moved, and no panel that floats over the canvas covers it.
 */
export function UnderNode({ front, nodeId, x, y, children }: UnderNodeProps) {
  const viewport = useViewport();
  // On whole pixels of the screen, so that what it holds is drawn sharp.
  const left = Math.round(x * viewport.zoom + viewport.x);
  const top = Math.round(y * viewport.zoom + viewport.y) + stem;
  return createPortal(
    <div
      data-id={nodeId}
      className="pointer-events-auto absolute top-0 left-0"
      style={{ transform: `translate(${left}px, ${top}px) translate(-50%, 0)` }}>
      {children}
    </div>,
    front
  );
}
