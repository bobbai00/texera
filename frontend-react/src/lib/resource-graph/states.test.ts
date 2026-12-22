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
import type { ExecutionSnapshot, OperatorProgress, OperatorResult } from "@/lib/execution/client";
import type { Attribute } from "@/lib/workflow/compilation";
import { operation, operatorMetadata, read, workflowContent } from "@/testing/workflow";
import { resourceGraphOf } from "./graph";
import { type ExecutionShown, progressOf, type ResultStatus, resultStatusesOf } from "./states";

const schemas = new Map(operatorMetadata.operators.map(schema => [schema.operatorType, schema]));

/** A scan and a filter after it: the filter's result is the one each case looks at. */
const chain = resourceGraphOf(
  workflowContent([operation("CSVFileScan", "scan"), operation("Filter", "filter")], [read("scan", "filter")]),
  schemas
);
const at = (state: string, outputRows = 3): OperatorProgress => ({ state, inputRows: 10, outputRows });
const table = (totalRows: number, earlier?: number): OperatorResult => ({
  kind: "table",
  totalRows,
  revision: 1,
  ...(earlier !== undefined && { earlier: { executionId: earlier } }),
});
const chart: OperatorResult = { kind: "visualization", html: "<p>bars</p>", revision: 1 };
const columns = (...names: string[]): Attribute[] =>
  names.map(attributeName => ({ attributeName, attributeType: "string" }));

/** Where the filter's result stands, as the editor shows this. */
const filterResult = (shown: ExecutionShown) => resultStatusesOf(chain, shown)["filter:output-0"];

describe("resultStatusesOf", () => {
  it.each<[string, ExecutionShown, ResultStatus]>([
    ["planned, with no execution shown", {}, { state: "planned", visualization: false, earlier: false }],
    [
      "planned while its operator has not started, with no rows said",
      { progress: { filter: at("Uninitialized", 0) } },
      { state: "planned", visualization: false, earlier: false, operatorState: "Uninitialized" },
    ],
    ...["Initializing", "Running", "Pausing", "Paused", "Resuming", "Recovering"].map(
      (state): [string, ExecutionShown, ResultStatus] => [
        `running while its operator is ${state}, with the rows put out so far`,
        { progress: { filter: at(state) } },
        { state: "running", rows: 3, visualization: false, earlier: false, operatorState: state },
      ]
    ),
    [
      "running while its operator works, though the rows so far are kept",
      { progress: { filter: at("Running") }, results: { filter: { 0: table(2) } } },
      { state: "running", rows: 2, visualization: false, earlier: false, operatorState: "Running" },
    ],
    [
      "kept once its operator completed and its rows are stored, by how many are stored",
      { progress: { filter: at("Completed") }, results: { filter: { 0: table(5) } } },
      { state: "kept", rows: 5, visualization: false, earlier: false, operatorState: "Completed" },
    ],
    [
      "not kept once its operator completed and nothing stored its rows",
      { progress: { filter: at("Completed") } },
      { state: "not-kept", rows: 3, visualization: false, earlier: false, operatorState: "Completed" },
    ],
    ...["Failed", "Killed", "Terminated"].map((state): [string, ExecutionShown, ResultStatus] => [
      `failed when its operator is ${state}`,
      { progress: { filter: at(state) }, results: { filter: { 0: table(1) } } },
      { state: "failed", rows: 1, visualization: false, earlier: false, operatorState: state },
    ]),
    [
      "kept by an earlier execution that still holds, with nothing of it in the execution shown",
      { results: { filter: { 0: table(7, 41) } } },
      { state: "kept", rows: 7, visualization: false, earlier: true },
    ],
    [
      "planned when its operator's state is one the app does not know and nothing is kept",
      { progress: { filter: at("Sleeping") } },
      { state: "planned", visualization: false, earlier: false, operatorState: "Sleeping" },
    ],
    [
      "a visualization that is kept, with no rows said",
      { progress: { filter: at("Completed", 1) }, results: { filter: { 0: chart } } },
      { state: "kept", rows: 1, visualization: true, earlier: false, operatorState: "Completed" },
    ],
    [
      "with its columns, as the compiling service says them",
      { outputSchemas: { filter: [columns("name", "mass")] } },
      { state: "planned", columns: 2, visualization: false, earlier: false },
    ],
    [
      "a visualization before it is made, from the one column of a page its operator puts out",
      { outputSchemas: { filter: [columns("html-content")] } },
      { state: "planned", columns: 1, visualization: true, earlier: false },
    ],
    [
      "with no columns where the compiling service says none, or of another output",
      { outputSchemas: { filter: [undefined, columns("a")] } },
      { state: "planned", visualization: false, earlier: false },
    ],
  ])("says a result is %s", (_, shown, expected) => {
    expect(filterResult(shown)).toEqual(expected);
  });

  it("gives each result of an operation with two outputs its state, and its own rows where it is kept", () => {
    const graph = resourceGraphOf(workflowContent([operation("Split", "split")]), schemas);
    const shown: ExecutionShown = {
      progress: { split: at("Completed", 9) },
      results: { split: { 0: table(6) } },
      outputSchemas: { split: [columns("a"), columns("a", "b")] },
    };
    expect(resultStatusesOf(graph, shown)).toEqual({
      "split:output-0": {
        state: "kept",
        rows: 6,
        columns: 1,
        visualization: false,
        earlier: false,
        operatorState: "Completed",
      },
      "split:output-1": {
        state: "not-kept",
        columns: 2,
        visualization: false,
        earlier: false,
        operatorState: "Completed",
      },
    });
  });

  it("gives the second output of an operation the rows kept of it, not those of the first", () => {
    const graph = resourceGraphOf(workflowContent([operation("Split", "split")]), schemas);
    const shown: ExecutionShown = {
      progress: { split: at("Completed", 9) },
      results: { split: { 0: table(6), 1: table(3) } },
    };
    const statuses = resultStatusesOf(graph, shown);
    expect([statuses["split:output-0"].rows, statuses["split:output-1"].rows]).toEqual([6, 3]);
    expect(statuses["split:output-1"].state).toBe("kept");
  });

  it("says the version of a result the workflow keeps that holds what is shown of it", () => {
    expect(filterResult({ results: { filter: { 0: { ...table(10), version: 2 } } } })).toMatchObject({
      state: "kept",
      rows: 10,
      version: 2,
    });
    expect(filterResult({ results: { filter: { 0: table(10) } } })).not.toHaveProperty("version");
  });

  it("counts no rows of an operation the execution reused, but those of a result of it that is read", () => {
    const reused: OperatorProgress = { state: "Completed", inputRows: 0, outputRows: 0, reused: true };
    expect(filterResult({ progress: { filter: reused } })).toEqual({
      state: "not-kept",
      visualization: false,
      earlier: false,
      operatorState: "Completed",
      reused: true,
    });
    expect(filterResult({ progress: { filter: reused }, results: { filter: { 0: table(10) } } })).toMatchObject({
      state: "kept",
      rows: 10,
      reused: true,
    });
  });

  it("keeps a result of an operation left out of executions planned, whatever is said of its operator", () => {
    const graph = resourceGraphOf(workflowContent([{ ...operation("Filter", "off"), disabled: true }]), schemas);
    expect(resultStatusesOf(graph, { progress: { off: at("Completed") }, results: { off: { 0: table(4) } } })).toEqual({
      "off:output-0": { state: "planned", visualization: false, earlier: false },
    });
  });

  it("says nothing of an operation that makes no result", () => {
    const graph = resourceGraphOf(workflowContent([{ ...operation("Filter", "sink"), outputPorts: [] }]), schemas);
    expect(resultStatusesOf(graph, { progress: { sink: at("Completed") } })).toEqual({});
  });
});

describe("progressOf", () => {
  const at = (state: string): OperatorProgress => ({ state, inputRows: 10, outputRows: 4 });
  const execution: Pick<ExecutionSnapshot, "state" | "operators" | "console" | "errors"> = {
    state: "Running",
    operators: { scan: at("Completed"), udf: at("Running"), limit: at("Running") },
    console: {},
    errors: [],
  };

  it("says what the engine says of each operator while nothing went wrong", () => {
    expect(progressOf(execution)).toEqual(execution.operators);
  });

  it("fails an operator that said it went wrong, which the engine holds at work", () => {
    const console = {
      udf: [
        { kind: "PRINT", title: "", message: "starting" },
        { kind: "ERROR", title: "ValueError", message: "TEST failure" },
      ],
      limit: [{ kind: "PRINT", title: "", message: "fine" }],
    };
    expect(progressOf({ ...execution, console })).toEqual({
      scan: at("Completed"),
      udf: { ...at("Running"), state: "Failed" },
      limit: at("Running"),
    });
  });

  it("fails an operator a fatal error names", () => {
    const errors = [{ message: "Cannot cast", operatorId: "limit" }, { message: "About no operator" }];
    expect(progressOf({ ...execution, state: "Failed", errors }).limit.state).toBe("Failed");
  });

  it("stops what a stopped execution left at work, and keeps what it finished", () => {
    expect(progressOf({ ...execution, state: "Killed" })).toEqual({
      scan: at("Completed"),
      udf: { ...at("Running"), state: "Killed" },
      limit: { ...at("Running"), state: "Killed" },
    });
    const graph = resourceGraphOf(workflowContent([operation("Limit", "limit")]), schemas);
    const statuses = resultStatusesOf(graph, { progress: progressOf({ ...execution, state: "Killed" }) });
    expect(statuses["limit:output-0"].state).toBe("failed");
  });
});
