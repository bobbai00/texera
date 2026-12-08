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

import { Handle, type Node, type NodeProps, Position, useViewport } from "@xyflow/react";
import { cn } from "cn";
import { CylinderIcon, HistoryIcon } from "lucide-react";
import { type KeyboardEvent, type ReactNode, useContext, useRef } from "react";
import { createPortal } from "react-dom";
import { earlierWords, type OperatorResult } from "@/lib/execution/client";
import { formatRows } from "@/lib/format";
import { chipEvents } from "../keys";
import { CardCanvasContext } from "./card-canvas";
import { ResultCard } from "./result-card";

export interface ResultChipNodeData extends Record<string, unknown> {
  /** The operator whose result it is, and the name it goes by. */
  operatorId: string;
  name: string;
  result: OperatorResult;
}

export type ResultChipNodeType = Node<ResultChipNodeData, "result">;

/** The room between a result's chip and the card it opens, which the card's stem crosses. In pixels on the screen. */
const stem = 8;

/**
 * What the execution shown kept of an operator's output, as a chip under its card, on whose top edge a line from the
 * operator's output ends: its rows, or a visualization, which its title says whole, as the chip cuts many rows short.
 * Like a chip of what an operator reads, it is the operator's, not a part of the workflow.
 *
 * A click opens the result where it is: in a card that hangs under the chip (`ResultCard`), as large on the screen at
 * any zoom, which goes where the chip goes, and which nothing that floats over the canvas covers. The chip is lit
 * while its result is open, and a click on it, or Escape on it, closes the result again. Closing it from the card
 * gives the keyboard back to the chip.
 *
 * A result that an earlier execution kept, and that still holds for the workflow as it is, is the same chip drawn
 * quieter, with a dashed outline and a clock in place of the cylinder; its title says so, and when that one ended.
 */
export function ResultChipNode({
  id,
  data: { operatorId, name, result },
  positionAbsoluteX,
  positionAbsoluteY,
  width = 0,
  height = 0,
}: NodeProps<ResultChipNodeType>) {
  const { result: shows, openResult, onOpenResult, front } = useContext(CardCanvasContext);
  const chip = useRef<HTMLButtonElement>(null);
  const kept = result.kind === "table" ? formatRows(result.totalRows) : "Visualization";
  const earlier = earlierWords(result);
  const Icon = earlier ? HistoryIcon : CylinderIcon;
  const called = earlier ? `Earlier result of ${name}` : `Result of ${name}`;
  const open = shows !== undefined && openResult === operatorId;

  function close() {
    onOpenResult?.(undefined);
    chip.current?.focus({ preventScroll: true });
  }

  function handleKeyDown(event: KeyboardEvent) {
    if (event.key === "Escape" && open) close();
  }

  return (
    <div {...chipEvents}>
      <Handle
        type="target"
        position={Position.Top}
        isConnectable={false}
        className="opacity-0"
      />
      <button
        ref={chip}
        type="button"
        title={
          open ? `Hide the result of ${name}` : `Show the result of ${name}: ${kept}${earlier ? `. ${earlier}` : ""}`
        }
        aria-expanded={open}
        disabled={!shows}
        // A press on it is its own, not the canvas's to pan.
        className={cn(
          "nodrag nopan flex h-7.5 w-29 items-center gap-1.5 rounded-full border bg-card px-2.5 text-xs shadow-xs outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring",
          earlier ? "border-dashed border-muted-foreground/70 text-muted-foreground shadow-none" : "border-primary",
          open && "border-primary bg-accent text-foreground"
        )}
        onClick={() => onOpenResult?.(open ? undefined : operatorId)}
        onKeyDown={handleKeyDown}>
        <Icon
          aria-hidden
          className={cn("size-3.5 shrink-0", (open || !earlier) && "text-primary")}
        />
        <span className="sr-only">{called}:</span> <span className="min-w-0 truncate tabular-nums">{kept}</span>
      </button>
      {open && front && (
        <UnderChip
          front={front}
          chipId={id}
          x={positionAbsoluteX + width / 2}
          y={positionAbsoluteY + height}>
          <ResultCard
            // A table and a visualization each have their own size.
            key={result.kind}
            title={called}
            amount={kept}
            kind={result.kind}
            onClose={close}>
            {shows(operatorId)}
          </ResultCard>
        </UnderChip>
      )}
    </div>
  );
}

interface UnderChipProps {
  /** The layer it is drawn in, in front of the canvas and of what floats over it. */
  front: HTMLElement;
  /** The chip's node: the canvas finds what hangs under a chip by it. */
  chipId: string;
  /** The middle of the chip's bottom edge, where the canvas places it. */
  x: number;
  y: number;
  children: ReactNode;
}

/**
 * What hangs under a chip, centered on it and a stem's length below it. It is drawn in the layer in front of the
 * canvas, at the place the chip has on the screen: so it is as large at any zoom, goes where the chip goes when the
 * canvas is moved, and no panel that floats over the canvas covers it.
 */
function UnderChip({ front, chipId, x, y, children }: UnderChipProps) {
  const viewport = useViewport();
  // On whole pixels of the screen, so that what it holds is drawn sharp.
  const left = Math.round(x * viewport.zoom + viewport.x);
  const top = Math.round(y * viewport.zoom + viewport.y) + stem;
  return createPortal(
    <div
      data-id={chipId}
      className="pointer-events-auto absolute top-0 left-0"
      style={{ transform: `translate(${left}px, ${top}px) translate(-50%, 0)` }}>
      {children}
    </div>,
    front
  );
}
