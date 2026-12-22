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
// go under the graph, each under the operation it stood nearest to. Nothing lies on anything else, the name over each
// mark included. Each element has the room of a name over it, as a mark does, so that the
// middles of a row are on one line and a line between two of them runs straight. In a column, the results an operation
// reads stand in the order their operations stood from the top, or else of its ports, and the results of one that
// makes several in the order of its ports. Each node keeps its place (rule 6): this is how the canvas arranges a whole
// workflow, when someone asks it to.

import dagre, { type Graph } from "@dagrejs/dagre";
import type { Note, Point } from "@/lib/workflow/model";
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
export const columnGap = 64;
export const rowGap = 28;
/** The room between the graph and the notes under it, and between two notes side by side. */
const noteGap = 32;

/** An operation with one result, and its mark, as one unit: as wide as the mark, the stem and the result together. */
const unit = {
  width: graphSizes.mark.width + graphSizes.stem + graphSizes.result.width,
  height: graphSizes.name + graphSizes.result.height,
};
/** An operation that stands alone: its mark, under its name, which may be as wide as `nameWidth`. */
const alone = { width: graphSizes.nameWidth, height: graphSizes.name + graphSizes.mark.height };
/** A resource in a box of its own, under the room of a name, as a mark stands under its name. */
const roomed = ({ width, height }: { width: number; height: number }) => ({ width, height: graphSizes.name + height });

/** The one result that an operation stands right before, as one unit with it: of one that makes exactly one. */
export function joinedResult(operation: Operation): string | undefined {
  return operation.makes.length === 1 ? operation.makes[0] : undefined;
}

/**
 * Where each element of a resource graph is drawn, by its id on the graph: each resource, the mark of each operation
 * and each note, by its top left corner, from the top left corner of the graph, where the name over a mark of the top
 * row may start. `positions` are where the nodes stand now, by their ids: the results of operations that stand higher
 * stand higher where they are read together, and each note goes under the operation it stands nearest to.
 */
export function resourceGraphLayout(
  graph: ResourceGraph,
  positions: Record<string, Point> = {}
): Record<string, Point> {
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
    layout.setNode(node.id, roomed(node.kind === "result" ? graphSizes.result : graphSizes.named));
    boxOf.set(node.id, node.id);
  }
  for (const operation of graph.operations) {
    for (const { resource } of operation.reads) {
      const from = boxOf.get(resource);
      if (from !== undefined && from !== operation.id) layout.setEdge(from, operation.id);
    }
    if (joinedResult(operation) === undefined) for (const id of operation.makes) layout.setEdge(operation.id, id);
  }
  dagre.layout(layout, { constraints: inReadingOrder(graph, boxOf, positions) });

  /** The top left corner of a box of the layout: dagre places its center. */
  const corner = (id: string): Point & { width: number; height: number } => {
    const { x, y, width, height } = layout.node(id) as Point & { width: number; height: number };
    return { x: x - width / 2, y: y - height / 2, width, height };
  };
  const places: Record<string, Point> = {};
  for (const node of graph.resources) {
    if (boxOf.get(node.id) !== node.id) continue;
    const box = corner(node.id);
    places[node.id] = round({ x: box.x, y: box.y + graphSizes.name });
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
  Object.assign(places, notePlaces(graph, positions, lefts, bottomOf(layout)));
  return places;
}

/** Two boxes of the layout, the one that stands over the other where the two are in one column. */
interface Above {
  left: string;
  right: string;
}

/**
 * Which boxes stand over which where they share a column: the results each operation reads, in the order their
 * operators stand on the workflow's canvas from the top, and where two stand as high, in the order of the input ports
 * they are read into, and of the workflow where they are read into one; then the versions it reads; and the results of
 * one that makes several, in the order of its output ports. A pair that would turn round the ones before it, by way of
 * others, is left out: dagre leaves out of a column the boxes whose pairs go round in a circle.
 */
function inReadingOrder(graph: ResourceGraph, boxOf: Map<string, string>, positions: Record<string, Point>): Above[] {
  const madeBy = new Map(graph.resources.flatMap(node => (node.kind === "result" ? [[node.id, node.operation]] : [])));
  /** How high what is read stands: a result as high as its operator, and a version under every result. */
  const heightOf = (resource: string) => {
    const operation = madeBy.get(resource);
    return operation === undefined ? Infinity : (positions[operation]?.y ?? 0);
  };
  /** Where a port of an operation stands among its input ports: any port that reads no result after them all. */
  const placeOf = ({ node }: Operation, port: string) => {
    const place = node.inputPorts.findIndex(each => each.portID === port);
    return place < 0 ? node.inputPorts.length : place;
  };
  const under = new Map<string, string[]>();
  /** Whether a box already stands over another, by way of the pairs kept so far. */
  const over = (upper: string, lower: string, seen = new Set<string>()): boolean =>
    upper === lower ||
    (!seen.has(upper) && (seen.add(upper), (under.get(upper) ?? []).some(next => over(next, lower, seen))));
  const pairs: Above[] = [];
  const keepOrder = (boxes: string[]) => {
    const each = [...new Set(boxes)];
    for (const [index, lower] of each.entries()) {
      const upper = each[index - 1];
      if (upper === undefined || over(lower, upper) || over(upper, lower)) continue;
      under.set(upper, [...(under.get(upper) ?? []), lower]);
      pairs.push({ left: upper, right: lower });
    }
  };
  for (const operation of graph.operations) {
    // A sort keeps the order of those it finds alike: the workflow's.
    const read = operation.reads
      .flatMap(({ resource, port }) => {
        const box = boxOf.get(resource);
        return box === undefined || box === operation.id
          ? []
          : [{ box, height: heightOf(resource), place: placeOf(operation, port) }];
      })
      .toSorted((a, b) => (a.height === b.height ? a.place - b.place : a.height < b.height ? -1 : 1));
    keepOrder(read.map(({ box }) => box));
    if (joinedResult(operation) === undefined) keepOrder(operation.makes);
  }
  return pairs;
}

/**
 * Where the notes go: in a row under the graph, each under the left edge of the operation it stood nearest to, or at
 * the graph's left edge, and each after the one before it where the two would meet.
 */
function notePlaces(
  graph: ResourceGraph,
  positions: Record<string, Point>,
  lefts: Record<string, number>,
  bottom: number
): Record<string, Point> {
  const top = bottom === 0 ? 0 : bottom + noteGap;
  const wanted = graph.notes
    .map(note => {
      const near = nearest(note, graph.operations, positions);
      return { id: note.id, x: near === undefined ? 0 : (lefts[near] ?? 0) };
    })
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

/** The operation that stands nearest to a note, by its id: the first of those as near, and none of no operations. */
function nearest(note: Note, operations: { id: string }[], positions: Record<string, Point>): string | undefined {
  let found: { id: string; distance: number } | undefined;
  for (const { id } of operations) {
    const place = positions[id] ?? { x: 0, y: 0 };
    const distance = Math.hypot(place.x - note.position.x, place.y - note.position.y);
    if (!found || distance < found.distance) found = { id, distance };
  }
  return found?.id;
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
