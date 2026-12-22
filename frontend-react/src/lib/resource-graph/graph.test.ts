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
  type ExternalResourceNode,
  type Note,
  type OperationNode,
  parameterPort,
  type Read,
  type WorkflowContent,
} from "@/lib/workflow/model";
import {
  operation,
  operatorMetadata,
  read,
  readFile,
  readResultVersion,
  resultVersion,
  version,
  workflowContent,
} from "@/testing/workflow";
import { type ResourceGraph, resourceGraphOf } from "./graph";

const schemas = new Map(operatorMetadata.operators.map(schema => [schema.operatorType, schema]));

/** Version 1 of a dataset and version 3 of a model, by their ids in the catalog. */
const penguins = version("penguins", 7, 1);
const resnet = version("resnet", 12, 3);
/** A repository that operations' code was made from, at a commit, and the same repository at a later one. */
const brainglobe: ExternalResourceNode = {
  id: "brainglobe",
  rid: 9,
  name: "brainglobe",
  revision: "abc123",
  position: { x: -300, y: 200 },
};
const brainglobeLater: ExternalResourceNode = { ...brainglobe, id: "brainglobe-later", revision: "def456" };

const scan = (id: string) => operation("CSVFileScan", id);
/** A Python UDF whose code declares parameters that each take a version of a model. */
const udf = (id: string, ...parameters: string[]) =>
  operation("PythonUDFV2", id, {
    uiParameters: parameters.map(attributeName => ({
      attribute: { attributeName, attributeType: "string" },
      value: "",
      inputType: "model",
    })),
  });
/** A read of a resource into a port of an operation that is not one of its inputs: a parameter or its code. */
const readInto = (resource: string, into: string, port: string, more: Partial<Read> = {}): Read => ({
  id: `${resource}->${into}:${port}`,
  resource,
  operation: into,
  port,
  ...more,
});

/** What a graph is made of, by ids: each resource with its kind, and what each operation reads and makes. */
function shape({ resources, operations }: ResourceGraph) {
  return {
    resources: resources.map(({ kind, id }) => `${kind} ${id}`),
    operations: Object.fromEntries(
      operations.map(({ id, reads, makes }) => [id, { reads: reads.map(each => each.resource), makes }])
    ),
  };
}

describe("resourceGraphOf", () => {
  it.each<[string, WorkflowContent, ReturnType<typeof shape>]>([
    ["nothing for an empty workflow", emptyContent, { resources: [], operations: {} }],
    [
      "a chain: the version a scan reads, and the result of each operation, each read by the one after it",
      workflowContent(
        [scan("scan"), operation("Filter", "filter"), operation("Limit", "limit")],
        [readFile("penguins", "scan", "penguins.csv"), read("scan", "filter"), read("filter", "limit")],
        [penguins]
      ),
      {
        resources: ["version penguins", "result scan:output-0", "result filter:output-0", "result limit:output-0"],
        operations: {
          scan: { reads: ["penguins"], makes: ["scan:output-0"] },
          filter: { reads: ["scan:output-0"], makes: ["filter:output-0"] },
          limit: { reads: ["filter:output-0"], makes: ["limit:output-0"] },
        },
      },
    ],
    [
      "one version that two scans read, each a file of its own, as one resource",
      workflowContent(
        [scan("a"), scan("b")],
        [readFile("penguins", "a", "biscoe.csv"), readFile("penguins", "b", "dream.csv")],
        [penguins]
      ),
      {
        resources: ["version penguins", "result a:output-0", "result b:output-0"],
        operations: {
          a: { reads: ["penguins"], makes: ["a:output-0"] },
          b: { reads: ["penguins"], makes: ["b:output-0"] },
        },
      },
    ],
    [
      "a join: the two results it reads, in the order the workflow keeps its reads",
      workflowContent(
        [scan("left"), scan("right"), operation("HashJoin", "join")],
        [read("right", "join", 1), read("left", "join", 0)]
      ),
      {
        resources: ["result left:output-0", "result right:output-0", "result join:output-0"],
        operations: {
          left: { reads: [], makes: ["left:output-0"] },
          right: { reads: [], makes: ["right:output-0"] },
          join: { reads: ["right:output-0", "left:output-0"], makes: ["join:output-0"] },
        },
      },
    ],
    [
      "a self-join: one result read into both sides of a join, as two reads",
      workflowContent(
        [scan("scan"), operation("HashJoin", "join")],
        [read("scan", "join", 0), read("scan", "join", 1)]
      ),
      {
        resources: ["result scan:output-0", "result join:output-0"],
        operations: {
          scan: { reads: [], makes: ["scan:output-0"] },
          join: { reads: ["scan:output-0", "scan:output-0"], makes: ["join:output-0"] },
        },
      },
    ],
    [
      "an operation with two outputs: one result for each, each read by what reads it",
      workflowContent(
        [scan("scan"), operation("Split", "split"), operation("Limit", "train"), operation("Limit", "test")],
        [read("scan", "split"), read("split", "train", 0, 0), read("split", "test", 0, 1)]
      ),
      {
        resources: [
          "result scan:output-0",
          "result split:output-0",
          "result split:output-1",
          "result train:output-0",
          "result test:output-0",
        ],
        operations: {
          scan: { reads: [], makes: ["scan:output-0"] },
          split: { reads: ["scan:output-0"], makes: ["split:output-0", "split:output-1"] },
          train: { reads: ["split:output-0"], makes: ["train:output-0"] },
          test: { reads: ["split:output-1"], makes: ["test:output-0"] },
        },
      },
    ],
    [
      "a model that a parameter takes, beside the result read into the input, and one model read into two parameters",
      workflowContent(
        [scan("scan"), udf("apply", "weights"), udf("again", "weights", "backup")],
        [
          read("scan", "apply"),
          readInto("resnet", "apply", parameterPort("weights")),
          readInto("resnet", "again", parameterPort("weights")),
          readInto("resnet", "again", parameterPort("backup")),
        ],
        [resnet]
      ),
      {
        resources: ["version resnet", "result scan:output-0", "result apply:output-0", "result again:output-0"],
        operations: {
          scan: { reads: [], makes: ["scan:output-0"] },
          apply: { reads: ["scan:output-0", "resnet"], makes: ["apply:output-0"] },
          again: { reads: ["resnet", "resnet"], makes: ["again:output-0"] },
        },
      },
    ],
    [
      "the external resources that operations' code was made from, one for each commit, each read into the code",
      {
        ...workflowContent(
          [udf("count"), udf("again"), udf("newer")],
          [
            readInto("brainglobe", "count", codePort, { file: "analysis.py", symbol: "count" }),
            readInto("brainglobe", "again", codePort, { file: "other.py" }),
            readInto("brainglobe-later", "newer", codePort, { file: "analysis.py" }),
          ]
        ),
        externalResources: [brainglobe, brainglobeLater],
      },
      {
        resources: [
          "external-resource brainglobe",
          "external-resource brainglobe-later",
          "result count:output-0",
          "result again:output-0",
          "result newer:output-0",
        ],
        operations: {
          count: { reads: ["brainglobe"], makes: ["count:output-0"] },
          again: { reads: ["brainglobe"], makes: ["again:output-0"] },
          newer: { reads: ["brainglobe-later"], makes: ["newer:output-0"] },
        },
      },
    ],
    [
      "resources that nothing reads yet, each a node of its own",
      {
        ...workflowContent([scan("scan")], [readFile("penguins", "scan", "a.csv")], [penguins, resnet]),
        externalResources: [brainglobe],
      },
      {
        resources: ["version penguins", "version resnet", "external-resource brainglobe", "result scan:output-0"],
        operations: { scan: { reads: ["penguins"], makes: ["scan:output-0"] } },
      },
    ],
    [
      "an operation whose type the backend does not offer: what it reads and what it makes",
      workflowContent(
        [scan("scan"), { ...operation("Filter", "odd"), operatorType: "Unknown" }],
        [read("scan", "odd")]
      ),
      {
        resources: ["result scan:output-0", "result odd:output-0"],
        operations: {
          scan: { reads: [], makes: ["scan:output-0"] },
          odd: { reads: ["scan:output-0"], makes: ["odd:output-0"] },
        },
      },
    ],
    [
      "an operation without outputs: one that makes nothing",
      workflowContent([{ ...scan("sink"), outputPorts: [] }], [readFile("penguins", "sink", "a.csv")], [penguins]),
      { resources: ["version penguins"], operations: { sink: { reads: ["penguins"], makes: [] } } },
    ],
  ])("draws %s", (_, content, expected) => {
    expect(shape(resourceGraphOf(content, schemas))).toEqual(expected);
  });

  it("gives each operation its reads as the workflow has them: the file of a version, and the file and symbol code came from", () => {
    const reads = [
      readFile("penguins", "scan", "islands/biscoe.csv"),
      readInto("resnet", "count", parameterPort("weights")),
      readInto("brainglobe", "count", codePort, { file: "analysis.py", symbol: "count" }),
    ];
    const content = {
      ...workflowContent([scan("scan"), udf("count", "weights")], reads, [penguins, resnet]),
      externalResources: [brainglobe],
    };

    const [first, second] = resourceGraphOf(content, schemas).operations;

    expect(first.reads).toEqual([reads[0]]);
    expect(second.reads).toEqual([reads[1], reads[2]]);
  });

  it("keeps each version by its ids in the catalog, each external resource with its name and commit, and each version of a result", () => {
    const counts = resultVersion("counts", 40, 3);
    const content = {
      ...workflowContent(
        [scan("scan"), operation("Filter", "filter")],
        [readFile("penguins", "scan", "a.csv"), readResultVersion("counts", "filter")],
        [penguins]
      ),
      externalResources: [brainglobe],
      resultVersions: [counts],
    };

    const graph = resourceGraphOf(content, schemas);

    expect(graph.resources.filter(node => node.kind !== "result")).toEqual([
      { kind: "version", id: "penguins", node: penguins },
      { kind: "external-resource", id: "brainglobe", node: brainglobe },
      { kind: "result-version", id: "counts", node: counts },
    ]);
    expect(graph.operations.find(each => each.id === "filter")?.reads.map(each => each.resource)).toEqual(["counts"]);
  });

  it("says what an operation makes in the order of its outputs, whatever order the workflow keeps its results in", () => {
    const content = workflowContent([operation("Split", "split")]);
    const backwards = { ...content, results: content.results.toReversed() };

    const graph = resourceGraphOf(backwards, schemas);

    expect(graph.operations[0].makes).toEqual(["split:output-0", "split:output-1"]);
    // The results themselves are listed as the workflow keeps them.
    expect(graph.resources.map(node => node.id)).toEqual(["split:output-1", "split:output-0"]);
  });

  it("names each result's operation and port, the port's name where the operation names it, and whether it is kept", () => {
    const split = operation("Split", "split");
    const named = {
      ...split,
      outputPorts: split.outputPorts.map((port, index) => ({ ...port, displayName: ["train", ""][index] })),
    };
    const content = workflowContent([named]);
    const keptFirst = {
      ...content,
      results: content.results.map(result => ({ ...result, kept: result.port === "output-0" })),
    };

    expect(resourceGraphOf(keptFirst, schemas).resources).toEqual([
      {
        kind: "result",
        id: "split:output-0",
        operation: "split",
        portID: "output-0",
        port: 0,
        portName: "train",
        kept: true,
      },
      { kind: "result", id: "split:output-1", operation: "split", portID: "output-1", port: 1, kept: false },
    ]);
  });

  it("names each operation as it goes by, keeps it as the workflow has it, and says which are left out of executions", () => {
    // A name that was left out, or cleared, is no name: it goes by its type's, which is its id for a type the
    // backend lacks.
    const unnamed: OperationNode = operation("Filter", "unnamed");
    delete unnamed.name;
    const content = workflowContent([
      { ...operation("Filter", "kept"), name: "Heavy ones" },
      { ...operation("Filter", "off"), disabled: true },
      unnamed,
      { ...operation("Filter", "odd"), operatorType: "Unknown", name: "" },
    ]);

    const { operations } = resourceGraphOf(content, schemas);

    expect(operations.map(({ name, disabled }) => [name, disabled])).toEqual([
      ["Heavy ones", false],
      ["Filter", true],
      ["Filter", false],
      ["Unknown", false],
    ]);
    expect(operations.map(each => each.node)).toEqual(content.operations);
  });

  it("keeps each note as it is, and nothing else, in a workflow of nothing but notes", () => {
    const note: Note = {
      id: "note",
      comments: [{ content: "Why 3600?", creationTime: "2026-12-19", creatorName: "Grace", creatorID: 2 }],
      position: { x: 10, y: 20 },
    };

    expect(resourceGraphOf({ ...emptyContent, notes: [note] }, schemas)).toEqual({
      resources: [],
      operations: [],
      notes: [note],
    });
  });
});
