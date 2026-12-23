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

// Where a node goes that is added to a workflow (design/workflow-graph.md, rule 6): beside what it reads, or what reads
// it, where nothing stands yet. Each node keeps its place, so nothing that is there moves. What a person adds on the
// canvas is placed so (edit.ts), and so is what an agent adds, a whole batch at once (placeNodes).

import { readingOrder } from "@/lib/workflow/graph";
import {
  type OperationNode,
  type Point,
  readsInto,
  resultIdOf,
  type ResultNode,
  type WorkflowContent,
} from "@/lib/workflow/model";
import { columnGap, graphSizes, rowGap } from "./layout";

interface Size {
  width: number;
  height: number;
}
type Box = Point & Size;

/** How big a node is drawn, by its kind, as the layout counts it. */
function sizeOf(content: WorkflowContent, id: string): Size {
  if (content.results.some(result => result.id === id)) return graphSizes.result;
  if (content.operations.some(operation => operation.id === id)) return graphSizes.mark;
  if (content.notes.some(note => note.id === id)) return graphSizes.note;
  return graphSizes.named;
}

/** Every node's box on the canvas. */
function boxesOf(content: WorkflowContent): Box[] {
  return [
    content.versions,
    content.externalResources,
    content.results,
    content.resultVersions,
    content.operations,
    content.notes,
  ]
    .flat()
    .map(node => ({ ...node.position, ...sizeOf(content, node.id) }));
}

const overlap = (a: Box, b: Box) =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

/** How far a box goes down, row by row, until it lies on nothing. */
function downToRoom(content: WorkflowContent, box: Box): number {
  const boxes = boxesOf(content);
  let down = 0;
  while (boxes.some(each => overlap(each, { ...box, y: box.y + down }))) down += graphSizes.result.height + rowGap;
  return down;
}

/** Where a node goes that is put on the workflow reading nothing: at its left edge, under everything on it. */
export function underEverything(content: WorkflowContent): Point {
  const boxes = boxesOf(content);
  if (boxes.length === 0) return { x: 0, y: 0 };
  return {
    x: Math.min(...boxes.map(box => box.x)),
    y: Math.max(...boxes.map(box => box.y + box.height)) + rowGap,
  };
}

/** How much higher a result stands than the mark of the operation it comes from: the two are centered on one line. */
const resultRise = (graphSizes.result.height - graphSizes.mark.height) / 2;

/**
 * The results an operation makes, one for each of its output ports, as they first stand: an operation's one result
 * right after its mark, as one unit with it, and several in a column after it.
 */
export function resultsMadeBy(operation: OperationNode): ResultNode[] {
  const { mark, stem, result } = graphSizes;
  const x = operation.position.x + mark.width + stem;
  const top = operation.position.y - resultRise;
  return operation.outputPorts.map(({ portID }, index) => ({
    id: resultIdOf(operation.id, portID),
    operation: operation.id,
    port: portID,
    kept: false,
    position: { x, y: top + index * (result.height + rowGap) },
  }));
}

/**
 * Where an operation that makes so many results goes on the canvas: its mark one column after a resource that it
 * reads, its middle as high as that one's, or under everything on the workflow where it reads none; and then lower,
 * row by row, while it or its results would lie on something.
 */
export function operationPlace(content: WorkflowContent, results: number, after?: string): Point {
  const { mark, stem, result } = graphSizes;
  const before = [content.versions, content.externalResources, content.results, content.resultVersions]
    .flat()
    .find(node => node.id === after);
  let place: Point;
  if (before) {
    const size = sizeOf(content, before.id);
    place = { x: before.position.x + size.width + columnGap, y: before.position.y + (size.height - mark.height) / 2 };
  } else {
    const under = underEverything(content);
    place = { x: under.x, y: under.y + resultRise };
  }
  const footprint = {
    x: place.x,
    y: place.y - resultRise,
    width: mark.width + stem + result.width,
    height: Math.max(1, results) * (result.height + rowGap) - rowGap,
  };
  return { x: place.x, y: place.y + downToRoom(content, footprint) };
}

/** Where a resource goes: a column before an operation that reads it, level with it, or under everything. */
function resourcePlace(content: WorkflowContent, reader: OperationNode | undefined): Point {
  const { named, mark } = graphSizes;
  const place = reader
    ? {
        x: reader.position.x - columnGap - named.width,
        y: reader.position.y - (named.height - mark.height) / 2,
      }
    : underEverything(content);
  return { x: place.x, y: place.y + downToRoom(content, { ...place, ...named }) };
}

/**
 * Which of the results and versions among these resources ends furthest to the right, or the first of those that end
 * there: what goes after it goes after them all.
 */
function furthestRight(content: WorkflowContent, resources: string[]): string | undefined {
  const nodes = [content.results, content.resultVersions, content.versions].flat();
  const ends = resources
    .flatMap(id => nodes.filter(node => node.id === id))
    .map(({ id, position }) => ({ id, end: position.x + sizeOf(content, id).width }));
  return ends.find(({ end }) => ends.every(each => each.end <= end))?.id;
}

/**
 * The workflow with the nodes that were just added to it placed, by their ids, and every other where it was. A version,
 * a version of a result or an external resource goes before the first operation that reads it, where that one was
 * there already; and an operation goes after every result and version that it reads, level with the one furthest to the
 * right, with its results after it. The operations come in the order they read one another in, so that each finds what
 * it reads in its place.
 */
export function placeNodes(content: WorkflowContent, added: ReadonlySet<string>): WorkflowContent {
  const there = <T extends { id: string }>(nodes: T[]): T[] => nodes.filter(node => !added.has(node.id));
  const placed: WorkflowContent = {
    ...content,
    versions: there(content.versions),
    externalResources: there(content.externalResources),
    resultVersions: there(content.resultVersions),
    operations: there(content.operations),
    results: there(content.results),
  };
  const placeResources = <T extends { id: string; position: Point }>(nodes: T[], into: T[]) => {
    for (const node of nodes.filter(each => added.has(each.id))) {
      const readers = content.reads.filter(read => read.resource === node.id).map(read => read.operation);
      const reader = placed.operations.find(operation => readers.includes(operation.id));
      into.push({ ...node, position: resourcePlace(placed, reader) });
    }
  };
  placeResources(content.versions, placed.versions);
  placeResources(content.externalResources, placed.externalResources);
  placeResources(content.resultVersions, placed.resultVersions);

  const operations = new Map(content.operations.map(operation => [operation.id, operation]));
  for (const id of readingOrder(content).filter(each => added.has(each))) {
    const operation = operations.get(id)!;
    const read = readsInto(content, id).map(each => each.resource);
    const position = operationPlace(placed, operation.outputPorts.length, furthestRight(placed, read));
    const standing = { ...operation, position };
    placed.operations.push(standing);
    placed.results.push(...resultsMadeBy(standing));
  }
  return placed;
}
