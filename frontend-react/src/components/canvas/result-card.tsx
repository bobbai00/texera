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

import { cn } from "cn";
import { XIcon } from "lucide-react";
import { type KeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode, useEffect, useRef } from "react";
import { Button } from "@/components/ui/button";
import { useStoredState } from "@/components/use-stored-state";
import type { OperatorResult } from "@/lib/execution/client";

/** How large a result's card is. In pixels. */
interface ResultCardSize {
  width: number;
  height: number;
}

/**
 * A result's card until the viewer resizes one of its kind: a table's shows some eight of its rows, and a
 * visualization's a chart as tall as most are drawn, 450 pixels, whole. Then the least and the most a card is resized
 * to.
 */
const ownSizes: Record<OperatorResult["kind"], ResultCardSize> = {
  table: { width: 520, height: 400 },
  visualization: { width: 560, height: 540 },
};
const leastSize: ResultCardSize = { width: 320, height: 200 };
const mostSize: ResultCardSize = { width: 1040, height: 800 };

const within = (value: number, least: number, most: number) => Math.min(most, Math.max(least, Math.round(value)));

/** The size the browser kept, or the card's own where it kept none it can use. */
function resultCardSizeOf(kept: unknown, own: ResultCardSize): ResultCardSize {
  const { width, height } = typeof kept === "object" && kept !== null ? (kept as Record<string, unknown>) : {};
  const length = (value: unknown, ownLength: number, least: number, most: number) =>
    typeof value === "number" && Number.isFinite(value) ? within(value, least, most) : ownLength;
  return {
    width: length(width, own.width, leastSize.width, mostSize.width),
    height: length(height, own.height, leastSize.height, mostSize.height),
  };
}

/** The edges a result's card is resized by: its right one, its bottom one, and the corner between them. */
type Handle = "right" | "bottom" | "corner";

/** Where each handle is pressed: a strip that straddles its edge of the card, as a floating panel's does. */
const handleClassNames: Record<Handle, string> = {
  right: "inset-y-0 -right-1 w-3 cursor-ew-resize",
  bottom: "inset-x-0 -bottom-1 h-3 cursor-ns-resize",
  corner: "-right-1 -bottom-1 size-4 cursor-nwse-resize",
};

/** The line along an edge that says it is dragged, on the card's border: it shows under the pointer and in a drag. */
const edgeLineClassNames: Partial<Record<Handle, string>> = {
  right: "inset-y-2 right-1 w-0.5 translate-x-1/2",
  bottom: "inset-x-2 bottom-1 h-0.5 translate-y-1/2",
};

export interface ResultCardProps {
  /** Whose result it is, as the card is called. */
  title: string;
  /** How much the result holds, as its chip says it: its rows, or that it is a visualization. */
  amount: string;
  /** Whether the result is rows or a visualization: the card is as large as the viewer left one of its kind. */
  kind: OperatorResult["kind"];
  /** What its header holds before its close button, as a switch that keeps the result. */
  actions?: ReactNode;
  onClose: () => void;
  /** What the result shows: its rows, or its visualization. */
  children: ReactNode;
}

/**
 * The card a result's chip opens, which hangs under the chip, on a dashed stem: the dashed line from the operator's
 * output leads to the chip, and on to what came out of it. It says whose result it is and how much it holds, and
 * holds what another feature shows of it. It is as large on the screen at any zoom, never larger than the window, and
 * the viewer resizes it by its right and bottom edges, to one size for every table and one for every visualization,
 * which their browser keeps: it stays centered under its chip, so its left edge goes as far out as its right one is
 * dragged. It takes the keyboard when it opens, and Escape in it closes it. What is scrolled, dragged, pressed or
 * typed in it is its own, not the canvas's.
 */
export function ResultCard({ title, amount, kind, actions, onClose, children }: ResultCardProps) {
  const [size, setSize] = useStoredState(`texera.workflowCanvas.resultCard.${kind}`, kept =>
    resultCardSizeOf(kept, ownSizes[kind])
  );
  const box = useRef<HTMLElement>(null);
  useEffect(() => box.current?.focus({ preventScroll: true }), []);

  /** Follows the pointer from a press on a handle until it is let go, resizing the card as it goes. */
  function startResize(event: ReactPointerEvent<HTMLElement>, handle: Handle) {
    if (event.button !== 0) return;
    const grip = event.currentTarget;
    const [fromX, fromY] = [event.clientX, event.clientY];
    const start = size;
    const onMove = (move: PointerEvent) =>
      setSize({
        width:
          handle === "bottom"
            ? start.width
            : within(start.width + 2 * (move.clientX - fromX), leastSize.width, mostSize.width),
        height:
          handle === "right"
            ? start.height
            : within(start.height + move.clientY - fromY, leastSize.height, mostSize.height),
      });
    // The pointer is followed wherever it goes on the page, and the handle keeps it, so nothing under the pointer
    // reacts to it on the way.
    const view = grip.ownerDocument.defaultView ?? window;
    const onEnd = () => {
      view.removeEventListener("pointermove", onMove);
      view.removeEventListener("pointerup", onEnd);
      view.removeEventListener("pointercancel", onEnd);
    };
    try {
      grip.setPointerCapture(event.pointerId);
    } catch {
      // A pointer the browser does not know, as one a test makes up, is followed all the same.
    }
    view.addEventListener("pointermove", onMove);
    view.addEventListener("pointerup", onEnd);
    view.addEventListener("pointercancel", onEnd);
    // Nothing on the page is selected while the card is resized, and the canvas under it is not panned.
    event.preventDefault();
    event.stopPropagation();
  }

  function handleKeyDown(event: KeyboardEvent) {
    // An Escape that closed something in the card was that one's.
    if (event.key !== "Escape" || event.defaultPrevented) return;
    event.preventDefault();
    onClose();
  }

  return (
    <section
      ref={box}
      tabIndex={-1}
      aria-label={title}
      className="nokey relative flex max-h-svh min-h-0 max-w-full cursor-default flex-col rounded-xl border border-primary bg-popover text-popover-foreground shadow-lg outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
      style={size}
      onKeyDown={handleKeyDown}>
      <span
        aria-hidden
        data-stem
        className="absolute bottom-full left-1/2 h-2 border-l border-dashed border-primary"
      />
      <header className="flex items-center gap-2 border-b py-1 pr-1 pl-3">
        <h3
          className="min-w-0 flex-1 truncate text-sm font-medium"
          title={title}>
          {title}
        </h3>
        <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{amount}</span>
        {actions}
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="Close the result"
          onClick={onClose}>
          <XIcon />
        </Button>
      </header>
      {/* The handles reach a little out of the card, so what the card holds is clipped to its corners one level in. */}
      <div className="min-h-0 flex-1 overflow-hidden rounded-b-xl">{children}</div>
      {(["right", "bottom", "corner"] as const).map(handle => (
        <div
          key={handle}
          aria-hidden
          data-handle={handle}
          className={cn("group/handle absolute z-10 touch-none", handleClassNames[handle])}
          onPointerDown={event => startResize(event, handle)}>
          {edgeLineClassNames[handle] && (
            <span
              className={cn(
                "absolute rounded-full bg-primary opacity-0 transition-opacity group-hover/handle:opacity-100 group-active/handle:opacity-100",
                edgeLineClassNames[handle]
              )}
            />
          )}
          {handle === "bottom" && (
            <span
              data-grip
              className="absolute bottom-1 left-1/2 h-1.5 w-10 -translate-x-1/2 translate-y-1/2 rounded-full bg-muted-foreground/60 transition-colors group-hover/handle:bg-primary group-active/handle:bg-primary"
            />
          )}
        </div>
      ))}
    </section>
  );
}
