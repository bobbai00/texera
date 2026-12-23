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
  type Point,
  placesOf,
  type Read,
  type WorkflowContent,
} from "@/lib/workflow/model";
import {
  externalResource,
  note,
  operation,
  piece,
  read,
  readCode,
  readFile,
  readResultVersion,
  resultVersion,
  version,
  workflowContent,
} from "@/testing/workflow";
import { columnGap, graphSizes, rowGap } from "./layout";
import { placeNodes, resultsMadeBy, underEverything } from "./places";

const { mark, named, result, stem } = graphSizes;
/** How far apart two rows of results stand, from the top of one to the top of the next. */
const row = result.height + rowGap;
/** How much higher a result stands than its operation's mark: the two are centered on one line. */
const rise = (result.height - mark.height) / 2;

/** The middle of a node, up and down. */
const middle = (place: Point, height: number) => place.y + height / 2;

/** A version of a dataset, by its ids in the catalog, in a column before the operations. */
const penguins = version("penguins", 7, 1);

describe("resultsMadeBy", () => {
  it("stands an operation's one result right after its mark, on the mark's middle, not kept", () => {
    const limit = operation("Limit", "limit", {}, { x: 100, y: 200 });

    expect(resultsMadeBy(limit)).toEqual([
      {
        id: "limit:output-0",
        operation: "limit",
        port: "output-0",
        kept: false,
        position: { x: 100 + mark.width + stem, y: 200 - (result.height - mark.height) / 2 },
      },
    ]);
    expect(middle(resultsMadeBy(limit)[0].position, result.height)).toBe(middle(limit.position, mark.height));
  });

  it("stands the results of an operation with several outputs in a column, a row apart, in the order of its outputs", () => {
    const split = operation("Split", "split", {}, { x: 100, y: 200 });

    const [first, second] = resultsMadeBy(split);

    expect([first.id, second.id]).toEqual(["split:output-0", "split:output-1"]);
    expect([first.port, second.port]).toEqual(["output-0", "output-1"]);
    expect(second.position).toEqual({ x: first.position.x, y: first.position.y + row });
  });

  it("makes nothing for an operation without outputs", () => {
    expect(resultsMadeBy({ ...operation("Limit", "sink"), outputPorts: [] })).toEqual([]);
  });
});

describe("underEverything", () => {
  it("is the top left corner of an empty workflow", () => {
    expect(underEverything(emptyContent)).toEqual({ x: 0, y: 0 });
  });

  it("is at the workflow's left edge, a row gap under the lowest of its nodes, a note's whole height included", () => {
    const note: Note = { id: "note", comments: [], position: { x: 400, y: 100 } };
    const content = { ...workflowContent([operation("CSVFileScan", "scan")], [], [penguins]), notes: [note] };

    expect(underEverything(content)).toEqual({
      x: penguins.position.x,
      y: note.position.y + graphSizes.note.height + rowGap,
    });
  });
});

describe("placeNodes", () => {
  /** A workflow, with everything on it at a place that says nothing yet. */
  const unplaced = (
    operations: OperationNode[],
    reads: Read[] = [],
    more: Partial<WorkflowContent> = {}
  ): WorkflowContent => ({ ...emptyContent, ...piece(operations, reads), ...more });
  /** Where each node of a workflow stands once these were placed on it, by the id of each. */
  const placed = (content: WorkflowContent, ...added: string[]) => placesOf(placeNodes(content, new Set(added)));

  it("puts the first operation of a workflow at its top left, with its result after it", () => {
    const content = unplaced([operation("CSVFileScan", "scan")]);

    expect(placed(content, "scan", "scan:output-0")).toEqual({
      scan: { x: 0, y: rise },
      "scan:output-0": { x: mark.width + stem, y: 0 },
    });
  });

  it("puts an operation a column after the result it reads, level with it, and moves nothing else", () => {
    const content = unplaced(
      [operation("CSVFileScan", "scan"), operation("Filter", "filter")],
      [read("scan", "filter")]
    );

    const places = placed(content, "filter", "filter:output-0");

    const before = placesOf(content);
    const x = before["scan:output-0"].x + result.width + columnGap;
    expect(places.filter).toEqual({ x, y: before["scan:output-0"].y + rise });
    expect(places["filter:output-0"]).toEqual({ x: x + mark.width + stem, y: before["scan:output-0"].y });
    expect([places.scan, places["scan:output-0"]]).toEqual([before.scan, before["scan:output-0"]]);
  });

  it("places a whole batch, each operation after what it reads, whatever order they come in", () => {
    const content = unplaced(
      [operation("Limit", "limit"), operation("Filter", "filter"), operation("CSVFileScan", "scan")],
      [read("filter", "limit"), read("scan", "filter")]
    );

    const places = placed(content, ...Object.keys(placesOf(content)));

    const unit = mark.width + stem + result.width + columnGap;
    expect(places.scan).toEqual({ x: 0, y: rise });
    expect(places.filter).toEqual({ x: unit, y: rise });
    expect(places.limit).toEqual({ x: 2 * unit, y: rise });
  });

  it("puts a second operation that reads the same result below the first, clear of it", () => {
    const content = unplaced(
      [operation("CSVFileScan", "scan"), operation("Filter", "filter"), operation("Limit", "limit")],
      [read("scan", "filter"), read("scan", "limit")]
    );

    const places = placed(content, ...Object.keys(placesOf(content)));

    expect(places.limit).toEqual({ x: places.filter.x, y: places.filter.y + row });
  });

  it("puts an operation that reads several results after the one furthest to the right, so that no line goes back", () => {
    const content = unplaced(
      [
        operation("CSVFileScan", "islands"),
        operation("CSVFileScan", "scan"),
        operation("Filter", "filter"),
        operation("HashJoin", "join"),
      ],
      [read("islands", "join", 0), read("scan", "filter"), read("filter", "join", 1)]
    );

    const places = placed(content, ...Object.keys(placesOf(content)));

    expect(places.join).toEqual({
      x: places["filter:output-0"].x + result.width + columnGap,
      y: places["filter:output-0"].y + rise,
    });
  });

  it("puts a version a column before the operation that reads it, where that one was there already", () => {
    const scan = operation("CSVFileScan", "scan");
    const content = {
      ...emptyContent,
      ...piece([scan], [readFile("penguins", "scan", "penguins.csv")], { scan: { x: 400, y: 100 } }),
      versions: [version("penguins", 7, 1)],
    };

    expect(placed(content, "penguins").penguins).toEqual({ x: 400 - columnGap - named.width, y: 100 - rise });
  });

  it("puts a version that a new operation reads at the top left, and the operation a column after it", () => {
    const content = unplaced([operation("CSVFileScan", "scan")], [readFile("penguins", "scan", "penguins.csv")], {
      versions: [version("penguins", 7, 1)],
    });

    const places = placed(content, "penguins", "scan", "scan:output-0");

    expect(places.penguins).toEqual({ x: 0, y: 0 });
    expect(places.scan).toEqual({ x: named.width + columnGap, y: rise });
  });

  it("puts an operation after the version of a result it reads, and not after the code it was made from", () => {
    const content = unplaced(
      [operation("PythonUDFV2", "udf")],
      [readCode("brainglobe", "udf", "analysis.py"), readResultVersion("counts", "udf")],
      {
        externalResources: [externalResource("brainglobe", 9, "abc123")],
        resultVersions: [resultVersion("counts", 81, 2)],
      }
    );

    const places = placed(content, "brainglobe", "counts", "udf", "udf:output-0");

    expect(places.udf).toEqual({
      x: places.counts.x + named.width + columnGap,
      y: places.counts.y + rise,
    });
    // Neither resource had a reader in its place yet: one goes under the other.
    expect(places.counts).toEqual({ x: places.brainglobe.x, y: places.brainglobe.y + named.height + rowGap });
  });

  it("puts an operation that reads nothing under everything on the workflow, a note too", () => {
    const content = unplaced([operation("CSVFileScan", "scan"), operation("CSVFileScan", "other")], [], {
      notes: [note("note", { x: 0, y: 500 })],
    });

    expect(placed(content, "other", "other:output-0").other).toEqual({
      x: 0,
      y: 500 + graphSizes.note.height + rowGap + rise,
    });
  });
});
