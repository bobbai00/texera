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
import type { OperationRead, WorkflowEdit } from "@/lib/contract/gen/types.gen";
import type { WorkflowContent } from "@/lib/workflow/model";
import type { OperatorSchema } from "@/lib/workflow/operator-schema";
import {
  externalResource,
  operation,
  operatorMetadata,
  read,
  readCode,
  readFile,
  readParameter,
  readResultVersion,
  resultVersion,
  schemaOf,
  version,
  versionParameter,
  workflowContent,
} from "@/testing/workflow";
import { planEdit } from "./edit";
import type { LookedUp } from "./edit-catalog";
import { Refusal } from "./http";

// A batch of changes as it is checked and planned: the operations it adds, changes and deletes, what each reads, and
// every mistake that stops it. How a planned batch is made in a room is in graph-api.test.ts, and how what it names is
// looked up in edit-catalog.test.ts.

/** A type that reads a whole version into a setting, as the backend's FileLister does. */
const lister: OperatorSchema = {
  ...schemaOf("CSVFileScan"),
  operatorType: "FileLister",
  jsonSchema: {
    type: "object",
    additionalProperties: false,
    properties: { datasetVersionPath: { type: "string", title: "Dataset" } },
    required: ["datasetVersionPath"],
  },
};
const schemas = new Map([...operatorMetadata.operators, lister].map(schema => [schema.operatorType, schema]));

const commit = "4bd7d1c2e5a0b1f3c6d9e8a7b6c5d4e3f2a1b0c9";
const analysis = "brainglobe_utils/brainmapper/analysis.py";

/** Every version has the same two files, and every external resource is the same one, unless a test says otherwise. */
const catalog: LookedUp = {
  files: () => ({ found: ["sales.csv", "regions.csv"] }),
  externalResource: () => ({ found: { name: "brainglobe-utils", revision: commit } }),
};

const heavy = { predicates: [{ attribute: "mass", condition: ">", value: "3600" }] };

/** Version 3 of the dataset 12 -> a scan of its sales.csv -> the heavy ones -> the first five of those. */
const pipeline = workflowContent(
  [operation("CSVFileScan", "scan"), operation("Filter", "filter", heavy), operation("Limit", "limit", { limit: 5 })],
  [readFile("v3", "scan", "sales.csv"), read("scan", "filter"), read("filter", "limit")],
  [version("v3", 12, 3)]
);

const plan = (edit: WorkflowEdit, before: WorkflowContent = pipeline, lookedUp = catalog) =>
  planEdit(before, edit, schemas, lookedUp);

/** What is wrong with a batch, a line for each mistake. */
function mistakesOf(edit: WorkflowEdit, before?: WorkflowContent, lookedUp?: LookedUp): string[] {
  try {
    plan(edit, before, lookedUp);
    return [];
  } catch (error) {
    if (!(error instanceof Refusal)) throw error;
    return error.message
      .split("\n")
      .slice(1, -1)
      .map(line => line.replace(/^- /, ""));
  }
}

/** What each operation of a workflow reads, a line for each read. */
const readsOf = (content: WorkflowContent) =>
  content.reads.map(({ resource, operation: reader, port, file, symbol }) =>
    [resource, "->", reader, port, file, symbol].filter(part => part !== undefined).join(" ")
  );
const operationOf = (content: WorkflowContent, id: string) => content.operations.find(each => each.id === id)!;
/** An id that a new operation of a type is given. */
const newId = (operatorType: string) =>
  expect.stringMatching(new RegExp(`^${operatorType}-operator-[0-9a-f-]{36}$`)) as string;

describe("a batch of changes to a workflow", () => {
  it("builds a pipeline, whose operations read one another wherever they are in the batch", () => {
    const { content, written, bereft, takenOff } = plan(
      {
        operations: [
          // The last one is written first, and reads the one that is written after it.
          {
            id: "top",
            operatorType: "Limit",
            name: "Top five",
            settings: { limit: 5 },
            reads: { "input-0": [{ result: "heavy" }] },
          },
          {
            id: "all",
            operatorType: "CSVFileScan",
            name: "Load the penguins",
            reads: { "setting:fileName": [{ rid: 12, vno: 3, file: "sales.csv" }] },
          },
          { id: "heavy", operatorType: "Filter", settings: heavy, reads: { "input-0": [{ result: "all" }] } },
        ],
      },
      workflowContent([])
    );

    // Each has an id of its own on the workflow, which is told by the name it has in the batch.
    expect([...written]).toEqual([
      ["top", newId("Limit")],
      ["all", newId("CSVFileScan")],
      ["heavy", newId("Filter")],
    ]);
    const [top, all, kept] = [...written.values()];
    // One that is given no name goes by its type's.
    expect(written.size).toBe(content.operations.length);
    expect([top, all, kept].map(id => operationOf(content, id).name)).toEqual([
      "Top five",
      "Load the penguins",
      "Filter",
    ]);
    expect(content.results.map(({ id, operation, port, kept }) => [id, operation, port, kept])).toEqual(
      content.operations.map(({ id }) => [`${id}:output-0`, id, "output-0", false])
    );
    expect(readsOf(content)).toEqual([
      `${kept}:output-0 -> ${top} input-0`,
      `${content.versions[0].id} -> ${all} setting:fileName sales.csv`,
      `${all}:output-0 -> ${kept} input-0`,
    ]);
    expect([bereft, [...takenOff]]).toEqual([[], []]);
  });

  it("starts a new operation at its type's defaults, with the batch's settings over them", () => {
    const { content, written } = plan({
      operations: [{ id: "new1", operatorType: "CSVFileScan", settings: { customDelimiter: ";" } }],
    });

    expect(operationOf(content, written.get("new1")!).settings).toEqual({
      ...operation("CSVFileScan", "any").settings,
      customDelimiter: ";",
    });
  });

  it("changes an operation that is there: settings over those it has, its name, and what a port reads", () => {
    const { content, written } = plan({
      operations: [
        { id: "scan", settings: { limit: 100, hasHeader: null } },
        { id: "limit", name: " First ten ", settings: { limit: 10 }, reads: { "input-0": [{ result: "scan" }] } },
      ],
    });

    expect([...written]).toEqual([
      ["scan", "scan"],
      ["limit", "limit"],
    ]);
    expect(operationOf(content, "limit")).toMatchObject({ name: "First ten", settings: { limit: 10 } });
    // A setting given as null is cleared, and one that is not given stays.
    expect(operationOf(content, "scan").settings).toStrictEqual({
      fileEncoding: "UTF_8",
      customDelimiter: ",",
      limit: 100,
    });
    // What the limit read is replaced by what it is given, and the others read what they read.
    expect(readsOf(content)).toEqual([
      "v3 -> scan setting:fileName sales.csv",
      "scan:output-0 -> filter input-0",
      "scan:output-0 -> limit input-0",
    ]);
  });

  it("deletes an operation with its results and every read of it or into it, and tells which lost what it read", () => {
    const { content, written, bereft } = plan({ delete: ["filter"] });

    expect(content.operations.map(each => each.id)).toEqual(["scan", "limit"]);
    expect(content.results.map(each => each.id)).toEqual(["scan:output-0", "limit:output-0"]);
    expect(readsOf(content)).toEqual(["v3 -> scan setting:fileName sales.csv"]);
    expect([[...written], bereft]).toEqual([[], ["limit"]]);
  });

  it("writes an operation in the place of one it deletes", () => {
    const { content, written, bereft } = plan({
      operations: [
        { id: "new1", operatorType: "Sort", reads: { "input-0": [{ result: "scan" }] } },
        { id: "limit", reads: { "input-0": [{ result: "new1" }] } },
      ],
      delete: ["filter"],
    });

    const sort = written.get("new1");
    expect(readsOf(content).slice(1)).toEqual([
      `scan:output-0 -> ${sort} input-0`,
      `${sort}:output-0 -> limit input-0`,
    ]);
    // The limit is written, so it is not told of as one that lost what it read.
    expect(bereft).toEqual([]);
  });

  it("puts what it adds somewhere of its own, and changes nothing else of the workflow it is checked against", () => {
    const before = structuredClone(pipeline);
    const { content, written } = plan({
      operations: [{ id: "new1", operatorType: "Sort", reads: { "input-0": [{ result: "limit" }] } }],
    });

    expect(pipeline).toEqual(before);
    expect(content.operations.slice(0, 3)).toEqual(pipeline.operations);
    const places = [...content.operations, ...content.results].map(({ position: { x, y } }) => `${x}/${y}`);
    expect(new Set(places).size).toBe(places.length);
    const limit = operationOf(content, "limit").position;
    expect(operationOf(content, written.get("new1")!).position.x).toBeGreaterThan(limit.x);
  });

  it("takes an operation that lacks a setting or something to read, as the canvas does", () => {
    const { content } = plan({
      operations: [
        { id: "new1", operatorType: "Filter" },
        { id: "new2", operatorType: "FileLister" },
        { id: "new3", operatorType: "PythonUDFV2", settings: { uiParameters: [versionParameter("risk")] } },
      ],
    });

    expect(content.operations).toHaveLength(6);
  });
});

describe("a batch with mistakes", () => {
  it("is refused with every mistake it has, each by what it is of", () => {
    expect(
      mistakesOf({
        operations: [
          { id: "fine", operatorType: "Sort", reads: { "input-0": [{ result: "limit" }] } },
          { id: "fine", operatorType: "Sort" },
          { id: "scan", operatorType: "Sort" },
          { id: "filter", name: "Heavier" },
          { id: "filter:output-0", operatorType: "Sort" },
          { id: "ghost" },
          { id: "pivot", operatorType: "Pivot" },
          { id: "v3", name: "Sales" },
          { id: "wide", operatorType: "Limit", settings: { limit: "many", most: 5 } },
          { id: "left", operatorType: "Sort", reads: { left: [{ result: "scan" }] } },
          { id: "lost", operatorType: "Sort", reads: { "input-0": [{ result: "nothing" }] } },
          { id: "late", operatorType: "Sort", reads: { "input-0": [{ result: "limit:output-0" }] } },
          { id: "parts", operatorType: "Split", reads: { "input-0": [{ result: "fine:output-3" }] } },
          { id: "third", operatorType: "Sort", reads: { "input-0": [{ result: "parts:output-2" }] } },
          // What reads an operation that is written wrong is not wrong itself.
          { id: "after", operatorType: "Sort", reads: { "input-0": [{ result: "pivot" }] } },
        ],
        delete: ["gone", "limit", "filter", "scan:output-0"],
      })
    ).toEqual([
      "gone cannot be deleted: the workflow has nothing of this id.",
      "scan:output-0 is a result, which goes with the operation that makes it: delete scan to remove it.",
      "fine is written twice. Write each operation once.",
      "scan is an operation of the workflow, and an entry with an operatorType adds a new one. Leave out operatorType " +
        "to change it, or give the new one a name that nothing on the workflow has, such as new1.",
      "filter is both written and deleted. Write what takes its place as a new operation.",
      "filter:output-0 is on the workflow. Give a new operation a name that nothing there has, such as new1.",
      "ghost is no operation of the workflow, and a new one needs its operatorType.",
      "pivot has the operator type Pivot, which does not exist. list_operator_types names those that do.",
      "v3 is a resource of the workflow, and a batch writes operations.",
      "wide has settings that Limit does not take: most is not one of the settings; limit must be integer. " +
        "get_operator_schemas gives its settings.",
      "fine reads limit, which this batch deletes.",
      "left has no port left. Its ports are input-0, code.",
      "lost reads nothing, which is neither a result nor an operation, of the workflow or of this batch.",
      "late reads limit:output-0, which this batch deletes.",
      "parts reads fine:output-3, and fine makes fine:output-0.",
      "third reads parts:output-2, and parts makes parts:output-0, parts:output-1.",
    ]);
  });

  it("is refused in words that say to send it again", () => {
    expect(() => plan({ delete: ["ghost"] })).toThrow(
      new Refusal(
        400,
        "Nothing was changed: the batch has 1 mistake.\n" +
          "- ghost cannot be deleted: the workflow has nothing of this id.\n" +
          "Fix it and send the whole batch again."
      )
    );
    expect(() => plan({ delete: ["ghost", "gone"] })).toThrow(
      /^Nothing was changed: the batch has 2 mistakes\.\n[^]*\nFix them and send the whole batch again\.$/
    );
  });

  it("is refused for reads that go in a circle, or that are more than a port takes, as the room refuses them", () => {
    expect(mistakesOf({ operations: [{ id: "filter", reads: { "input-0": [{ result: "limit" }] } }] })).toEqual([
      "That would close a cycle: Filter → Limit → Filter.",
    ]);
    expect(
      mistakesOf({
        operations: [
          {
            id: "twice",
            operatorType: "Union",
            reads: { "input-0": [{ result: "scan" }, { result: "scan:output-0" }] },
          },
          {
            id: "chart",
            operatorType: "BarChart",
            name: "Masses",
            reads: { "input-0": [{ result: "scan" }, { result: "limit" }] },
          },
        ],
      })
    ).toEqual(["Masses reads one resource into input 1.", "Union reads that result into input 1 already."]);
  });
});

describe("what a batch's operations read", () => {
  it("is a result by its id, by the operation that makes it, or by a new operation and one of its output ports", () => {
    const before = workflowContent(
      [operation("Split", "split"), operation("CSVFileScan", "scan")],
      [read("scan", "split")]
    );

    const { content, written } = plan(
      {
        operations: [
          {
            id: "new1",
            operatorType: "HashJoin",
            reads: { "input-0": [{ result: "split:output-1" }], "input-1": [{ result: "split" }] },
          },
          { id: "new2", operatorType: "Split", reads: { "input-0": [{ result: "new1" }] } },
          {
            id: "new3",
            operatorType: "Union",
            reads: { "input-0": [{ result: "new2:output-1" }, { result: "scan" }] },
          },
        ],
      },
      before
    );

    const [join, split, union] = [...written.values()];
    expect(readsOf(content)).toEqual([
      "scan:output-0 -> split input-0",
      `split:output-1 -> ${join} input-0`,
      // An operation by itself is the first of its results.
      `split:output-0 -> ${join} input-1`,
      `${join}:output-0 -> ${split} input-0`,
      `${split}:output-1 -> ${union} input-0`,
      `scan:output-0 -> ${union} input-0`,
    ]);
  });

  it("stays as it was for a port the batch leaves out, and is nothing for an empty list", () => {
    expect(readsOf(plan({ operations: [{ id: "limit", settings: { limit: 7 } }] }).content)).toEqual(readsOf(pipeline));
    expect(readsOf(plan({ operations: [{ id: "limit", reads: { "input-0": [] } }] }).content)).toEqual(
      readsOf(pipeline).slice(0, 2)
    );
  });

  it("is a file of a version, which is put on the workflow once, or read where it is there already", () => {
    const { content, written } = plan({
      operations: [
        {
          id: "a",
          operatorType: "CSVFileScan",
          reads: { "setting:fileName": [{ rid: 12, vno: 3, file: "regions.csv" }] },
        },
        {
          id: "b",
          operatorType: "CSVFileScan",
          reads: { "setting:fileName": [{ rid: 12, vno: 4, file: "sales.csv" }] },
        },
        {
          id: "c",
          operatorType: "CSVFileScan",
          reads: { "setting:fileName": [{ rid: 12, vno: 4, file: " regions.csv " }] },
        },
      ],
    });

    expect(content.versions.map(({ rid, vno }) => [rid, vno])).toEqual([
      [12, 3],
      [12, 4],
    ]);
    const [, added] = content.versions;
    expect(added.id).toMatch(/^version-/);
    expect(readsOf(content).slice(3)).toEqual([
      `v3 -> ${written.get("a")} setting:fileName regions.csv`,
      `${added.id} -> ${written.get("b")} setting:fileName sales.csv`,
      `${added.id} -> ${written.get("c")} setting:fileName regions.csv`,
    ]);
    // The scans hold no path: the compiler fills their file in from what they read.
    expect(operationOf(content, written.get("a")!).settings).not.toHaveProperty("fileName");
  });

  it("is a version as a whole, for a setting or a parameter that takes one", () => {
    const { content, written } = plan({
      operations: [
        { id: "images", operatorType: "FileLister", reads: { "setting:datasetVersionPath": [{ rid: 5, vno: 2 }] } },
        {
          id: "apply",
          operatorType: "PythonUDFV2",
          // Without a value, as an agent leaves out what is read instead.
          settings: {
            uiParameters: [{ attribute: { attributeName: "risk", attributeType: "string" }, inputType: "model" }],
          },
          reads: { "input-0": [{ result: "images" }], "parameter:risk": [{ rid: 7, vno: 1 }] },
        },
      ],
    });

    const [, images, model] = content.versions.map(each => each.id);
    expect(readsOf(content).slice(3)).toEqual([
      `${images} -> ${written.get("images")} setting:datasetVersionPath`,
      `${written.get("images")}:output-0 -> ${written.get("apply")} input-0`,
      `${model} -> ${written.get("apply")} parameter:risk`,
    ]);
    // The parameter keeps the empty text, as in the app.
    expect(operationOf(content, written.get("apply")!).settings.uiParameters).toEqual([versionParameter("risk")]);
  });

  it("is the code an operation does the work of, of an external resource at the revision the catalog has", () => {
    const { content, written } = plan({
      operations: [
        {
          id: "count",
          operatorType: "PythonUDFV2",
          reads: {
            code: [
              { rid: 21, file: analysis, symbol: "count_points" },
              { rid: 21, file: analysis, symbol: "combine_hemispheres" },
            ],
          },
        },
        // Any operation may do the work of some code. A blank symbol is none.
        { id: "limit", reads: { code: [{ rid: 21, file: analysis, symbol: " " }] } },
      ],
    });

    expect(content.externalResources).toMatchObject([{ rid: 21, name: "brainglobe-utils", revision: commit }]);
    const [{ id }] = content.externalResources;
    expect(readsOf(content).slice(3)).toEqual([
      `${id} -> ${written.get("count")} code ${analysis} count_points`,
      `${id} -> ${written.get("count")} code ${analysis} combine_hemispheres`,
      `${id} -> limit code ${analysis}`,
    ]);
  });

  it("is a version of a kept result that the workflow has, by its id there", () => {
    const before = { ...pipeline, resultVersions: [resultVersion("counts", 81, 2)] };

    const { content, written } = plan(
      { operations: [{ id: "new1", operatorType: "Union", reads: { "input-0": [{ result: "counts" }] } }] },
      before
    );

    expect(readsOf(content).at(-1)).toBe(`counts -> ${written.get("new1")} input-0`);
  });

  it("takes a resource off the workflow once nothing reads it, and leaves one that something still reads", () => {
    const anew = plan({
      operations: [{ id: "scan", reads: { "setting:fileName": [{ rid: 12, vno: 4, file: "sales.csv" }] } }],
    });
    expect(anew.content.versions.map(({ vno }) => vno)).toEqual([4]);
    expect([...anew.takenOff]).toEqual(["v3"]);

    const shared: WorkflowContent = {
      ...workflowContent(
        [operation("CSVFileScan", "one"), operation("CSVFileScan", "two"), operation("Union", "union")],
        [
          readFile("v3", "one", "sales.csv"),
          readFile("v3", "two", "regions.csv"),
          read("one", "union"),
          readResultVersion("counts", "union"),
          readCode("utils", "two", analysis),
        ],
        // One that nothing read before the batch is not the batch's to take off.
        [version("v3", 12, 3), version("unread", 12, 1)]
      ),
      resultVersions: [resultVersion("counts", 81, 2)],
      externalResources: [externalResource("utils", 21, commit)],
    };
    const { content, bereft, takenOff } = plan({ delete: ["two", "counts"] }, shared);
    expect(content.versions.map(each => each.id)).toEqual(["v3", "unread"]);
    expect([content.externalResources, content.resultVersions]).toEqual([[], []]);
    // What the batch deletes itself is not told of as taken off.
    expect([bereft, [...takenOff]]).toEqual([["union"], ["utils"]]);
  });

  it("is nothing any more for a parameter that a UDF's settings no longer have", () => {
    const udf = operation("PythonUDFV2", "udf", { uiParameters: [versionParameter("risk")] });
    const before = workflowContent([udf], [readParameter("model", "udf", "risk")], [version("model", 7, 1)]);

    const { content, takenOff } = plan({ operations: [{ id: "udf", settings: { uiParameters: [] } }] }, before);
    expect([content.reads, content.versions, [...takenOff]]).toEqual([[], [], ["model"]]);
    expect(
      mistakesOf(
        {
          operations: [
            { id: "udf", settings: { uiParameters: [] }, reads: { "parameter:risk": [{ rid: 7, vno: 2 }] } },
          ],
        },
        before
      )
    ).toEqual(["udf has no port parameter:risk. Its ports are input-0, code."]);
  });

  const aResult = 'a result, as {"result": …}';
  const aFile = 'a file of a version of a dataset or a model, as {"rid": …, "vno": …, "file": …}';
  const aVersion = 'a whole version of a dataset or a model, as {"rid": …, "vno": …}';
  const someCode =
    'a file of an external resource, as {"rid": …, "file": …}, with the "symbol" where one function or class is meant';
  it.each<[string, string, OperationRead, string]>([
    ["Sort", "input-0", { rid: 12, vno: 3 }, aResult],
    ["Sort", "input-0", { result: "scan", file: "sales.csv" }, aResult],
    ["CSVFileScan", "setting:fileName", { rid: 12, file: "sales.csv" }, aFile],
    ["CSVFileScan", "setting:fileName", { result: "scan" }, aFile],
    ["FileLister", "setting:datasetVersionPath", { rid: 5, vno: 2, file: "a.png" }, aVersion],
    ["Sort", "code", { rid: 21, symbol: "fit" }, someCode],
    ["Sort", "code", { rid: 21, vno: 1, file: analysis }, someCode],
  ])("is refused where %s's %s is given %j", (operatorType, port, given, taken) => {
    expect(mistakesOf({ operations: [{ id: "new1", operatorType, reads: { [port]: [given] } }] })).toEqual([
      `new1 gives ${port} ${JSON.stringify(given)}, and it reads ${taken}.`,
    ]);
  });

  it("is refused where it names no file of the version, with those the version has", () => {
    const reads = (read: OperationRead) => ({ operations: [{ id: "scan", reads: { "setting:fileName": [read] } }] });
    const having = (found: string[]): LookedUp => ({ ...catalog, files: () => ({ found }) });

    expect(mistakesOf(reads({ rid: 12, vno: 3 }))).toEqual([
      "scan names no file of version 3 of resource 12. Its files are sales.csv, regions.csv.",
    ]);
    expect(mistakesOf(reads({ rid: 12, vno: 3, file: "sales.tsv" }))).toEqual([
      "scan reads sales.tsv, which version 3 of resource 12 does not have. Its files are sales.csv, regions.csv.",
    ]);
    expect(mistakesOf(reads({ rid: 12, vno: 3 }), pipeline, having([]))).toEqual([
      "scan names no file of version 3 of resource 12. It has no files.",
    ]);
    // A version may hold thousands.
    const images = Array.from({ length: 60 }, (_, index) => `${index}.png`);
    const [named] = mistakesOf(reads({ rid: 12, vno: 3 }), pipeline, having(images));
    expect(named).toMatch(/ 48\.png, 49\.png, and 10 more\.$/);
  });

  it("is refused where the person may not read it, in the backend's words", () => {
    const refusing: LookedUp = {
      files: () => ({ refused: "No resource 12." }),
      externalResource: () => ({ refused: "No external resource 41." }),
    };

    expect(
      mistakesOf(
        {
          operations: [
            { id: "scan", reads: { "setting:fileName": [{ rid: 12, vno: 9, file: "sales.csv" }] } },
            { id: "limit", reads: { code: [{ rid: 41, file: "src/other.py" }] } },
          ],
        },
        pipeline,
        refusing
      )
    ).toEqual([
      "scan reads version 9 of resource 12, which cannot be read. No resource 12.",
      "limit reads resource 41, which cannot be read as an external resource. No external resource 41.",
    ]);
  });

  it("is refused where a path is written instead, in a setting or as a parameter's value", () => {
    const risk = { ...versionParameter("risk"), value: "/model/alice/risk/v1" };

    expect(
      mistakesOf({
        operations: [
          { id: "scan", settings: { fileName: "/dataset/alice/sales/v3/sales.csv" } },
          { id: "new1", operatorType: "PythonUDFV2", settings: { uiParameters: [risk] } },
        ],
      })
    ).toEqual([
      "scan gives fileName a value. It is read into setting:fileName instead: leave fileName out of the settings.",
      'new1 gives the parameter risk a value. A version is read into parameter:risk instead: leave its value empty ("").',
    ]);
    // Given empty it is no path, and is left out.
    const { content } = plan({ operations: [{ id: "scan", settings: { fileName: "" } }] });
    expect(operationOf(content, "scan").settings).not.toHaveProperty("fileName");
  });
});
