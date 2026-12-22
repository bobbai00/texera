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

// Where the nodes of a workflow stand, as the app's canvas draws them (frontend-react/src/lib/resource-graph): from
// left to right, each resource and each operation in a column after what it is read from or made by. A node's
// position is its top left corner. An operation is drawn as a small mark, and its one result right after it, as one
// unit with it; one with several results has them in a column after it.

import dagre from "dagre";
import type { OperationNode, Point, ResultNode, WorkflowContent } from "../../types/workflow";
import { inReadingOrder, resultsOf } from "./workflow-graph";

/** The size of each node as the canvas draws it, in pixels (graphSizes in the app's layout.ts). */
const sizes = {
  /** A version or an external resource. */
  named: { width: 240, height: 44 },
  result: { width: 176, height: 44 },
  /** An operation's mark. */
  mark: { width: 32, height: 32 },
  /** The room over a mark for the operation's name. */
  name: 24,
  /** The widest an operation's name is drawn, over a mark that stands alone. */
  nameWidth: 144,
  /** The room between an operation's mark and its one result. */
  stem: 24,
  note: { width: 224, height: 96 },
};

/** The room between two columns, and between two nodes in one column. */
const columnGap = 64;
const rowGap = 28;

type Box = Point & { width: number; height: number };

function sizeOf(content: WorkflowContent, id: string): { width: number; height: number } {
  if (content.results.some(result => result.id === id)) return sizes.result;
  if (content.operations.some(operation => operation.id === id)) return sizes.mark;
  if (content.notes.some(note => note.id === id)) return sizes.note;
  return sizes.named;
}

/** Every node of the workflow with its place, but those left out. */
function nodesOf(
  content: WorkflowContent,
  leftOut: ReadonlySet<string> = new Set()
): { id: string; position: Point }[] {
  const { versions, externalResources, results, resultVersions, operations, notes } = content;
  return [...versions, ...externalResources, ...results, ...resultVersions, ...operations, ...notes].filter(
    node => !leftOut.has(node.id)
  );
}

function boxesOf(content: WorkflowContent, leftOut?: ReadonlySet<string>): Box[] {
  return nodesOf(content, leftOut).map(node => ({ ...node.position, ...sizeOf(content, node.id) }));
}

const overlap = (a: Box, b: Box) =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

const round = ({ x, y }: Point): Point => ({ x: Math.round(x), y: Math.round(y) });

/** The results of an operation as they stand after its mark: in a column, the first level with the mark. */
function placeResults(operation: OperationNode, results: ResultNode[]): void {
  const x = operation.position.x + sizes.mark.width + sizes.stem;
  const top = operation.position.y - (sizes.result.height - sizes.mark.height) / 2;
  results.forEach((result, index) => {
    result.position = round({ x, y: top + index * (sizes.result.height + rowGap) });
  });
}

/** Where a node goes that reads nothing placed yet: at the workflow's left edge, under everything on it. */
function underEverything(content: WorkflowContent, leftOut: ReadonlySet<string>): Point {
  const boxes = boxesOf(content, leftOut);
  if (boxes.length === 0) return { x: 0, y: 0 };
  return {
    x: Math.min(...boxes.map(box => box.x)),
    y: Math.max(...boxes.map(box => box.y + box.height)) + rowGap,
  };
}

/** Moves a footprint down, row by row, while it lies on a node that is placed. */
function clear(content: WorkflowContent, leftOut: ReadonlySet<string>, footprint: Box): number {
  const boxes = boxesOf(content, leftOut);
  let shift = 0;
  while (boxes.some(box => overlap(box, { ...footprint, y: footprint.y + shift }))) {
    shift += sizes.result.height + rowGap;
  }
  return shift;
}

/**
 * Puts nodes that were just added on the workflow, and leaves every other where it is, as on a workflow that people
 * have open and arranged. A version, an external resource or a version of a kept result goes a column before the
 * first operation that reads it, where that one stands already, or else under everything; an operation goes a column
 * after the first result, version of a kept result or version it reads, level with it, or under everything where it
 * reads none, with its results after it. Each goes lower while it would lie on something.
 */
export function placeNodes(content: WorkflowContent, ids: readonly string[]): void {
  const unplaced = new Set(ids);
  const resources = [...content.versions, ...content.externalResources, ...content.resultVersions].filter(node =>
    unplaced.has(node.id)
  );
  for (const resource of resources) {
    const reader = content.reads
      .filter(read => read.resource === resource.id && !unplaced.has(read.operation))
      .flatMap(read => content.operations.find(operation => operation.id === read.operation) ?? [])
      .at(0);
    const place = reader
      ? {
          x: reader.position.x - columnGap - sizes.named.width,
          y: reader.position.y - (sizes.named.height - sizes.mark.height) / 2,
        }
      : underEverything(content, unplaced);
    const shift = clear(content, unplaced, { ...place, ...sizes.named });
    // Placed from here: where it stood before it was placed is no place to keep clear of.
    unplaced.delete(resource.id);
    resource.position = round({ x: place.x, y: place.y + shift });
  }

  for (const operation of inReadingOrder(content).filter(each => unplaced.has(each.id))) {
    const results = resultsOf(content, operation.id);
    for (const id of [operation.id, ...results.map(result => result.id)]) unplaced.delete(id);
    // What it reads first: a result or a version of one, or else a version.
    const reads = content.reads.filter(read => read.operation === operation.id);
    const firstOf = <T extends { id: string }>(nodes: T[]) =>
      reads.flatMap(each => nodes.find(node => node.id === each.resource) ?? []).at(0);
    const before = firstOf([...content.results, ...content.resultVersions]) ?? firstOf(content.versions);
    let place: Point;
    if (before) {
      const size = sizeOf(content, before.id);
      place = {
        x: before.position.x + size.width + columnGap,
        y: before.position.y + (size.height - sizes.mark.height) / 2,
      };
    } else {
      const under = underEverything(content, new Set([...unplaced, operation.id, ...results.map(result => result.id)]));
      place = { x: under.x, y: under.y + (sizes.result.height - sizes.mark.height) / 2 };
    }
    const ports = Math.max(1, results.length);
    const footprint = {
      x: place.x,
      y: place.y - (sizes.result.height - sizes.mark.height) / 2,
      width: sizes.mark.width + sizes.stem + sizes.result.width,
      height: ports * (sizes.result.height + rowGap) - rowGap,
    };
    const leftOut = new Set([...unplaced, operation.id, ...results.map(result => result.id)]);
    const shift = clear(content, leftOut, footprint);
    operation.position = round({ x: place.x, y: place.y + shift });
    placeResults(operation, results);
  }
}

/**
 * Lays the whole workflow out anew, from left to right, as the canvas arranges a workflow when someone asks it to:
 * every version, external resource, version of a kept result, operation and result. Notes stay where they are.
 */
export function autoLayoutWorkflow(content: WorkflowContent): void {
  const { operations, versions, externalResources, resultVersions } = content;
  if (operations.length + versions.length + externalResources.length + resultVersions.length === 0) return;
  const graph = new dagre.graphlib.Graph();
  graph.setGraph({ rankdir: "LR", ranksep: columnGap, nodesep: rowGap });
  graph.setDefaultEdgeLabel(() => ({}));

  // An operation with one result is one box with it; the box of each node, by its id.
  const boxOf = new Map<string, string>();
  const unit = { width: sizes.mark.width + sizes.stem + sizes.result.width, height: sizes.name + sizes.result.height };
  const alone = { width: sizes.nameWidth, height: sizes.name + sizes.mark.height };
  const made = new Map(content.operations.map(operation => [operation.id, resultsOf(content, operation.id)]));
  for (const operation of content.operations) {
    const results = made.get(operation.id)!;
    if (results.length === 1) boxOf.set(results[0].id, operation.id);
    // A label of its own for each: dagre writes where it put the node into its label.
    graph.setNode(operation.id, { ...(results.length === 1 ? unit : alone) });
    boxOf.set(operation.id, operation.id);
  }
  for (const node of [
    ...content.versions,
    ...content.externalResources,
    ...content.resultVersions,
    ...content.results,
  ]) {
    if (boxOf.has(node.id)) continue;
    const { width, height } = sizeOf(content, node.id);
    graph.setNode(node.id, { width, height: sizes.name + height });
    boxOf.set(node.id, node.id);
  }
  for (const read of content.reads) {
    const from = boxOf.get(read.resource);
    if (from !== undefined && from !== read.operation && boxOf.has(read.operation)) graph.setEdge(from, read.operation);
  }
  for (const [operation, results] of made) {
    if (results.length !== 1) for (const result of results) graph.setEdge(operation, result.id);
  }
  dagre.layout(graph);

  /** The top left corner of a box: dagre gives its center. */
  const corner = (id: string): Box => {
    const { x, y, width, height } = graph.node(id);
    return { x: x - width / 2, y: y - height / 2, width, height };
  };
  for (const node of [
    ...content.versions,
    ...content.externalResources,
    ...content.resultVersions,
    ...content.results,
  ]) {
    if (boxOf.get(node.id) !== node.id) continue;
    const box = corner(node.id);
    node.position = round({ x: box.x, y: box.y + sizes.name });
  }
  for (const operation of content.operations) {
    const box = corner(operation.id);
    const results = made.get(operation.id)!;
    if (results.length === 1) {
      operation.position = round({
        x: box.x,
        y: box.y + sizes.name + (sizes.result.height - sizes.mark.height) / 2,
      });
      results[0].position = round({ x: box.x + sizes.mark.width + sizes.stem, y: box.y + sizes.name });
    } else {
      operation.position = round({ x: box.x + (box.width - sizes.mark.width) / 2, y: box.y + sizes.name });
    }
  }
}
