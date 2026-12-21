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
import type { Derivation, DraftResource, Link, Operator, WorkflowContent } from "@/lib/workflow/model";
import { emptyContent } from "@/lib/workflow/model";
import { link, operator, operatorMetadata, workflowContent } from "@/testing/workflow";
import { type ResourceGraph, resourceGraphOf } from "./graph";

const schemas = new Map(operatorMetadata.operators.map(schema => [schema.operatorType, schema]));

const penguins = "/dataset/texera/penguins/v1";
const resnet = "/model/texera/resnet/v3";
const scan = (id: string, fileName?: string) => operator("CSVFileScan", id, fileName ? { fileName } : {});
const udf = (id: string, ...models: string[]) =>
  operator("PythonUDFV2", id, {
    uiParameters: models.map((value, index) => ({
      attribute: { attributeName: `model${index}`, attributeType: "string" },
      value,
      inputType: "model",
    })),
  });
const madeFrom = (base: Operator, ...derivations: Derivation[]): Operator => ({ ...base, derivedFrom: derivations });
const brainglobe: Derivation = { rid: 9, name: "brainglobe", revision: "abc123", path: "analysis.py", symbol: "count" };
const withLinks = (content: WorkflowContent, links: Link[]) => ({ ...content, links });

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
      "a chain: the version a scan reads, and the result of each operator, each made from the one before",
      workflowContent(
        [scan("scan", `${penguins}/penguins.csv`), operator("Filter", "filter"), operator("Limit", "limit")],
        [link("scan", "filter"), link("filter", "limit")]
      ),
      {
        resources: [`dataset ${penguins}`, "result scan:output-0", "result filter:output-0", "result limit:output-0"],
        operations: {
          scan: { reads: [penguins], makes: ["scan:output-0"] },
          filter: { reads: ["scan:output-0"], makes: ["filter:output-0"] },
          limit: { reads: ["filter:output-0"], makes: ["limit:output-0"] },
        },
      },
    ],
    [
      "one version that two operators read, whatever file each reads, as one resource",
      workflowContent([scan("a", `${penguins}/biscoe.csv`), scan("b", `${penguins}/dream.csv`)]),
      {
        resources: [`dataset ${penguins}`, "result a:output-0", "result b:output-0"],
        operations: {
          a: { reads: [penguins], makes: ["a:output-0"] },
          b: { reads: [penguins], makes: ["b:output-0"] },
        },
      },
    ],
    [
      "a join: the two results it reads, in the order of its ports, whatever order its links are in",
      workflowContent(
        [scan("left"), scan("right"), operator("HashJoin", "join")],
        [link("right", "join", 1), link("left", "join", 0)]
      ),
      {
        resources: ["result left:output-0", "result right:output-0", "result join:output-0"],
        operations: {
          left: { reads: [], makes: ["left:output-0"] },
          right: { reads: [], makes: ["right:output-0"] },
          join: { reads: ["left:output-0", "right:output-0"], makes: ["join:output-0"] },
        },
      },
    ],
    [
      "an operator with two outputs: one result for each, and each read by what it is linked to",
      workflowContent(
        [scan("scan"), operator("Split", "split"), operator("Limit", "train"), operator("Limit", "test")],
        [link("scan", "split"), link("split", "train", 0, 0), link("split", "test", 0, 1)]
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
      "a model a parameter takes, beside the result on the link, and one model that two operators read once",
      workflowContent([scan("scan"), udf("apply", resnet), udf("again", resnet, resnet)], [link("scan", "apply")]),
      {
        resources: [`result scan:output-0`, `model ${resnet}`, "result apply:output-0", "result again:output-0"],
        operations: {
          scan: { reads: [], makes: ["scan:output-0"] },
          apply: { reads: ["scan:output-0", resnet], makes: ["apply:output-0"] },
          again: { reads: [resnet], makes: ["again:output-0"] },
        },
      },
    ],
    [
      "an external resource that operators were made from, once for each commit",
      workflowContent([
        madeFrom(udf("count"), brainglobe, { ...brainglobe, path: "other.py", symbol: undefined }),
        madeFrom(udf("again"), brainglobe),
        madeFrom(udf("newer"), { ...brainglobe, revision: "def456" }),
      ]),
      {
        resources: [
          "external-resource /external-resource/9/abc123",
          "result count:output-0",
          "result again:output-0",
          "external-resource /external-resource/9/def456",
          "result newer:output-0",
        ],
        operations: {
          count: { reads: ["/external-resource/9/abc123"], makes: ["count:output-0"] },
          again: { reads: ["/external-resource/9/abc123"], makes: ["again:output-0"] },
          newer: { reads: ["/external-resource/9/def456"], makes: ["newer:output-0"] },
        },
      },
    ],
    [
      "a link to or from an operator that is gone, from a port its operator does not have, or to itself: none",
      withLinks(workflowContent([scan("scan"), operator("Filter", "filter")]), [
        link("gone", "filter"),
        link("scan", "gone"),
        link("scan", "filter", 0, 3),
        link("filter", "filter"),
      ]),
      {
        resources: ["result scan:output-0", "result filter:output-0"],
        operations: {
          scan: { reads: [], makes: ["scan:output-0"] },
          filter: { reads: [], makes: ["filter:output-0"] },
        },
      },
    ],
    [
      "one result that two links bring to one operator, as to both sides of a join: one read",
      workflowContent([scan("scan"), operator("HashJoin", "join")], [link("scan", "join", 0), link("scan", "join", 1)]),
      {
        resources: ["result scan:output-0", "result join:output-0"],
        operations: {
          scan: { reads: [], makes: ["scan:output-0"] },
          join: { reads: ["scan:output-0"], makes: ["join:output-0"] },
        },
      },
    ],
    [
      "an operator whose type the backend does not offer: only what its links bring and what it was made from",
      workflowContent(
        [scan("scan"), madeFrom({ ...scan("odd", `${penguins}/a.csv`), operatorType: "Unknown" }, brainglobe)],
        [link("scan", "odd")]
      ),
      {
        resources: ["result scan:output-0", "external-resource /external-resource/9/abc123", "result odd:output-0"],
        operations: {
          scan: { reads: [], makes: ["scan:output-0"] },
          odd: { reads: ["scan:output-0", "/external-resource/9/abc123"], makes: ["odd:output-0"] },
        },
      },
    ],
    [
      "an operator without outputs: an operation that makes nothing",
      workflowContent([{ ...scan("sink", `${penguins}/a.csv`), outputPorts: [] }]),
      { resources: [`dataset ${penguins}`], operations: { sink: { reads: [penguins], makes: [] } } },
    ],
  ])("draws %s", (_, content, expected) => {
    expect(shape(resourceGraphOf(content, schemas))).toEqual(expected);
  });

  it("says what each operation reads of a version and of an external resource: the file", () => {
    const content = workflowContent([
      scan("scan", `${penguins}/islands/biscoe.csv`),
      madeFrom(udf("count", resnet), brainglobe),
    ]);
    const [first, second] = resourceGraphOf(content, schemas).operations;
    expect(first.reads).toEqual([{ resource: penguins, file: "islands/biscoe.csv" }]);
    expect(second.reads).toEqual([
      { resource: resnet },
      { resource: "/external-resource/9/abc123", file: "analysis.py" },
    ]);
  });

  it("keeps each version without a file, and each external resource with its name and commit", () => {
    const content = workflowContent([scan("scan", `${penguins}/a.csv`), madeFrom(udf("count"), brainglobe)]);
    expect(resourceGraphOf(content, schemas).resources.filter(node => node.kind !== "result")).toEqual([
      { kind: "dataset", id: penguins, path: { kind: "dataset", owner: "texera", name: "penguins", version: "v1" } },
      { kind: "external-resource", id: "/external-resource/9/abc123", rid: 9, name: "brainglobe", revision: "abc123" },
    ]);
  });

  it("draws what is put on a session's draft once, with what operations read, and what no operator names after", () => {
    const repository: DraftResource = { rid: 9, name: "brainglobe", revision: "abc123" };
    const content = {
      ...workflowContent([scan("scan", `${penguins}/a.csv`)]),
      resources: [{ path: penguins }, repository, { path: resnet }],
    };
    const graph = resourceGraphOf(content, schemas);
    expect(shape(graph).resources).toEqual([
      `dataset ${penguins}`,
      "result scan:output-0",
      "external-resource /external-resource/9/abc123",
      `model ${resnet}`,
    ]);
    expect([...graph.put]).toEqual([
      [penguins, penguins],
      ["/external-resource/9/abc123", "/external-resource/9/abc123"],
      [resnet, resnet],
    ]);
  });

  it("draws a version put on a draft by a path written otherwise, kept by that path, and leaves out what is none", () => {
    const content = { ...emptyContent, resources: [{ path: "texera/penguins/v1/a.csv" }, { path: "penguins" }] };
    const graph = resourceGraphOf(content, schemas);
    expect(shape(graph).resources).toEqual([`dataset ${penguins}`]);
    expect([...graph.put]).toEqual([[penguins, "texera/penguins/v1/a.csv"]]);
  });

  it("names each result's operation and port, and the port where the operator names it", () => {
    const split = operator("Split", "split");
    const named = {
      ...split,
      outputPorts: split.outputPorts.map((port, index) => ({ ...port, displayName: ["train", ""][index] })),
    };
    expect(resourceGraphOf(workflowContent([named]), schemas).resources).toEqual([
      { kind: "result", id: "split:output-0", operation: "split", portID: "output-0", port: 0, portName: "train" },
      { kind: "result", id: "split:output-1", operation: "split", portID: "output-1", port: 1 },
    ]);
  });

  it("names each operation as the operator goes by, and says which are left out of executions", () => {
    const content = workflowContent([
      { ...operator("Filter", "kept"), customDisplayName: "Heavy ones" },
      { ...operator("Filter", "off"), isDisabled: true },
      // A name that was cleared is no name: it goes by its type's, which is its id for a type the backend lacks.
      { ...operator("Filter", "odd"), operatorType: "Unknown", customDisplayName: undefined },
    ]);
    expect(resourceGraphOf(content, schemas).operations.map(({ name, disabled }) => [name, disabled])).toEqual([
      ["Heavy ones", false],
      ["Filter", true],
      ["Unknown", false],
    ]);
  });

  const comments = [{ content: "Why 3600?", creationTime: "2026-12-19", creatorName: "Grace", creatorID: 2 }];
  const box = (commentBoxID: string, x: number, y: number) => ({
    commentBoxID,
    comments,
    commentBoxPosition: { x, y },
  });

  it("keeps each comment box as a note, and nothing else, with no operation near it in a workflow of none", () => {
    expect(resourceGraphOf({ ...emptyContent, commentBoxes: [box("box", 10, 20)] }, schemas)).toEqual({
      resources: [],
      operations: [],
      notes: [{ id: "box", comments }],
      put: new Map(),
    });
  });

  it("puts each note beside the operation whose operator stands nearest to it on the workflow's canvas", () => {
    // In a row, 300 apart: scan at 0, filter at 300, limit at 600.
    const content = {
      ...workflowContent([scan("scan"), operator("Filter", "filter"), operator("Limit", "limit")]),
      commentBoxes: [box("by-filter", 340, -90), box("by-limit", 900, 400), box("between", 150, 0)],
    };
    expect(resourceGraphOf(content, schemas).notes.map(({ id, near }) => [id, near])).toEqual([
      ["by-filter", "filter"],
      ["by-limit", "limit"],
      // As near to the scan as to the filter: the first of them.
      ["between", "scan"],
    ]);
  });
});
