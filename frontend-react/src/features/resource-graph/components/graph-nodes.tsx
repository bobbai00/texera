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
import { cn } from "cn";
import { PlayIcon, PlusIcon } from "lucide-react";
import { type KeyboardEvent, type ReactNode, useContext, useRef } from "react";
import { ResultCard } from "@/components/canvas/result-card";
import { UnderNode } from "@/components/canvas/under-node";
import { Button } from "@/components/ui/button";
import type { ExternalNode, Operation, ResultNode, VersionNode } from "@/lib/resource-graph/graph";
import type { ResultStatus } from "@/lib/resource-graph/states";
import { resultWords } from "../result-words";
import { GraphCanvasContext } from "./graph-canvas";
import { OperationCard } from "./operation-card";
import { OperationMark } from "./operation-mark";
import { ResourceCapsule } from "./resource-capsule";
import { ResultTile } from "./result-tile";

/**
 * What a node holds: what it draws, and the buttons that change the graph from it, which show while the pointer is
 * over the node or the keyboard is in it.
 */
function Held({ children }: { children: ReactNode }) {
  return <div className="group/node relative">{children}</div>;
}

/** How a button that changes the graph from a node shows: only while the pointer is over the node or the keyboard in it. */
const seenOnDemand = cn(
  "pointer-events-none opacity-0",
  "group-hover/node:pointer-events-auto group-hover/node:opacity-100",
  "group-focus-within/node:pointer-events-auto group-focus-within/node:opacity-100"
);

/**
 * The button on a node's right edge, where its lines leave, that adds an operation reading what the node is: on a
 * page that adds operations.
 */
function AddFrom({ id, what }: { id: string; what: string }) {
  const { onAddFrom } = useContext(GraphCanvasContext);
  if (!onAddFrom) return null;
  const label = `Add an operation that reads ${what}`;
  return (
    <Button
      variant="outline"
      size="icon-xs"
      aria-label={label}
      title={label}
      className={cn(
        "nodrag nopan absolute top-1/2 -right-3 z-10 -translate-y-1/2 rounded-full bg-card shadow-xs",
        seenOnDemand
      )}
      onClick={() => onAddFrom(id)}>
      <PlusIcon />
    </Button>
  );
}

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

/**
 * A version of a dataset or of a model, or an external resource, that operations read: lines leave its right edge.
 * An operation that reads a file of a version is added from there.
 */
export function CapsuleNode({ data: { resource } }: NodeProps<CapsuleNodeType>) {
  const { reader } = useContext(GraphCanvasContext);
  return (
    <Held>
      <ResourceCapsule
        node={resource}
        reader={reader}
      />
      <End type="source" />
      {resource.kind !== "external-resource" && (
        <AddFrom
          id={resource.id}
          what={`${resource.path.name} ${resource.path.version}`}
        />
      )}
    </Held>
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
 * time; closing the card gives the keyboard back to the tile. On a page that changes the graph, an operation that reads
 * it is added from its right edge, and the workflow is executed up to it from its top.
 */
export function TileNode({
  id,
  data: { result, status, name, port, earlier, opens },
  positionAbsoluteX,
  positionAbsoluteY,
  width = 0,
  height = 0,
}: NodeProps<TileNodeType>) {
  const { front, opened, onOpen, result: shows, executeUpTo } = useContext(GraphCanvasContext);
  const tile = useRef<HTMLButtonElement>(null);
  const upTo = executeUpTo?.(result.operation);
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
  const execute = `Execute up to ${name}`;
  return (
    <Held>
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
      {upTo && (
        <Button
          variant="outline"
          size="icon-xs"
          aria-label={execute}
          title={upTo.problem ?? execute}
          // One that cannot be used now stays where the keyboard goes, and says why to whoever comes to it.
          aria-disabled={upTo.problem !== undefined}
          className={cn("nodrag nopan absolute -top-3 right-2 z-10 bg-card shadow-xs", seenOnDemand)}
          onClick={upTo.problem === undefined ? upTo.start : undefined}>
          <PlayIcon />
        </Button>
      )}
      <AddFrom
        id={id}
        what={`the result of ${name}${port ? `, ${port}` : ""}`}
      />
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
    </Held>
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
  const { front, opened, onOpen, settings, present, onRemove } = useContext(GraphCanvasContext);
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
            onClose={close}
            onRemove={onRemove && (() => onRemove(operation.id))}>
            {settings?.(operation.operator)}
          </OperationCard>
        </UnderNode>
      )}
    </>
  );
}
