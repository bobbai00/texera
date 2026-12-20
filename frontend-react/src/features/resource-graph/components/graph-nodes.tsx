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

// The nodes of a resource graph's canvas, as React Flow draws them: each what it is, between the invisible ends of
// its lines, and the card it opens, which hangs under it in the layer in front of the canvas (`UnderNode`).

import { Handle, type Node, type NodeProps, Position } from "@xyflow/react";
import { type KeyboardEvent, useContext, useRef } from "react";
import { ResultCard } from "@/components/canvas/result-card";
import { UnderNode } from "@/components/canvas/under-node";
import type { ExternalNode, Operation, ResultNode, VersionNode } from "@/lib/resource-graph/graph";
import type { ResultStatus } from "@/lib/resource-graph/states";
import { resultWords } from "../result-words";
import { GraphCanvasContext } from "./graph-canvas";
import { OperationCard } from "./operation-card";
import { OperationMark } from "./operation-mark";
import { ResourceCapsule } from "./resource-capsule";
import { ResultTile } from "./result-tile";

/** Where a line ends on a node: on its left edge for what comes in, its right one for what goes out. No one draws one. */
function End({ type }: { type: "source" | "target" }) {
  return (
    <Handle
      type={type}
      position={type === "target" ? Position.Left : Position.Right}
      isConnectable={false}
      className="opacity-0"
    />
  );
}

export interface CapsuleNodeData extends Record<string, unknown> {
  resource: VersionNode | ExternalNode;
}

export type CapsuleNodeType = Node<CapsuleNodeData, "capsule">;

/** A version of a dataset or of a model, or an external resource, that operations read: lines leave its right edge. */
export function CapsuleNode({ data: { resource } }: NodeProps<CapsuleNodeType>) {
  const { reader } = useContext(GraphCanvasContext);
  return (
    <>
      <ResourceCapsule
        node={resource}
        reader={reader}
      />
      <End type="source" />
    </>
  );
}

export interface TileNodeData extends Record<string, unknown> {
  result: ResultNode;
  status: ResultStatus;
  /** The name of the operation that makes it. */
  name: string;
  /** Which of its operation's outputs it is, for an operation that makes several. */
  port?: string;
  /** What an earlier execution that kept it says of it, for a result kept by one. */
  earlier?: string;
  /** Whether what is kept of it can be shown: the app reads what an operator kept of its first output alone. */
  opens: boolean;
}

export type TileNodeType = Node<TileNodeData, "tile">;

/**
 * A result, whose line from the operation that makes it ends on its left edge and whose lines to what reads it leave
 * its right one. A kept result opens what is kept of it in a card under it (`ResultCard`), one result or operation at a
 * time; closing the card gives the keyboard back to the tile.
 */
export function TileNode({
  id,
  data: { result, status, name, port, earlier, opens },
  positionAbsoluteX,
  positionAbsoluteY,
  width = 0,
  height = 0,
}: NodeProps<TileNodeType>) {
  const { front, opened, onOpen, result: shows } = useContext(GraphCanvasContext);
  const tile = useRef<HTMLButtonElement>(null);
  const openable = opens && shows !== undefined;
  const open = openable && opened?.kind === "result" && opened.id === id;

  function close() {
    onOpen(undefined);
    tile.current?.focus({ preventScroll: true });
  }

  function handleKeyDown(event: KeyboardEvent) {
    if (event.key === "Escape" && open) close();
  }

  const called = `${earlier ? "Earlier result" : "Result"} of ${name}${port ? `, ${port}` : ""}`;
  return (
    <>
      <End type="target" />
      <ResultTile
        ref={tile}
        status={status}
        name={name}
        port={port}
        earlier={earlier}
        open={open}
        onToggle={openable ? () => onOpen(open ? undefined : { kind: "result", id }) : undefined}
        onKeyDown={handleKeyDown}
      />
      <End type="source" />
      {open && front && (
        <UnderNode
          front={front}
          nodeId={id}
          x={positionAbsoluteX + width / 2}
          y={positionAbsoluteY + height}>
          <ResultCard
            // A table and a visualization each have their own size.
            key={status.visualization ? "visualization" : "table"}
            title={called}
            amount={resultWords(status).headline}
            kind={status.visualization ? "visualization" : "table"}
            onClose={close}>
            {shows?.(result.operation)}
          </ResultCard>
        </UnderNode>
      )}
    </>
  );
}

export interface MarkNodeData extends Record<string, unknown> {
  operation: Operation;
  /** The name of its operator's type. */
  typeName: string;
  /** Whether it stands right before its one result, as one unit with it. */
  joined: boolean;
}

export type MarkNodeType = Node<MarkNodeData, "mark">;

/**
 * An operation, where the lines from what it reads end and the lines to what it makes leave. It opens its operator's
 * settings, to read, in a card under it (`OperationCard`); closing the card gives the keyboard back to the mark.
 */
export function MarkNode({
  id,
  data: { operation, typeName, joined },
  positionAbsoluteX,
  positionAbsoluteY,
  width = 0,
  height = 0,
}: NodeProps<MarkNodeType>) {
  const { front, opened, onOpen, settings, present } = useContext(GraphCanvasContext);
  const mark = useRef<HTMLButtonElement>(null);
  const open = settings !== undefined && opened?.kind === "operation" && opened.id === id;

  function close() {
    onOpen(undefined);
    mark.current?.focus({ preventScroll: true });
  }

  function handleKeyDown(event: KeyboardEvent) {
    if (event.key === "Escape" && open) close();
  }

  return (
    <>
      <End type="target" />
      <OperationMark
        ref={mark}
        operation={operation}
        typeName={typeName}
        joined={joined}
        present={present[id]}
        open={open}
        onToggle={settings ? () => onOpen(open ? undefined : { kind: "operation", id }) : undefined}
        onKeyDown={handleKeyDown}
      />
      <End type="source" />
      {open && front && (
        <UnderNode
          front={front}
          nodeId={id}
          x={positionAbsoluteX + width / 2}
          y={positionAbsoluteY + height}>
          <OperationCard
            name={operation.name}
            operatorType={operation.operator.operatorType}
            typeName={typeName}
            onClose={close}>
            {settings?.(operation.operator)}
          </OperationCard>
        </UnderNode>
      )}
    </>
  );
}
