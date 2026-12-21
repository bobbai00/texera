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
  codePort,
  emptyContent,
  emptyPiece,
  type ExternalResourceNode,
  type Note,
  type OperationNode,
  type Point,
  parameterPort,
  type Read,
  type WorkflowContent,
  type WorkflowPiece,
} from "@/lib/workflow/model";
import { fileSetting } from "@/lib/workflow/resources";
import { shapeProblems } from "@/lib/workflow/rules";
import { operation, piece, read, readFile, schemaOf, version, workflowContent } from "@/testing/workflow";
import {
  cycleThrough,
  newOperationPiece,
  operationPieceAt,
  portsToRead,
  resultsMadeBy,
  underEverything,
  whyNotFrom,
} from "./edit";
import { columnGap, graphSizes, rowGap } from "./layout";

const { mark, named, result, stem } = graphSizes;
/** How far apart two rows of results stand, from the top of one to the top of the next. */
const row = result.height + rowGap;

/** The middle of a node, up and down. */
const middle = (place: Point, height: number) => place.y + height / 2;

/** A version of a dataset and one of a model, by their ids in the catalog, in a column before the operations. */
const penguins = version("penguins", 7, 1);
const resnet = version("resnet", 12, 3, { x: -300, y: 100 });
/** A repository that code can be made from, at a commit. */
const brainglobe: ExternalResourceNode = {
  id: "brainglobe",
  rid: 9,
  name: "brainglobe",
  revision: "abc123",
  position: { x: -300, y: 200 },
};

/** A Python UDF whose code declares a parameter that takes a version of a model, and one that takes a number. */
const udf = (id: string) =>
  operation("PythonUDFV2", id, {
    uiParameters: [
      { attribute: { attributeName: "weights", attributeType: "string" }, value: "", inputType: "model" },
      { attribute: { attributeName: "count", attributeType: "integer" }, value: "5" },
    ],
  });

/** A read of a resource into a port of an operation that is not one of its inputs: a parameter or its code. */
const readInto = (resource: string, into: string, port: string, more: Partial<Read> = {}): Read => ({
  id: `${resource}->${into}:${port}`,
  resource,
  operation: into,
  port,
  ...more,
});

/** A workflow with a piece added to it, as the document adds one. */
function withPiece(content: WorkflowContent, added: WorkflowPiece): WorkflowContent {
  return {
    ...content,
    versions: [...content.versions, ...added.versions],
    externalResources: [...content.externalResources, ...added.externalResources],
    results: [...content.results, ...added.results],
    operations: [...content.operations, ...added.operations],
    reads: [...content.reads, ...added.reads],
    notes: [...content.notes, ...added.notes],
  };
}

/** A workflow of these operations, each at its place, these reads, and the versions they read. */
function placed(
  operations: OperationNode[],
  places: Record<string, Point>,
  reads: Read[] = [],
  versions = [penguins]
): WorkflowContent {
  return { ...emptyContent, ...piece(operations, reads, places), versions };
}

describe("whyNotFrom", () => {
  it("lets a type read a result where it has an input, and a version where it reads a file", () => {
    expect(whyNotFrom(schemaOf("Filter"), { kind: "result" })).toBeUndefined();
    expect(whyNotFrom(schemaOf("CSVFileScan"), { kind: "result" })).toBe("It reads no input.");
    expect(whyNotFrom(schemaOf("CSVFileScan"), { kind: "version" })).toBeUndefined();
    expect(whyNotFrom(schemaOf("Filter"), { kind: "version" })).toBe("It reads no file.");
  });
});

describe("fileSetting", () => {
  it("names the setting a scan reads its file by, and none of a type that reads no file", () => {
    expect(fileSetting(schemaOf("CSVFileScan"))).toBe("fileName");
    expect(fileSetting(schemaOf("Filter"))).toBeUndefined();
  });
});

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

describe("operationPieceAt", () => {
  it("is a new operation of a type at a place, with the results it makes and nothing else", () => {
    const added = operationPieceAt(schemaOf("Split"), { x: 40, y: 80 });

    const [split] = added.operations;
    expect(added.operations).toHaveLength(1);
    expect(split).toMatchObject({ operatorType: "Split", name: "Split", position: { x: 40, y: 80 } });
    expect(split.id).toMatch(/^Split-operator-/);
    expect(added.results).toEqual(resultsMadeBy(split));
    expect({ ...added, operations: [], results: [] }).toEqual(emptyPiece);
  });
});

describe("newOperationPiece", () => {
  it("reads a result into the new operation's first input, its mark a column after the result, on its middle", () => {
    const content = workflowContent([operation("CSVFileScan", "scan")]);
    const [made] = content.results;

    const added = newOperationPiece(content, schemaOf("HashJoin"), { result: made.id });

    const [join] = added.operations;
    expect(join.operatorType).toBe("HashJoin");
    expect(added.reads).toEqual([
      { id: added.reads.at(0)?.id, resource: "scan:output-0", operation: join.id, port: "input-0" },
    ]);
    // A new read has an id of its own, which says what it is.
    expect(added.reads[0].id).toMatch(/^read-/);
    expect(join.position.x).toBe(made.position.x + result.width + columnGap);
    expect(middle(join.position, mark.height)).toBe(middle(made.position, result.height));
    expect(added.results).toEqual(resultsMadeBy(join));
    // Added, the piece breaks no rule of the workflow's shape.
    expect(shapeProblems(withPiece(content, added))).toEqual([]);
  });

  it("reads a file of a version into the setting that names the new operation's file, beside the version", () => {
    const content = workflowContent([], [], [penguins]);

    const added = newOperationPiece(content, schemaOf("CSVFileScan"), { version: "penguins", file: "islands/a.csv" });

    const [scan] = added.operations;
    expect(added.reads).toEqual([
      {
        id: added.reads.at(0)?.id,
        resource: "penguins",
        operation: scan.id,
        port: "setting:fileName",
        file: "islands/a.csv",
      },
    ]);
    expect(added.reads[0].id).toMatch(/^read-/);
    // The file is read into the setting, not written in it.
    expect(scan.settings.fileName).toBeUndefined();
    expect(scan.position.x).toBe(penguins.position.x + named.width + columnGap);
    expect(middle(scan.position, mark.height)).toBe(middle(penguins.position, named.height));
    expect(shapeProblems(withPiece(content, added))).toEqual([]);
  });

  it("goes a row lower, and lower again, while the new operation or its result would lie on something", () => {
    const column = mark.width + stem + result.width + columnGap;
    // Two filters already read the scan's result: one where a new operation would go, and one a row under it.
    const content = placed(
      [operation("CSVFileScan", "scan"), operation("Filter", "first"), operation("Filter", "second")],
      { scan: { x: 0, y: 0 }, first: { x: column, y: 0 }, second: { x: column, y: row } },
      [read("scan", "first"), read("scan", "second")]
    );

    const added = newOperationPiece(content, schemaOf("Limit"), { result: "scan:output-0" });

    expect(added.operations[0].position).toEqual({ x: column, y: 2 * row });
  });

  it("makes room for every result of the new operation, in their column under its mark", () => {
    const column = mark.width + stem + result.width + columnGap;
    // Something stands where a second result would stand, and nowhere a first one would.
    const content = placed(
      [operation("CSVFileScan", "scan"), operation("Limit", "below")],
      { scan: { x: 0, y: 0 }, below: { x: column + 100, y: 90 } },
      [read("scan", "below")]
    );

    expect(newOperationPiece(content, schemaOf("Filter"), { result: "scan:output-0" }).operations[0].position).toEqual({
      x: column,
      y: 0,
    });
    expect(newOperationPiece(content, schemaOf("Split"), { result: "scan:output-0" }).operations[0].position).toEqual({
      x: column,
      y: 2 * row,
    });
  });

  it("stands under everything on the workflow, at its left edge, when the new operation reads nothing", () => {
    const note: Note = { id: "note", comments: [], position: { x: 400, y: 100 } };
    const content = { ...workflowContent([operation("CSVFileScan", "scan")], [], [penguins]), notes: [note] };
    const under = underEverything(content);

    const added = newOperationPiece(content, schemaOf("Limit"));

    expect(added.reads).toEqual([]);
    expect(added.operations[0].position.x).toBe(under.x);
    // Its result's top is where a node that reads nothing is put.
    expect(added.results[0].position.y).toBe(under.y);
  });

  it("stands at the top left of an empty workflow, its result's top at the top", () => {
    const added = newOperationPiece(emptyContent, schemaOf("CSVFileScan"));

    expect(added.operations[0].position.x).toBe(0);
    expect(added.results[0].position).toEqual({ x: mark.width + stem, y: 0 });
  });

  it("reads nothing a type cannot read: a result into a type without inputs, or a file into one that reads none", () => {
    const content = workflowContent([operation("CSVFileScan", "scan")], [], [penguins]);

    expect(newOperationPiece(content, schemaOf("CSVFileScan"), { result: "scan:output-0" }).reads).toEqual([]);
    expect(newOperationPiece(content, schemaOf("Filter"), { version: "penguins", file: "a.csv" }).reads).toEqual([]);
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

describe("portsToRead", () => {
  /**
   * A scan that reads a version and one that reads nothing yet, a filter and a chart that read the scan's result, a
   * join, and a UDF whose code takes a model; a model and an external resource that nothing reads yet.
   */
  const content = {
    ...workflowContent(
      [
        operation("CSVFileScan", "scan"),
        operation("CSVFileScan", "fresh"),
        operation("Filter", "filter"),
        operation("BarChart", "chart"),
        operation("HashJoin", "join"),
        udf("udf"),
      ],
      [readFile("penguins", "scan", "a.csv"), read("scan", "filter"), read("scan", "chart")],
      [penguins, resnet]
    ),
    externalResources: [brainglobe],
  };
  const operationOf = (workflow: WorkflowContent, id: string): OperationNode => {
    const found = workflow.operations.find(each => each.id === id);
    if (!found) throw new Error(`The workflow has no operation ${id}.`);
    return found;
  };
  /** The ports of an operation of the workflow that a resource can be read into, as its type's schema says. */
  const portsOf = (resource: string, into: string, workflow: WorkflowContent = content) => {
    const target = operationOf(workflow, into);
    return portsToRead(workflow, schemaOf(target.operatorType), resource, target);
  };

  it("offers a result to each input of an operation, by the input's name or else its place", () => {
    expect(portsOf("filter:output-0", "join")).toEqual([
      { port: "input-0", label: "left", file: false },
      { port: "input-1", label: "right", file: false },
    ]);
    expect(portsOf("join:output-0", "udf")).toEqual([{ port: "input-0", label: "Input 1", file: false }]);
    // An input that takes many results is offered though it reads one already.
    expect(portsOf("join:output-0", "filter")).toEqual([{ port: "input-0", label: "Input 1", file: false }]);
  });

  it("offers a result nothing of an operation without inputs", () => {
    expect(portsOf("filter:output-0", "fresh")).toEqual([]);
  });

  it("offers a version to the setting that names a file, with a file to choose, and to a parameter that takes one", () => {
    expect(portsOf("penguins", "fresh")).toEqual([{ port: "setting:fileName", label: "File", file: true }]);
    expect(portsOf("resnet", "udf")).toEqual([{ port: parameterPort("weights"), label: "weights", file: false }]);
    expect(portsOf("resnet", "filter")).toEqual([]);
  });

  it("offers an external resource to the code of an operation written as code, and to nothing else", () => {
    expect(portsOf("brainglobe", "udf")).toEqual([{ port: codePort, label: "Code", file: false }]);
    expect(portsOf("brainglobe", "fresh")).toEqual([]);
    // The code takes one read for each file it was made from.
    const madeFrom = {
      ...content,
      reads: [...content.reads, readInto("brainglobe", "udf", codePort, { file: "analysis.py" })],
    };
    expect(portsOf("brainglobe", "udf", madeFrom)).toEqual([{ port: codePort, label: "Code", file: false }]);
  });

  it("leaves out a port that takes one resource and reads one already", () => {
    const weighted = {
      ...content,
      reads: [...content.reads, readInto("resnet", "udf", parameterPort("weights"))],
    };

    expect(portsOf("resnet", "scan")).toEqual([]);
    expect(portsOf("resnet", "udf", weighted)).toEqual([]);
    // A chart's input takes one result, and reads the scan's.
    expect(portsOf("filter:output-0", "chart")).toEqual([]);
  });

  it("offers nothing for what is not on the workflow, and only inputs where the operation's type is not known", () => {
    const fresh = operationOf(content, "fresh");
    const filter = operationOf(content, "filter");

    expect(portsToRead(content, schemaOf("CSVFileScan"), "gone", fresh)).toEqual([]);
    expect(portsToRead(content, undefined, "penguins", fresh)).toEqual([]);
    expect(portsToRead(content, undefined, "join:output-0", filter)).toEqual([
      { port: "input-0", label: "Input 1", file: false },
    ]);
  });
});

describe("cycleThrough", () => {
  const content = workflowContent(
    [operation("CSVFileScan", "scan"), operation("Filter", "filter"), operation("Limit", "limit")],
    [readFile("penguins", "scan", "a.csv"), read("scan", "filter"), read("filter", "limit")],
    [penguins]
  );

  it("refuses a read of an operation's own result into it", () => {
    expect(cycleThrough(content, "filter:output-0", "filter")).toBe("That would close a cycle: Filter → Filter.");
  });

  it("refuses a read of the result of an operation after it, naming the operations around the cycle", () => {
    expect(cycleThrough(content, "limit:output-0", "filter")).toBe(
      "That would close a cycle: Filter → Limit → Filter."
    );
  });

  it("lets an operation read a result made before it, or a version", () => {
    expect(cycleThrough(content, "scan:output-0", "limit")).toBeUndefined();
    expect(cycleThrough(content, "penguins", "limit")).toBeUndefined();
  });
});
