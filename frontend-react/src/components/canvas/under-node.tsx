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
import {
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
  type SyntheticEvent,
  useLayoutEffect,
  useRef,
} from "react";
import { createPortal } from "react-dom";
import type { Size } from "@/components/floating/geometry";
import { undoing } from "./keys";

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
  /** What opened it on the node, which the keyboard goes back to once it is gone. */
  opener: RefObject<HTMLElement | null>;
  /**
   * The most room it takes, in pixels on the screen: what it holds is as large as it would be, or as this, and scrolls
   * in it as far as it lets itself be made smaller.
   */
  room?: Size;
  children: ReactNode;
}

/** Keeps an event to what hangs under a node: the canvas and the page around it do not act on it. */
const keepOwn = (event: SyntheticEvent) => event.stopPropagation();

/** The keys that only change what a click does, as Ctrl or ⌘ held adds what is clicked to what is selected. */
const modifiers = new Set(["Control", "Meta", "Shift", "Alt"]);

/**
 * What hangs under a node of a canvas, such as the card a result opens, centered on it and a stem's length below it.
 * It is drawn in the layer in front of the canvas, at the place the node has on the screen: so it is as large at any
 * zoom, goes where the node goes when the canvas is moved, and no panel that floats over the canvas covers it.
 *
 * What is pressed, copied, cut, pasted or right-clicked in it is its own: though React hands an event on from it to the
 * node it hangs under, and so to the canvas and the page around it, none of them acts on one, as on Backspace, Ctrl+A
 * or Ctrl+X for what is selected there. Only undoing and redoing go on, to the page that undoes, and Ctrl, ⌘, Shift or
 * Alt pressed alone, which the canvas reads for what is clicked next. And once it is gone with the keyboard in it,
 * however it went, the keyboard goes back to what opened it, or, where that is gone too, as with an operation that was
 * removed, to the canvas.
 */
export function UnderNode({ front, nodeId, x, y, opener, room, children }: UnderNodeProps) {
  const viewport = useViewport();
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const held = box.current;
    const back = opener.current;
    const canvas = back?.closest<HTMLElement>(".react-flow");
    // It is still on the page here, with the keyboard in it, if it had it; what opened it may be going with it, which
    // is known once React is done.
    return () => {
      if (!held?.contains(document.activeElement)) return;
      queueMicrotask(() => (back?.isConnected ? back : canvas)?.focus({ preventScroll: true }));
    };
  }, [opener]);
  // On whole pixels of the screen, so that what it holds is drawn sharp.
  const left = Math.round(x * viewport.zoom + viewport.x);
  const top = Math.round(y * viewport.zoom + viewport.y) + stem;
  return createPortal(
    <div
      ref={box}
      data-id={nodeId}
      className="pointer-events-auto absolute top-0 left-0 flex flex-col"
      style={{
        transform: `translate(${left}px, ${top}px) translate(-50%, 0)`,
        maxWidth: room?.width,
        maxHeight: room?.height,
      }}
      onKeyDown={(event: KeyboardEvent) => {
        if (!undoing(event) && !modifiers.has(event.key)) event.stopPropagation();
      }}
      onCopy={keepOwn}
      onCut={keepOwn}
      onPaste={keepOwn}
      onContextMenu={keepOwn}>
      {children}
    </div>,
    front
  );
}
