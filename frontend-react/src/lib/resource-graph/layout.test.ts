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

import { describe, expect, it } from "vitest";
import {
  emptyContent,
  type Note,
  type OperationNode,
  placesOf,
  type Point,
  type Read,
  type VersionNode,
  type WorkflowContent,
} from "@/lib/workflow/model";
import { operation, operatorMetadata, piece, read, readFile, version, workflowContent } from "@/testing/workflow";
import { type ResourceGraph, resourceGraphOf } from "./graph";
import { graphSizes, joinedResult, resourceGraphLayout } from "./layout";

const schemas = new Map(operatorMetadata.operators.map(schema => [schema.operatorType, schema]));
const graphOf = (content: WorkflowContent) => resourceGraphOf(content, schemas);

/** Versions of three datasets, by their ids in the catalog. */
const penguins = version("penguins", 7, 1);
const islands = version("islands", 8, 2);
const birds = version("birds", 9, 1);

const scan = (id: string) => operation("CSVFileScan", id);
/** A note with nothing said in it yet, at a place on the canvas. */
const note = (id: string, x: number, y: number): Note => ({ id, comments: [], position: { x, y } });

/** A workflow of these operations, each at its place on the canvas, these reads, and the versions they read. */
function placed(
  operations: OperationNode[],
  places: Record<string, Point>,
  reads: Read[],
  versions: VersionNode[]
): WorkflowContent {
  return { ...emptyContent, ...piece(operations, reads, places), versions };
}

/** A box on the canvas, by its top left corner and its size. */
interface Box extends Point {
  width: number;
  height: number;
  id: string;
}

/**
 * Every box the graph is drawn in, as the canvas draws it at the places of the layout: each resource and each note,
 * each operation's mark, and the name over the mark, across the unit it makes with its one result or centered over a
 * mark alone.
 */
function boxesOf(graph: ResourceGraph, places: Record<string, Point>): Box[] {
  const { named, result, mark, name, nameWidth, stem, note } = graphSizes;
  const box = (id: string, size: { width: number; height: number }, at = places[id]) => ({ id, ...at, ...size });
  return [
    ...graph.resources.map(node => box(node.id, node.kind === "result" ? result : named)),
    ...graph.notes.map(each => box(each.id, note)),
    ...graph.operations.flatMap(operation => {
      const at = places[operation.id];
      const joined = joinedResult(operation) !== undefined;
      const nameAt = joined
        ? { x: at.x, y: at.y - (result.height - mark.height) / 2 - name }
        : { x: at.x + mark.width / 2 - nameWidth / 2, y: at.y - name };
      const nameSize = { width: joined ? mark.width + stem + result.width : nameWidth, height: name };
      return [box(operation.id, mark), box(`${operation.id} name`, nameSize, nameAt)];
    }),
  ];
}

/** The pairs of boxes that share some of their area. */
function overlaps(boxes: Box[]): string[] {
  return boxes.flatMap((a, index) =>
    boxes
      .slice(index + 1)
      .filter(b => Math.min(a.x + a.width, b.x + b.width) > Math.max(a.x, b.x))
      .filter(b => Math.min(a.y + a.height, b.y + b.height) > Math.max(a.y, b.y))
      .map(b => `${a.id} on ${b.id}`)
  );
}

/** The middle of a box, up and down. */
const middle = (place: Point, height: number) => place.y + height / 2;

const workflows: [string, WorkflowContent][] = [
  [
    "a chain",
    workflowContent(
      [scan("scan"), operation("Filter", "filter"), operation("Limit", "limit")],
      [readFile("penguins", "scan", "penguins.csv"), read("scan", "filter"), read("filter", "limit")],
      [penguins]
    ),
  ],
  [
    "a join of two scans of one version",
    workflowContent(
      [scan("left"), scan("right"), operation("HashJoin", "join"), operation("Limit", "limit")],
      [
        readFile("penguins", "left", "penguins.csv"),
        readFile("penguins", "right", "penguins.csv"),
        read("left", "join", 0),
        read("right", "join", 1),
        read("join", "limit"),
      ],
      [penguins]
    ),
  ],
  [
    "an operation with two outputs, each read on",
    workflowContent(
      [scan("scan"), operation("Split", "split"), operation("Limit", "train"), operation("Limit", "test")],
      [
        readFile("penguins", "scan", "penguins.csv"),
        read("scan", "split"),
        read("split", "train", 0, 0),
        read("split", "test", 0, 1),
      ],
      [penguins]
    ),
  ],
  [
    "one version read by two operations, and notes",
    {
      ...workflowContent(
        [scan("a"), scan("b")],
        [readFile("penguins", "a", "penguins.csv"), readFile("penguins", "b", "other.csv")],
        [penguins]
      ),
      notes: [0, 1, 2].map(index => note(`note${index}`, 10 * index, 100)),
    },
  ],
];

describe("resourceGraphLayout", () => {
  it("places nothing for an empty graph", () => {
    expect(resourceGraphLayout(graphOf(emptyContent))).toEqual({});
  });

  it.each(workflows)("places every element of %s, and nothing on anything else, names included", (_, content) => {
    const graph = graphOf(content);
    const places = resourceGraphLayout(graph, placesOf(content));
    const ids = [...graph.resources, ...graph.operations, ...graph.notes].map(each => each.id);

    expect(Object.keys(places).toSorted()).toEqual(ids.toSorted());
    expect(overlaps(boxesOf(graph, places))).toEqual([]);
  });

  it.each(workflows)("starts %s at the top left corner, with the room of a name over the top row", (_, content) => {
    const graph = graphOf(content);
    const places = resourceGraphLayout(graph, placesOf(content));
    const resources = new Set(graph.resources.map(node => node.id));
    // A resource has the room of a name over it, as a mark has its name.
    const boxes = boxesOf(graph, places)
      .filter(box => !box.id.startsWith("note"))
      .map(box => (resources.has(box.id) ? { ...box, y: box.y - graphSizes.name } : box));

    expect(Math.min(...boxes.map(box => box.x))).toBe(0);
    expect(Math.min(...boxes.map(box => box.y))).toBe(0);
  });

  it("runs a line straight from a version to the operation that reads it, and on to the next in the row", () => {
    const places = resourceGraphLayout(graphOf(workflows[0][1]));
    const { named, mark, result } = graphSizes;
    const line = middle(places.penguins, named.height);

    expect(middle(places.scan, mark.height)).toBe(line);
    expect(middle(places["scan:output-0"], result.height)).toBe(line);
    expect(middle(places.filter, mark.height)).toBe(line);
    expect(middle(places["limit:output-0"], result.height)).toBe(line);
  });

  it("reads from left to right: each resource after what it is made from, and an operation's mark before its result", () => {
    const places = resourceGraphLayout(graphOf(workflows[0][1]));
    const order = ["penguins", "scan", "scan:output-0", "filter", "filter:output-0", "limit"];

    for (const [before, after] of order.slice(1).map((id, index) => [order[index], id])) {
      expect(places[after].x).toBeGreaterThan(places[before].x);
    }
  });

  it("stands an operation with one result right before it, as one unit: the mark beside the result, on its middle", () => {
    const places = resourceGraphLayout(graphOf(workflows[0][1]));
    const { mark, result, stem } = graphSizes;

    for (const each of ["scan", "filter", "limit"]) {
      const [at, made] = [places[each], places[`${each}:output-0`]];
      expect(made.x - (at.x + mark.width)).toBe(stem);
      expect(middle(at, mark.height)).toBe(middle(made, result.height));
    }
  });

  it("stands an operation with two results alone, its results one under the other in the column after it", () => {
    const places = resourceGraphLayout(graphOf(workflows[2][1]));
    const [first, second] = [places["split:output-0"], places["split:output-1"]];

    expect(first.x).toBe(second.x);
    expect(first.x).toBeGreaterThan(places.split.x + graphSizes.mark.width);
    expect(Math.abs(first.y - second.y)).toBeGreaterThanOrEqual(graphSizes.result.height);
  });

  it.each<[string, WorkflowContent]>([
    [
      "in the order its reads were drawn",
      workflowContent(
        [scan("left"), scan("right"), operation("HashJoin", "join")],
        [
          readFile("penguins", "left", "penguins.csv"),
          readFile("islands", "right", "islands.csv"),
          read("left", "join", 0),
          read("right", "join", 1),
        ],
        [penguins, islands]
      ),
    ],
    [
      "when its reads and operations were drawn the other way round",
      workflowContent(
        [scan("right"), scan("left"), operation("HashJoin", "join")],
        [
          readFile("islands", "right", "islands.csv"),
          readFile("penguins", "left", "penguins.csv"),
          read("right", "join", 1),
          read("left", "join", 0),
        ],
        [islands, penguins]
      ),
    ],
  ])("stands what an operation reads in the order of its ports, from the top, %s", (_, content) => {
    const places = resourceGraphLayout(graphOf(content));

    expect(places.left.y).toBeLessThan(places.right.y);
    expect(places.penguins.y).toBeLessThan(places.islands.y);
  });

  it("stands the results an operation reads as their operations stand on the workflow's canvas, before its ports", () => {
    // The scan on the join's second port stands over the one on its first, on the workflow's canvas.
    const content = placed(
      [scan("left"), scan("right"), operation("HashJoin", "join")],
      { right: { x: 0, y: 0 }, left: { x: 0, y: 300 }, join: { x: 300, y: 0 } },
      [
        readFile("penguins", "left", "penguins.csv"),
        readFile("islands", "right", "islands.csv"),
        read("left", "join", 0),
        read("right", "join", 1),
      ],
      [penguins, islands]
    );

    const places = resourceGraphLayout(graphOf(content), placesOf(content));

    expect(places.right.y).toBeLessThan(places.left.y);
    // Without where they stand, the order of the ports.
    const portOrder = resourceGraphLayout(graphOf(content));
    expect(portOrder.left.y).toBeLessThan(portOrder.right.y);
  });

  it("stands the results of an operation in the order of its output ports, and what reads each in the same order", () => {
    const content = workflowContent(
      [operation("Limit", "test"), operation("Limit", "train"), scan("scan"), operation("Split", "split")],
      [
        read("split", "test", 0, 1),
        read("split", "train", 0, 0),
        readFile("penguins", "scan", "penguins.csv"),
        read("scan", "split"),
      ],
      [penguins]
    );

    const places = resourceGraphLayout(graphOf(content));

    expect(places["split:output-0"].y).toBeLessThan(places["split:output-1"].y);
    expect(places.train.y).toBeLessThan(places.test.y);
  });

  it("places every element when two operations read the same two results in opposite orders", () => {
    const content = workflowContent(
      [
        scan("a"),
        scan("b"),
        scan("c"),
        operation("HashJoin", "ab"),
        operation("HashJoin", "ba"),
        operation("Limit", "limit"),
      ],
      [
        readFile("penguins", "a", "penguins.csv"),
        readFile("islands", "b", "islands.csv"),
        readFile("birds", "c", "birds.csv"),
        read("a", "ab", 0),
        read("b", "ab", 1),
        read("b", "ba", 0),
        read("a", "ba", 1),
        read("c", "limit"),
      ],
      [penguins, islands, birds]
    );
    const graph = graphOf(content);

    const places = resourceGraphLayout(graph);

    for (const id of [...graph.resources, ...graph.operations].map(each => each.id)) {
      expect(Number.isFinite(places[id]?.x) && Number.isFinite(places[id]?.y), id).toBe(true);
    }
    expect(overlaps(boxesOf(graph, places))).toEqual([]);
    // The first to read them keeps its order.
    expect(places.a.y).toBeLessThan(places.b.y);
  });

  it("puts the notes under the graph, each under the operation it stands nearest to, and none on another", () => {
    // In a row, 300 apart: the scan at 0, the filter at 300, the limit at 600.
    const content = {
      ...workflows[0][1],
      notes: [note("by-limit", 610, 120), note("by-filter", 300, -100), note("also-by-filter", 320, -100)],
    };
    const graph = graphOf(content);

    const places = resourceGraphLayout(graph, placesOf(content));

    const lowest = Math.max(
      ...boxesOf(graph, places)
        .filter(box => !["by-limit", "by-filter", "also-by-filter"].includes(box.id))
        .map(box => box.y + box.height)
    );
    for (const each of ["by-limit", "by-filter", "also-by-filter"]) expect(places[each].y).toBeGreaterThan(lowest);
    expect(places["by-filter"].x).toBe(places.filter.x);
    expect(places["also-by-filter"].x).toBe(places["by-filter"].x + graphSizes.note.width + 32);
    expect(places["by-limit"].x).toBeGreaterThanOrEqual(places.limit.x);
    expect(overlaps(boxesOf(graph, places))).toEqual([]);
  });

  it("puts the notes of a workflow without operations in a row from the left", () => {
    const graph = graphOf({ ...emptyContent, notes: [note("a", 500, 0), note("b", 0, 0)] });

    expect(resourceGraphLayout(graph)).toEqual({ a: { x: 0, y: 0 }, b: { x: graphSizes.note.width + 32, y: 0 } });
  });
});
