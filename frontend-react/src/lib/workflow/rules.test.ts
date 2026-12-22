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
  externalResource,
  note,
  operation,
  read,
  readCode,
  readFile,
  readParameter,
  readResultVersion,
  resultVersion,
  version,
  versionParameter,
  workflowContent,
} from "@/testing/workflow";
import type { OperationNode, Port, Read, WorkflowContent } from "./model";
import { brokenRules, changeProblem, cycleProblem, newlyBroken } from "./rules";

/** The rules a workflow breaks, in words, in the order they are checked: words that two break, once. */
const wordsOf = (content: WorkflowContent) => [...new Set([...brokenRules(content).values()].map(rule => rule.words))];

/**
 * A workflow that keeps every rule: a scan reads a file of penguins; a filter reads the scan's result; a join reads
 * both results; a UDF reads the join's, takes a version of resnet as a parameter, and its code was made from a file of
 * a repository; and a bar chart reads the UDF's result. Beside them, a note.
 */
const workflow: WorkflowContent = {
  ...workflowContent(
    [
      operation("CSVFileScan", "scan"),
      operation("Filter", "filter"),
      operation("HashJoin", "join"),
      operation("PythonUDFV2", "udf", { uiParameters: [versionParameter("weights")] }),
      operation("BarChart", "chart"),
    ],
    [
      readFile("penguins", "scan", "penguins.csv"),
      read("scan", "filter"),
      read("scan", "join", 0),
      read("filter", "join", 1),
      read("join", "udf"),
      readParameter("resnet", "udf", "weights"),
      readCode("repo", "udf", "analysis.py", "count_points"),
      read("udf", "chart"),
    ],
    [version("penguins", 7, 1), version("resnet", 9, 3, { x: -300, y: 200 })]
  ),
  externalResources: [externalResource("repo", 21, "9f3b2c1")],
  notes: [note("note", { x: 0, y: 300 })],
};

/** The workflow with something added to some of its parts. */
const adding = (parts: Partial<WorkflowContent>): WorkflowContent => ({
  ...workflow,
  versions: [...workflow.versions, ...(parts.versions ?? [])],
  results: [...workflow.results, ...(parts.results ?? [])],
  resultVersions: [...workflow.resultVersions, ...(parts.resultVersions ?? [])],
  operations: [...workflow.operations, ...(parts.operations ?? [])],
  reads: [...workflow.reads, ...(parts.reads ?? [])],
  notes: [...workflow.notes, ...(parts.notes ?? [])],
});

/** The workflow with one of its reads, by its id, made another. */
const changingRead = (id: string, change: Partial<Read>): WorkflowContent => ({
  ...workflow,
  reads: workflow.reads.map(each => (each.id === id ? { ...each, ...change } : each)),
});

/** A Limit of its own, which nothing reads and which reads nothing, with these ports and the results it makes. */
function limitWith(inputPorts: string[], outputPorts: string[]): Partial<WorkflowContent> {
  const port = (portID: string): Port => ({ portID, displayName: "", disallowMultiInputs: false });
  const limit: OperationNode = {
    ...operation("Limit", "odd"),
    inputPorts: inputPorts.map(port),
    outputPorts: outputPorts.map(port),
  };
  const ports = [...new Set(outputPorts)];
  return {
    operations: [limit],
    results: ports.map(each => ({
      id: `odd:${each}`,
      operation: "odd",
      port: each,
      kept: false,
      position: limit.position,
    })),
  };
}

describe("brokenRules", () => {
  it("finds nothing wrong with a workflow that keeps every rule", () => {
    expect(wordsOf(workflow)).toEqual([]);
  });

  it("lets a resource be read by many operations, and one operation read it twice, each time into its own port", () => {
    const selfJoin = adding({
      operations: [operation("HashJoin", "self")],
      results: [{ id: "self:output-0", operation: "self", port: "output-0", kept: false, position: { x: 0, y: 0 } }],
      reads: [read("filter", "self", 0), read("filter", "self", 1)],
    });

    expect(wordsOf(selfJoin)).toEqual([]);
  });

  it("lets an input that takes many results read many, and the code read each file it was made from", () => {
    const many = adding({
      operations: [operation("Union", "union")],
      results: [{ id: "union:output-0", operation: "union", port: "output-0", kept: false, position: { x: 0, y: 0 } }],
      reads: [read("scan", "union"), read("filter", "union"), readCode("repo", "udf", "other.py")],
    });

    expect(wordsOf(many)).toEqual([]);
  });

  it("lets an input read a version of a result a workflow keeps, as it reads a result", () => {
    const reading = adding({
      resultVersions: [resultVersion("counts", 40, 3)],
      operations: [operation("Union", "union")],
      results: [{ id: "union:output-0", operation: "union", port: "output-0", kept: false, position: { x: 0, y: 0 } }],
      reads: [read("scan", "union"), readResultVersion("counts", "union")],
    });

    expect(wordsOf(reading)).toEqual([]);
  });

  it.each<[string, () => WorkflowContent]>([
    ["Something on the workflow has no id.", () => adding({ notes: [note("", { x: 0, y: 0 })] })],
    ["Two things on the workflow are penguins.", () => adding({ resultVersions: [resultVersion("penguins", 40, 3)] })],
    [
      "CSV File Scan reads a version of a dataset or a model into its setting fileName.",
      () => ({
        ...adding({ resultVersions: [resultVersion("counts", 40, 3)] }),
        reads: workflow.reads.map(each =>
          each.id === "penguins->scan:fileName" ? { ...each, resource: "counts" } : each
        ),
      }),
    ],
    [
      "Filter reads that version of a result into input 1 already.",
      () =>
        adding({
          resultVersions: [resultVersion("counts", 40, 3)],
          reads: [readResultVersion("counts", "filter"), { ...readResultVersion("counts", "filter"), id: "again" }],
        }),
    ],
    ["Two things on the workflow are penguins.", () => adding({ notes: [note("penguins", { x: 0, y: 0 })] })],
    [
      "Two things on the workflow are scan->filter:0.",
      () => adding({ notes: [note("scan->filter:0", { x: 0, y: 0 })] }),
    ],
    [
      "Limit has a port input-01, which is not named input-<place>.",
      () => adding(limitWith(["input-01"], ["output-0"])),
    ],
    ["Limit has a port out-0, which is not named output-<place>.", () => adding(limitWith(["input-0"], ["out-0"]))],
    ["Limit has two ports input-0.", () => adding(limitWith(["input-0", "input-0"], ["output-0"]))],
    ["Limit has two ports output-0.", () => adding(limitWith(["input-0"], ["output-0", "output-0"]))],
    [
      "A result is made by an operation that is not on the workflow.",
      () =>
        adding({
          results: [
            { id: "gone:output-0", operation: "gone", port: "output-0", kept: false, position: { x: 0, y: 0 } },
          ],
        }),
    ],
    [
      "A result of Filter is made by a port it does not have.",
      () =>
        adding({
          results: [{ id: "extra", operation: "filter", port: "output-1", kept: false, position: { x: 0, y: 0 } }],
        }),
    ],
    [
      "Output 1 of Filter makes two results.",
      () =>
        adding({
          results: [{ id: "again", operation: "filter", port: "output-0", kept: false, position: { x: 0, y: 0 } }],
        }),
    ],
    [
      "Output 1 of Bar Chart makes no result.",
      () => ({ ...workflow, results: workflow.results.filter(result => result.operation !== "chart") }),
    ],
    [
      "Something is read into an operation that is not on the workflow.",
      () => adding({ reads: [{ id: "stray", resource: "scan:output-0", operation: "gone", port: "input-0" }] }),
    ],
    [
      "Filter reads something that is not on the workflow.",
      () => adding({ reads: [{ id: "stray", resource: "elsewhere", operation: "filter", port: "input-0" }] }),
    ],
    ["Filter has no port input-1.", () => changingRead("scan->filter:0", { port: "input-1" })],
    ["Filter has no port output-0.", () => changingRead("scan->filter:0", { port: "output-0" })],
    [
      "Filter reads only results and versions of results into input 1.",
      () => changingRead("scan->filter:0", { resource: "penguins" }),
    ],
    [
      "Hash Join reads only results and versions of results into its input left.",
      () => changingRead("scan->join:0", { resource: "repo" }),
    ],
    [
      "CSV File Scan reads a version of a dataset or a model into its setting fileName.",
      () => changingRead("penguins->scan:fileName", { resource: "repo" }),
    ],
    [
      "Python UDF reads a version of a dataset or a model into its parameter weights.",
      () => changingRead("resnet->udf:weights", { resource: "scan:output-0" }),
    ],
    [
      "Python UDF reads a whole version into its parameter weights, not a file of it.",
      () => changingRead("resnet->udf:weights", { file: "weights.pt" }),
    ],
    [
      "Python UDF reads its code from an external resource.",
      () => changingRead("repo->udf:code:analysis.py", { resource: "penguins" }),
    ],
    [
      "CSV File Scan reads one resource into its setting fileName.",
      () => adding({ reads: [{ ...readFile("resnet", "scan", "labels.csv"), id: "second" }] }),
    ],
    [
      "Python UDF reads one resource into its parameter weights.",
      () => adding({ reads: [{ ...readParameter("penguins", "udf", "weights"), id: "second" }] }),
    ],
    [
      "Bar Chart reads one resource into input 1.",
      () => adding({ reads: [{ ...read("filter", "chart"), id: "second" }] }),
    ],
    [
      "CSV File Scan has no port setting:limit.",
      () => changingRead("penguins->scan:fileName", { port: "setting:limit" }),
    ],
    [
      "Filter has no port parameter:weights.",
      () => adding({ reads: [{ ...readParameter("resnet", "filter", "weights"), id: "stray" }] }),
    ],
    [
      "Filter reads that result into input 1 already.",
      () => adding({ reads: [{ ...read("scan", "filter"), id: "again" }] }),
    ],
    [
      "Python UDF reads that external resource into its code already.",
      () => adding({ reads: [{ ...readCode("repo", "udf", "analysis.py", "count_points"), id: "again" }] }),
    ],
    [
      "Limit lists no input ports.",
      () =>
        adding({ operations: [{ ...operation("Limit", "odd"), inputPorts: undefined } as unknown as OperationNode] }),
    ],
    [
      "Limit has no settings.",
      () => adding({ operations: [{ ...operation("Limit", "odd"), settings: null } as unknown as OperationNode] }),
    ],
    [
      "A read names no operation, port or resource.",
      () => adding({ reads: [{ id: "stray", resource: "scan:output-0", operation: "filter" } as unknown as Read] }),
    ],
  ])("says %j", (problem, broken) => {
    expect(wordsOf(broken())).toEqual([problem]);
  });

  it("names each problem once, by the name an operation goes by, or else its operator type", () => {
    const stray = (id: string): Read => ({ id, resource: "elsewhere", operation: "filter", port: "input-0" });
    const named = {
      ...workflow,
      operations: workflow.operations.map(each =>
        each.id === "filter" ? { ...each, name: "Heavy ones" } : each.id === "join" ? { ...each, name: "" } : each
      ),
    };

    expect(wordsOf({ ...named, reads: [...named.reads, stray("a"), stray("b")] })).toEqual([
      "Heavy ones reads something that is not on the workflow.",
    ]);
    expect(
      wordsOf({
        ...named,
        reads: named.reads.map(each => (each.id === "scan->join:0" ? { ...each, resource: "penguins" } : each)),
      })
    ).toEqual(["HashJoin reads only results and versions of results into its input left."]);
  });

  it("says every rule a workflow breaks, each once", () => {
    const problems = wordsOf(
      adding({
        notes: [note("", { x: 0, y: 0 })],
        reads: [read("join", "filter"), { id: "stray", resource: "elsewhere", operation: "filter", port: "input-0" }],
      })
    );

    expect(problems).toEqual([
      "Something on the workflow has no id.",
      "Filter reads something that is not on the workflow.",
    ]);
  });

  it("checks no other rule of a workflow whose parts are not in the shape they read", () => {
    const portless = { ...operation("Limit", "odd"), outputPorts: "output-0" } as unknown as OperationNode;

    expect(wordsOf(adding({ operations: [portless], reads: [read("join", "filter")] }))).toEqual([
      "Limit lists no output ports.",
    ]);
    expect(wordsOf({ ...workflow, notes: [null] } as unknown as WorkflowContent)).toEqual([
      "Something on the workflow has no id.",
    ]);
  });

  it("lets any operation read the code it was made from", () => {
    expect(wordsOf(adding({ reads: [readCode("repo", "filter", "filters.py")] }))).toEqual([]);
  });
});

describe("cycleProblem", () => {
  it("finds no cycle for a read of a result of an operation before, of a version, or of an external resource", () => {
    expect(cycleProblem(workflow, "scan:output-0", "chart")).toBeUndefined();
    expect(cycleProblem(workflow, "penguins", "chart")).toBeUndefined();
    expect(cycleProblem(workflow, "repo", "scan")).toBeUndefined();
  });

  it("names the operations around the cycle a read would close, the one it is read into first and again at the end", () => {
    expect(cycleProblem(workflow, "chart:output-0", "filter")).toBe(
      "That would close a cycle: Filter → Hash Join → Python UDF → Bar Chart → Filter."
    );
  });

  it("finds an operation that would read its own result", () => {
    expect(cycleProblem(workflow, "filter:output-0", "filter")).toBe("That would close a cycle: Filter → Filter.");
  });

  it("refuses nothing for a cycle elsewhere, as in a workflow saved so", () => {
    const saved = adding({ reads: [read("join", "filter")] });

    expect(cycleProblem(saved, "scan:output-0", "chart")).toBeUndefined();
  });
});

describe("changeProblem", () => {
  it("refuses nothing of a change that breaks no rule", () => {
    expect(changeProblem(workflow, adding({ reads: [readCode("repo", "udf", "other.py")] }))).toBeUndefined();
    expect(changeProblem(workflow, workflow)).toBeUndefined();
  });

  it("says the first rule a change breaks", () => {
    const after = adding({ notes: [note("", { x: 0, y: 0 })], reads: [read("join", "filter")] });

    expect(changeProblem(workflow, after)).toBe("Something on the workflow has no id.");
    expect(changeProblem(workflow, adding({ reads: [read("join", "filter")] }))).toBe(
      "That would close a cycle: Filter → Hash Join → Filter."
    );
  });

  it("refuses a read that closes a cycle, though another cycle was there before", () => {
    const saved = adding({ reads: [read("join", "filter")] });

    expect(changeProblem(saved, { ...saved, reads: [...saved.reads, read("chart", "udf")] })).toBe(
      "That would close a cycle: Python UDF → Bar Chart → Python UDF."
    );
  });

  it("names every rule a change breaks anew, each with the nodes and edges that break it", () => {
    const stray: Read = { id: "stray", resource: "elsewhere", operation: "filter", port: "input-0" };
    const after = adding({ reads: [stray, read("join", "filter")] });

    expect(newlyBroken(workflow, after).map(({ words, by }) => [words, by])).toEqual([
      ["Filter reads something that is not on the workflow.", ["stray"]],
      ["That would close a cycle: Filter → Hash Join → Filter.", ["join->filter:0"]],
    ]);
  });

  it("refuses nothing for a rule that was broken before, as by a workflow saved so, but a rule broken anew", () => {
    const stray: Read = { id: "stray", resource: "elsewhere", operation: "filter", port: "input-0" };
    const saved = adding({ reads: [stray] });

    expect(changeProblem(saved, { ...saved, notes: [] })).toBeUndefined();
    expect(changeProblem(saved, { ...saved, reads: [...saved.reads, read("join", "filter")] })).toBe(
      "That would close a cycle: Filter → Hash Join → Filter."
    );
  });

  it("refuses nothing for a rule broken before that reads otherwise after the change", () => {
    const stray: Read = { id: "stray", resource: "elsewhere", operation: "filter", port: "input-0" };
    const saved = adding({ reads: [stray, read("join", "filter")] });

    // The operation the problems name is renamed.
    const renamed = {
      ...saved,
      operations: saved.operations.map(each => (each.id === "filter" ? { ...each, name: "Heavy ones" } : each)),
    };
    expect(wordsOf(renamed)).toEqual(["Heavy ones reads something that is not on the workflow."]);
    expect(changeProblem(saved, renamed)).toBeUndefined();

    // The operations are listed in another order, and the cycle's reads are as they were.
    expect(changeProblem(saved, { ...saved, operations: saved.operations.toReversed() })).toBeUndefined();
  });

  it("refuses a read that breaks a rule anew, though another broke it before in the same words", () => {
    const stray = (id: string): Read => ({ id, resource: "elsewhere", operation: "filter", port: "input-0" });
    const saved = adding({ reads: [stray("a")] });

    expect(changeProblem(saved, { ...saved, reads: [...saved.reads, stray("b")] })).toBe(
      "Filter reads something that is not on the workflow."
    );
  });
});
