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

import { Handle, type Node, type NodeProps, Position } from "@xyflow/react";
import { cn } from "cn";
import { CylinderIcon, HistoryIcon } from "lucide-react";
import { useContext } from "react";
import { earlierWords, type OperatorResult } from "@/lib/execution/client";
import { formatRows } from "@/lib/format";
import { chipEvents } from "../keys";
import { CardCanvasContext } from "./card-canvas";

export interface ResultChipNodeData extends Record<string, unknown> {
  /** The operator whose result it is, and the name it goes by. */
  operatorId: string;
  name: string;
  result: OperatorResult;
}

export type ResultChipNodeType = Node<ResultChipNodeData, "result">;

/**
 * What the execution shown kept of an operator's output, as a chip under its card, on whose top edge a line from the
 * operator's output ends: its rows, or a visualization, which its title says whole, as the chip cuts many rows short.
 * A click shows it. Like a chip of what an operator reads, it is the operator's, not a part of the workflow.
 *
 * A result that an earlier execution kept, and that still holds for the workflow as it is, is the same chip drawn
 * quieter, with a dashed outline and a clock in place of the cylinder; its title says so, and when that one ended.
 */
export function ResultChipNode({ data: { operatorId, name, result } }: NodeProps<ResultChipNodeType>) {
  const { onShowResult } = useContext(CardCanvasContext);
  const kept = result.kind === "table" ? formatRows(result.totalRows) : "Visualization";
  const earlier = earlierWords(result);
  const Icon = earlier ? HistoryIcon : CylinderIcon;
  return (
    <div {...chipEvents}>
      <Handle
        type="target"
        position={Position.Top}
        isConnectable={false}
        className="opacity-0"
      />
      <button
        type="button"
        title={`Show the result of ${name}: ${kept}${earlier ? `. ${earlier}` : ""}`}
        disabled={!onShowResult}
        // A press on it is its own, not the canvas's to pan.
        className={cn(
          "nodrag nopan flex h-7.5 w-29 items-center gap-1.5 rounded-full border bg-card px-2.5 text-xs shadow-xs outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring",
          earlier ? "border-dashed border-muted-foreground/70 text-muted-foreground shadow-none" : "border-primary"
        )}
        onClick={() => onShowResult?.(operatorId)}>
        <Icon
          aria-hidden
          className={cn("size-3.5 shrink-0", !earlier && "text-primary")}
        />
        <span className="sr-only">{earlier ? `Earlier result of ${name}:` : `Result of ${name}:`}</span>{" "}
        <span className="min-w-0 truncate tabular-nums">{kept}</span>
      </button>
    </div>
  );
}
