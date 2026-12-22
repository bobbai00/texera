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

// The nodes of a resource graph's canvas, as React Flow draws them: each what it is, between the ends of its lines, and
// the card it opens, which hangs under it in the layer in front of the canvas (`UnderNode`). On a workflow the user may
// change, a line is drawn from the right edge of what is read to the left edge of the operation that is to read it.

import { Handle, type Node, type NodeProps, Position } from "@xyflow/react";
import { cn } from "cn";
import { PlayIcon, PlusIcon } from "lucide-react";
import { type KeyboardEvent, type ReactNode, useContext, useId, useRef } from "react";
import { ResultCard } from "@/components/canvas/result-card";
import { UnderNode } from "@/components/canvas/under-node";
import { useResultVersionWords } from "@/components/canvas/use-result-version-words";
import { useVersionWords } from "@/components/canvas/use-version-words";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import type { Keeping } from "@/lib/resource-graph/canvas";
import type {
  ExternalResource,
  Operation,
  ResultResource,
  ResultVersionResource,
  VersionResource,
} from "@/lib/resource-graph/graph";
import type { ResultStatus } from "@/lib/resource-graph/states";
import type { Mark } from "@/lib/workflow/diff";
import { resultOpens } from "../graph-elements";
import { resultWords } from "../result-words";
import { GraphCanvasContext } from "./graph-canvas";
import { OperationCard } from "./operation-card";
import { OperationMark } from "./operation-mark";
import { ResourceCapsule } from "./resource-capsule";
import { ResultTile } from "./result-tile";

/** How what is selected on the canvas looks, whatever it is. */
const selectedLook = "border-ring ring-3 ring-ring/50";

/** How each change of a version shown looks on what it changed, and what its badge says. */
const markLooks: Record<Mark, string> = {
  added: "border-success ring-3 ring-success/25",
  changed: "border-warning ring-3 ring-warning/25",
  removed: "border-dashed border-destructive opacity-60",
};
const markNames: Record<Mark, string> = { added: "Added", changed: "Changed", removed: "Removed" };
const markBadges: Record<Mark, string> = { added: "bg-success", changed: "bg-warning", removed: "bg-destructive" };

/** The classes of what a node draws: selected, or marked with how a version shown changed it. */
const lookOf = (selected: boolean, mark: Mark | undefined) => cn(mark && markLooks[mark], selected && selectedLook);

/**
 * What a node holds: what it draws, the badge of how a version shown changed it, and the buttons that change the graph
 * from it, which show while the pointer is over the node or the keyboard is in it.
 */
function Held({ mark, children }: { mark?: Mark; children: ReactNode }) {
  return (
    <div className="group/node relative">
      {children}
      {mark && <Badge mark={mark} />}
    </div>
  );
}

/** What a version shown did to a node, over it. */
function Badge({ mark, className }: { mark: Mark; className?: string }) {
  return (
    <span
      className={cn(
        "pointer-events-none absolute -top-2.5 left-1/2 z-10 -translate-x-1/2 rounded-sm px-1.5 text-xs font-medium whitespace-nowrap text-primary-foreground",
        markBadges[mark],
        className
      )}>
      {markNames[mark]}
    </span>
  );
}

/** How a button that changes the graph from a node shows: only while the pointer is over the node or the keyboard in it. */
const seenOnDemand = cn(
  "pointer-events-none opacity-0",
  "group-hover/node:pointer-events-auto group-hover/node:opacity-100",
  "group-focus-within/node:pointer-events-auto group-focus-within/node:opacity-100"
);

/** Where a line ends on a node: on its left edge for what comes in, its right one for what goes out. */
function End({ type, connectable = false }: { type: "source" | "target"; connectable?: boolean }) {
  return (
    <Handle
      type={type}
      position={type === "target" ? Position.Left : Position.Right}
      isConnectable={connectable}
      className="opacity-0"
    />
  );
}

/**
 * The right edge of what operations read, where its lines leave. On a workflow the user may change, a line is drawn
 * from there to the operation that is to read it, and the button there adds an operation that reads it, where the page
 * adds operations.
 */
function Out({ id, what, adds = true }: { id: string; what: string; adds?: boolean }) {
  const { onAddFrom, editable } = useContext(GraphCanvasContext);
  const add = adds ? onAddFrom : undefined;
  if (!editable && !add) return <End type="source" />;
  const label = `Add an operation that reads ${what}`;
  return (
    <Handle
      type="source"
      position={Position.Right}
      isConnectable={editable}
      title={editable ? `Drag a line from here to an operation, for it to read ${what}` : undefined}
      className={cn("size-6! border-0! bg-transparent!", editable && "cursor-crosshair")}>
      {add ? (
        <Button
          variant="outline"
          size="icon-xs"
          aria-label={label}
          title={label}
          className={cn("nopan size-6 rounded-full bg-card shadow-xs", seenOnDemand)}
          onClick={() => add(id)}>
          <PlusIcon />
        </Button>
      ) : (
        <span className={cn("absolute inset-1.5 rounded-full border bg-card shadow-xs", seenOnDemand)} />
      )}
    </Handle>
  );
}

export interface CapsuleNodeData extends Record<string, unknown> {
  resource: VersionResource | ExternalResource | ResultVersionResource;
  /** How a version shown changed it. */
  mark?: Mark;
}

export type CapsuleNodeType = Node<CapsuleNodeData, "capsule">;

/**
 * A version of a dataset or of a model, a version of a result a workflow keeps, or an external resource, that
 * operations read: lines leave its right edge. An operation that reads a file of a version, or one that reads a version
 * of a result, is added from there.
 */
export function CapsuleNode({ data: { resource, mark }, selected }: NodeProps<CapsuleNodeType>) {
  const { reader } = useContext(GraphCanvasContext);
  return (
    <Held mark={mark}>
      <ResourceCapsule
        node={resource}
        reader={reader}
        className={lookOf(selected, mark)}
      />
      {resource.kind === "version" ? (
        <VersionOut resource={resource} />
      ) : resource.kind === "result-version" ? (
        <ResultVersionOut resource={resource} />
      ) : (
        <Out
          id={resource.id}
          what={resource.node.name}
          adds={false}
        />
      )}
    </Held>
  );
}

/** The right edge of a version, which says the version by the names the catalog gives it. */
function VersionOut({ resource }: { resource: VersionResource }) {
  const { reader } = useContext(GraphCanvasContext);
  const what = useVersionWords(resource.node, reader);
  return (
    <Out
      id={resource.id}
      what={what}
    />
  );
}

/** The right edge of a version of a result, which says it by the names the catalog gives it. */
function ResultVersionOut({ resource }: { resource: ResultVersionResource }) {
  const { reader } = useContext(GraphCanvasContext);
  return (
    <Out
      id={resource.id}
      what={useResultVersionWords(resource.node, reader)}
    />
  );
}

export interface TileNodeData extends Record<string, unknown> {
  result: ResultResource;
  status: ResultStatus;
  /** The name of the operation that makes it. */
  name: string;
  /** Which of its operation's outputs it is, for an operation that makes several. */
  port?: string;
  /** What an earlier execution that kept it says of it, for a result kept by one. */
  earlier?: string;
  /** How a version shown changed it. */
  mark?: Mark;
}

export type TileNodeType = Node<TileNodeData, "tile">;

/** What keeping a result does, as its switch says when the pointer rests on it. */
const keepTitle = "Keep the result: each execution that computes it anew adds a version of it";

/**
 * The switch on a result's card that keeps the result, or ceases to: one that cannot be changed now stays where the
 * keyboard goes, and says why to whoever comes to it.
 */
function KeepSwitch({ kept, keeping }: { kept: boolean; keeping: Keeping }) {
  const id = useId();
  const { problem } = keeping;
  return (
    <span
      title={problem ?? keepTitle}
      className="flex shrink-0 items-center gap-1.5 text-xs">
      <Checkbox
        id={id}
        checked={kept}
        aria-disabled={problem !== undefined}
        className="aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
        onCheckedChange={checked => keeping.keep(checked === true)}
      />
      <label
        htmlFor={id}
        className="peer-aria-disabled:opacity-50">
        Keep
      </label>
    </span>
  );
}

/**
 * A result, whose line from the operation that makes it ends on its left edge and whose lines to what reads it leave
 * its right one. It opens a card under it (`ResultCard`), one result or operation at a time, that shows what is kept of
 * it and the versions of a result the workflow keeps, and, where it can be changed, keeps it (`resultOpens`); closing
 * the card gives the keyboard back to the tile. On a page that changes the graph, an operation that reads it is added
 * from its right edge, and the workflow is executed up to it from its top.
 */
export function TileNode({
  id,
  data: { result, status, name, port, earlier, mark },
  selected,
  positionAbsoluteX,
  positionAbsoluteY,
  width = 0,
  height = 0,
}: NodeProps<TileNodeType>) {
  const { front, cardRoom, opened, onOpen, result: shows, executeUpTo, keeping } = useContext(GraphCanvasContext);
  const tile = useRef<HTMLButtonElement>(null);
  const upTo = executeUpTo?.(result.operation, result.portID);
  const keeps = keeping?.(result);
  const openable = shows !== undefined && resultOpens(result, status, keeps !== undefined);
  const open = openable && opened?.kind === "result" && opened.id === id;

  function close() {
    onOpen(undefined);
    tile.current?.focus({ preventScroll: true });
  }

  function handleKeyDown(event: KeyboardEvent) {
    if (event.key === "Escape" && open) close();
  }

  const which = `${name}${port ? `, ${port}` : ""}`;
  const called = `${earlier ? "Earlier result" : "Result"} of ${which}`;
  const execute = `Execute up to ${which}`;
  return (
    <Held mark={mark}>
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
        className={lookOf(selected, mark)}
      />
      {upTo && (
        <Button
          variant="outline"
          size="icon-xs"
          aria-label={execute}
          title={upTo.problem ?? execute}
          // One that cannot be used now stays where the keyboard goes, and says why to whoever comes to it.
          aria-disabled={upTo.problem !== undefined}
          className={cn("nopan absolute -top-3 right-2 z-10 bg-card shadow-xs", seenOnDemand)}
          onClick={upTo.problem === undefined ? upTo.start : undefined}>
          <PlayIcon />
        </Button>
      )}
      <Out
        id={id}
        what={`the result of ${which}`}
      />
      {open && front && (
        <UnderNode
          front={front}
          room={cardRoom}
          nodeId={id}
          x={positionAbsoluteX + width / 2}
          y={positionAbsoluteY + height}
          opener={tile}>
          <ResultCard
            // A table and a visualization each have their own size.
            key={status.visualization ? "visualization" : "table"}
            title={called}
            amount={resultWords(status).headline}
            kind={status.visualization ? "visualization" : "table"}
            actions={
              keeps && (
                <KeepSwitch
                  kept={result.kept}
                  keeping={keeps}
                />
              )
            }
            onClose={close}>
            {shows?.(result.operation, result.port)}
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
  /** How a version shown changed it. */
  mark?: Mark;
}

export type MarkNodeType = Node<MarkNodeData, "mark">;

/**
 * An operation, where the lines from what it reads end and the lines to what it makes leave. It opens its settings in a
 * card under it (`OperationCard`), with the executions that ran it where the page shows them; closing the card gives
 * the keyboard back to the mark. On a workflow the user may
 * change, a line drawn to its left edge has it read what the line comes from.
 */
export function MarkNode({
  id,
  data: { operation, typeName, joined, mark },
  selected,
  positionAbsoluteX,
  positionAbsoluteY,
  width = 0,
  height = 0,
}: NodeProps<MarkNodeType>) {
  const { front, cardRoom, opened, onOpen, settings, operatorExecutions, present, onRemove, editable } =
    useContext(GraphCanvasContext);
  const button = useRef<HTMLButtonElement>(null);
  const open = settings !== undefined && opened?.kind === "operation" && opened.id === id;

  function close() {
    onOpen(undefined);
    button.current?.focus({ preventScroll: true });
  }

  function handleKeyDown(event: KeyboardEvent) {
    if (event.key === "Escape" && open) close();
  }

  return (
    <>
      <End
        type="target"
        connectable={editable}
      />
      <OperationMark
        ref={button}
        operation={operation}
        typeName={typeName}
        joined={joined}
        present={present[id]}
        open={open}
        onToggle={settings ? () => onOpen(open ? undefined : { kind: "operation", id }) : undefined}
        onKeyDown={handleKeyDown}
        className={lookOf(selected, mark)}
      />
      {mark && (
        <Badge
          mark={mark}
          className="top-full mt-1"
        />
      )}
      <End type="source" />
      {open && front && (
        <UnderNode
          front={front}
          room={cardRoom}
          nodeId={id}
          x={positionAbsoluteX + width / 2}
          y={positionAbsoluteY + height}
          opener={button}>
          <OperationCard
            name={operation.name}
            operatorType={operation.node.operatorType}
            typeName={typeName}
            onClose={close}
            onRemove={onRemove && (() => onRemove(operation.id))}
            executions={operatorExecutions?.(operation.id)}>
            {settings?.(operation.node)}
          </OperationCard>
        </UnderNode>
      )}
    </>
  );
}
