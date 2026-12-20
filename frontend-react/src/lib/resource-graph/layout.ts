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

// Where a resource graph is drawn: it lays itself out from left to right, as a workflow's canvas reads, each resource
// and each operation in a column after everything it is made from. An operation with one result stands right before
// it, its mark and the result one unit; one with several, or none, stands alone, and its lines leave its mark. Notes
// go under the graph, each under the operation it was nearest to on the workflow's canvas. Nothing lies on anything
// else, the name over each mark included. The places are the viewer's own: a workflow keeps none of them.

import dagre, { type Graph } from "@dagrejs/dagre";
import type { Point } from "@/lib/workflow/model";
import type { Operation, ResourceGraph } from "./graph";

/**
 * The size each element is drawn at, which the layout counts, in pixels. The canvas draws each with the width and the
 * height of Tailwind's spacing scale that is said beside it.
 */
export const graphSizes = {
  /** A dataset, a model or an external resource: a capsule (w-60, h-11). */
  named: { width: 240, height: 44 },
  /** A result: a tile (w-44, h-11). */
  result: { width: 176, height: 44 },
  /** An operation's mark, where its lines meet (size-8). */
  mark: { width: 32, height: 32 },
  /** The room above a mark for the operation's name: a line of small text, and a gap under it (h-6). */
  name: 24,
  /** The widest the name of an operation that stands alone is drawn, over its mark (w-36). */
  nameWidth: 144,
  /** The room between an operation's mark and its one result, which a short line crosses (w-6). */
  stem: 24,
  /** A note (w-56), as tall as one of a comment or two. */
  note: { width: 224, height: 96 },
};

/** The room between two columns, which the lines cross, and between two things in one column. */
const columnGap = 64;
const rowGap = 28;
/** The room between the graph and the notes under it, and between two notes side by side. */
const noteGap = 32;

/** An operation with one result, and its mark, as one unit: as wide as the mark, the stem and the result together. */
const unit = {
  width: graphSizes.mark.width + graphSizes.stem + graphSizes.result.width,
  height: graphSizes.name + graphSizes.result.height,
};
/** An operation that stands alone: its mark, under its name, which may be as wide as `nameWidth`. */
const alone = { width: graphSizes.nameWidth, height: graphSizes.name + graphSizes.mark.height };

/** The one result that an operation stands right before, as one unit with it: of one that makes exactly one. */
export function joinedResult(operation: Operation): string | undefined {
  return operation.makes.length === 1 ? operation.makes[0] : undefined;
}

/**
 * Where each element of a resource graph is drawn, by its id on the graph: each resource, the mark of each operation
 * and each note, by its top left corner, from the top left corner of the graph, where the name over a mark of the top
 * row may start.
 */
export function resourceGraphLayout(graph: ResourceGraph): Record<string, Point> {
  const layout = new dagre.graphlib.Graph();
  layout.setGraph({ rankdir: "LR", ranksep: columnGap, nodesep: rowGap });
  layout.setDefaultEdgeLabel(() => ({}));
  // The box of the layout each element stands in: a result that is one unit with its operation stands in that one's.
  const boxOf = new Map<string, string>();
  for (const operation of graph.operations) {
    const joined = joinedResult(operation);
    if (joined !== undefined) boxOf.set(joined, operation.id);
    layout.setNode(operation.id, { ...(joined === undefined ? alone : unit) });
    boxOf.set(operation.id, operation.id);
  }
  for (const node of graph.resources) {
    if (boxOf.has(node.id)) continue;
    layout.setNode(node.id, { ...(node.kind === "result" ? graphSizes.result : graphSizes.named) });
    boxOf.set(node.id, node.id);
  }
  for (const operation of graph.operations) {
    for (const { resource } of operation.reads) {
      const from = boxOf.get(resource);
      if (from !== undefined && from !== operation.id) layout.setEdge(from, operation.id);
    }
    if (joinedResult(operation) === undefined) for (const id of operation.makes) layout.setEdge(operation.id, id);
  }
  dagre.layout(layout);

  /** The top left corner of a box of the layout: dagre places its center. */
  const corner = (id: string): Point & { width: number; height: number } => {
    const { x, y, width, height } = layout.node(id) as Point & { width: number; height: number };
    return { x: x - width / 2, y: y - height / 2, width, height };
  };
  const places: Record<string, Point> = {};
  for (const node of graph.resources) {
    if (boxOf.get(node.id) === node.id) places[node.id] = round(corner(node.id));
  }
  // Under the name, a mark of a unit stands beside its result, centered on it, and a mark alone in the middle.
  const lefts: Record<string, number> = {};
  for (const operation of graph.operations) {
    const box = corner(operation.id);
    const joined = joinedResult(operation);
    const { mark, name, result, stem } = graphSizes;
    if (joined !== undefined) {
      places[operation.id] = round({ x: box.x, y: box.y + name + (result.height - mark.height) / 2 });
      places[joined] = round({ x: box.x + mark.width + stem, y: box.y + name });
    } else {
      places[operation.id] = round({ x: box.x + (box.width - mark.width) / 2, y: box.y + name });
    }
    lefts[operation.id] = box.x;
  }
  Object.assign(places, notePlaces(graph, lefts, bottomOf(layout)));
  return places;
}

/**
 * Where the notes go: in a row under the graph, each under the left edge of the operation it was nearest to, or at the
 * graph's left edge, and each after the one before it where the two would meet.
 */
function notePlaces(graph: ResourceGraph, lefts: Record<string, number>, bottom: number): Record<string, Point> {
  const top = bottom === 0 ? 0 : bottom + noteGap;
  const wanted = graph.notes
    .map(note => ({ id: note.id, x: note.near === undefined ? 0 : (lefts[note.near] ?? 0) }))
    .toSorted((a, b) => a.x - b.x);
  const places: Record<string, Point> = {};
  let free = -Infinity;
  for (const { id, x } of wanted) {
    const left = Math.max(x, free);
    places[id] = round({ x: left, y: top });
    free = left + graphSizes.note.width + noteGap;
  }
  return places;
}

/** How far down the graph's boxes reach, or 0 for a graph of none. */
function bottomOf(layout: Graph): number {
  return Math.max(
    0,
    ...layout.nodes().map(id => {
      const { y, height } = layout.node(id) as { y: number; height: number };
      return y + height / 2;
    })
  );
}

/** A place on whole pixels, as the canvas draws what is sharp. */
const round = ({ x, y }: Point): Point => ({ x: Math.round(x), y: Math.round(y) });
