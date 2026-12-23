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

// What the canvas of a workflow draws, as React Flow takes it: a node for each resource, operation and note, where the
// workflow keeps it, and a line for each read and from each operation to each result it makes.

import { type Edge, MarkerType } from "@xyflow/react";
import type { CSSProperties } from "react";
import type { CommentNodeType } from "@/components/canvas/comment-node";
import { earlierWords, type OperatorProgress, type OperatorResults, resultOf } from "@/lib/execution/client";
import type { GraphOpening } from "@/lib/resource-graph/canvas";
import type { Operation, ResourceGraph, ResourceNode, ResultResource } from "@/lib/resource-graph/graph";
import { joinedResult } from "@/lib/resource-graph/layout";
import type { ResultStatus } from "@/lib/resource-graph/states";
import type { Marks } from "@/lib/workflow/diff";
import type { Point } from "@/lib/workflow/model";
import { typeName } from "@/lib/workflow/operator-name";
import type { OperatorSchema } from "@/lib/workflow/operator-schema";
import type { Collaborator } from "@/lib/workflow/presence";
import type { CapsuleNodeType, MarkNodeType, TileNodeType } from "./components/graph-nodes";

export type GraphNode = CapsuleNodeType | TileNodeType | MarkNodeType | CommentNodeType;

/** The id of the note that is being written, which is on the canvas before it is on the workflow. */
export const draftNoteId = "draft-note";

/**
 * What every node is on the canvas: the keyboard goes to what it holds, a button or a link, not to the node around it,
 * which React Flow's words of how a node is selected and moved would describe.
 */
const anyNode = {
  focusable: false,
  domAttributes: { "aria-roledescription": undefined, "aria-describedby": undefined },
} as const;

/**
 * What a node is on a workflow only looked at: nothing to select, move or remove. It takes the pointer, which React
 * Flow gives no node that cannot be selected or moved.
 */
const still = {
  ...anyNode,
  selectable: false,
  draggable: false,
  deletable: false,
  connectable: false,
  style: { pointerEvents: "all" },
} as const;

/** What a node is on a workflow the user may change: they select it, move it and remove it, but for a result. */
const placed = { ...anyNode, selectable: true, draggable: true, connectable: false } as const;

/** How a line is drawn: in the muted color, dashed where what it leads to is only planned, which nothing else is. */
const lineColor = "var(--muted-foreground)";
const lineStyle = (planned: boolean): CSSProperties => ({
  stroke: lineColor,
  strokeWidth: 1.5,
  ...(planned && { strokeDasharray: "4 4" }),
});
/** A line that an operation makes along ends in an arrow at what it makes. */
const arrow = { type: MarkerType.ArrowClosed, width: 14, height: 14, color: lineColor };
/** A line that is only drawn: nothing selects or removes it, and the nodes say, in their order, what it joins. */
const lineOnly = {
  selectable: false,
  focusable: false,
  deletable: false,
  reconnectable: false,
  domAttributes: { "aria-hidden": true },
} as const;
/** How a version shown changed a read, on its line: as what it changed is marked. */
const markedLines = {
  added: { stroke: "var(--success)", strokeWidth: 2 },
  removed: { stroke: "var(--destructive)", strokeDasharray: "4 4" },
} as const;

/**
 * Whether a result's card opens: to show what is kept of it, whichever output of its operation it is; to show the
 * versions of a result the workflow keeps; or, where whether it is kept can be changed (`keepable`), to keep it.
 */
export const resultOpens = (result: ResultResource, status: ResultStatus | undefined, keepable: boolean) =>
  status?.state === "kept" || result.kept || keepable;

/** Who else is at each node, by its id: whoever selected it, and whoever edits the operation. */
export function presenceOf(collaborators: Collaborator[]): Record<string, Collaborator[]> {
  const present: Record<string, Collaborator[]> = {};
  for (const collaborator of collaborators) {
    const at = new Set(collaborator.selection);
    if (collaborator.editing) at.add(collaborator.editing.operatorId);
    for (const id of at) (present[id] ??= []).push(collaborator);
  }
  return present;
}

/** Whether what is open is still on the graph, and still opens. */
export function stillThere(
  opened: GraphOpening,
  graph: ResourceGraph,
  statuses: Record<string, ResultStatus>,
  resultsOpen: boolean,
  operationsOpen: boolean,
  keepable: boolean
): boolean {
  if (opened.kind === "operation") {
    return operationsOpen && graph.operations.some(operation => operation.id === opened.id);
  }
  const node = graph.resources.find(each => each.id === opened.id);
  return resultsOpen && node?.kind === "result" && resultOpens(node, statuses[node.id], keepable);
}

/** Each operation that makes exactly one result and that result, both ways: the two move as one. */
export function partnersOf(graph: ResourceGraph): Map<string, string> {
  const partners = new Map<string, string>();
  for (const operation of graph.operations) {
    const joined = joinedResult(operation);
    if (joined === undefined) continue;
    partners.set(operation.id, joined);
    partners.set(joined, operation.id);
  }
  return partners;
}

export interface Drawn {
  graph: ResourceGraph;
  places: Record<string, Point>;
  statuses: Record<string, ResultStatus>;
  results: Record<string, OperatorResults> | undefined;
  schemas: Map<string, OperatorSchema>;
  marks: Marks | undefined;
  editable: boolean;
  /** Where a note that is being written goes. */
  draftNote: Point | undefined;
}

/** The nodes of the canvas, each where the workflow keeps it. */
export function nodesOf({ graph, places, statuses, results, schemas, marks, editable, draftNote }: Drawn): GraphNode[] {
  const operations = new Map(graph.operations.map(operation => [operation.id, operation]));
  const at = (id: string) => places[id] ?? { x: 0, y: 0 };
  const kept = editable ? placed : still;
  const nodes: GraphNode[] = [];
  for (const resource of graph.resources) {
    const mark = marks?.[resource.id];
    if (resource.kind !== "result") {
      nodes.push({ ...kept, id: resource.id, type: "capsule", position: at(resource.id), data: { resource, mark } });
      continue;
    }
    const operation = operations.get(resource.operation)!;
    const status = statuses[resource.id];
    const result = resultOf(results, operation.id, resource.port);
    const earlier = result && status.state === "kept" ? earlierWords(result) : undefined;
    nodes.push({
      ...kept,
      // A result goes with the operation that makes it, and is not removed alone.
      deletable: false,
      id: resource.id,
      type: "tile",
      position: at(resource.id),
      data: {
        result: resource,
        status,
        name: operation.name,
        // Of several outputs, each says which it is: by the name its operation gives it, or by its place.
        ...(operation.makes.length > 1 && { port: resource.portName || `Output ${resource.port + 1}` }),
        ...(earlier && { earlier }),
        mark,
      },
    });
  }
  for (const operation of graph.operations) {
    nodes.push({
      ...kept,
      id: operation.id,
      type: "mark",
      position: at(operation.id),
      data: {
        operation,
        typeName: typeName(operation.node.operatorType, schemas),
        joined: joinedResult(operation) !== undefined,
        mark: marks?.[operation.id],
      },
    });
  }
  for (const note of graph.notes) {
    nodes.push({
      ...kept,
      id: note.id,
      type: "comment",
      position: at(note.id),
      ariaLabel: `Comment by ${note.comments.at(0)?.creatorName ?? "nobody"}`,
      data: { comments: note.comments },
    });
  }
  if (draftNote) {
    nodes.push({
      ...still,
      id: draftNoteId,
      type: "comment",
      position: draftNote,
      selected: true,
      ariaLabel: "New comment",
      data: { comments: [] },
    });
  }
  return nodes;
}

/** What a resource is called where a read of it is named. */
function readWords(resource: ResourceNode | undefined, operations: Map<string, Operation>): string {
  if (resource?.kind === "external-resource") return resource.node.name;
  if (resource?.kind === "result") return `the result of ${operations.get(resource.operation)?.name ?? "an operation"}`;
  if (resource?.kind === "result-version") return `version ${resource.node.vno} of a kept result`;
  return "a version";
}

/**
 * The lines of the canvas: from each resource an operation reads to the operation, and from the operation to each
 * result it makes, with an arrow. The line to a result that is one unit with its operation is the short straight one
 * between them. A line is dashed where it leads to what is only planned: an operation none of whose results was made,
 * and a result not made yet. On a workflow the user may change, a read is selected and removed as its line, which the
 * keyboard goes to: Enter or Space selects it there, as React Flow's words for it say, and Delete removes it.
 */
export function edgesOf(
  { graph, statuses, marks, editable }: Pick<Drawn, "graph" | "statuses" | "marks" | "editable">,
  progress: Record<string, OperatorProgress> | undefined
): Edge[] {
  const operations = new Map(graph.operations.map(operation => [operation.id, operation]));
  const resources = new Map(graph.resources.map(resource => [resource.id, resource]));
  const planned = (operation: Operation) =>
    operation.makes.length > 0
      ? operation.makes.every(id => statuses[id]?.state === "planned")
      : operation.disabled || progress?.[operation.id] === undefined;
  const edges: Edge[] = [];
  for (const operation of graph.operations) {
    const reading = lineStyle(planned(operation));
    for (const read of operation.reads) {
      const mark = marks?.[read.id];
      edges.push({
        ...(editable
          ? {
              selectable: true,
              deletable: true,
              focusable: true,
              reconnectable: false,
              ariaLabel: `${operation.name} reads ${readWords(resources.get(read.resource), operations)}`,
            }
          : lineOnly),
        id: read.id,
        source: read.resource,
        target: operation.id,
        type: "smoothstep",
        style: { ...reading, ...(mark && mark !== "changed" && markedLines[mark]) },
      });
    }
    const joined = joinedResult(operation);
    for (const made of operation.makes) {
      edges.push({
        ...lineOnly,
        id: `made:${operation.id}->${made}`,
        source: operation.id,
        target: made,
        type: made === joined ? "straight" : "smoothstep",
        style: lineStyle(statuses[made]?.state === "planned"),
        markerEnd: arrow,
      });
    }
  }
  return edges;
}
