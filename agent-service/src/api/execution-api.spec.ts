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

import { describe, expect, test } from "bun:test";
import {
  adaptCreateExecutionFailure,
  adaptLegacySyncExecutionResult,
  parseCreateExecutionResponse,
} from "./execution-api";
import { ConsoleMessageType, OperatorState, WorkflowExecutionState, WorkflowFatalErrorType } from "../types/execution";
import type { WorkflowContent as SentWorkflow } from "./v1/gen";

// A WorkflowFatalError as the Dashboard service writes one for a workflow that does not compile.
function compilationError(operatorId: string, message: string) {
  return {
    type: { name: "COMPILATION_ERROR" },
    timestamp: { seconds: 1794873600, nanos: 5 },
    message,
    details: `${message}\n\tat org.apache.texera.common.compiler.WorkflowCompiler.compile`,
    operatorId,
    workerId: "",
  };
}

describe("parseCreateExecutionResponse", () => {
  test("reads the execution's id from the Dashboard's answer", () => {
    expect(parseCreateExecutionResponse({ eid: 345 })).toEqual({ eid: 345 });
  });

  test("reads nothing of the answer beside the execution's id", () => {
    expect(parseCreateExecutionResponse({ eid: 345, executionName: "agent-execution" })).toEqual({ eid: 345 });
  });

  test.each([
    ["no execution id", {}],
    ["an execution id that is text", { eid: "345" }],
    ["an execution id that is not a whole number", { eid: 3.5 }],
    ["an execution id below 1", { eid: 0 }],
    ["no object at all", null],
  ])("refuses an answer with %s", (_case, answer) => {
    expect(() => parseCreateExecutionResponse(answer)).toThrow("Invalid create-execution response");
  });
});

describe("adaptCreateExecutionFailure", () => {
  const origin = { x: 0, y: 0 };
  /** A workflow of these operations, each making one result, and reads of one's result by another. */
  const workflowOf = (operations: [string, string][], reads: [string, string][]): SentWorkflow => ({
    versions: [],
    externalResources: [],
    results: operations.map(([id]) => ({
      id: `${id}:output-0`,
      operation: id,
      port: "output-0",
      kept: false,
      position: origin,
    })),
    resultVersions: [],
    operations: operations.map(([id, operatorType]) => ({
      id,
      operatorType,
      operatorVersion: "1",
      settings: {},
      inputPorts: [{ portID: "input-0" }],
      outputPorts: [{ portID: "output-0" }],
      position: origin,
    })),
    reads: reads.map(([from, to]) => ({
      id: `${from}->${to}`,
      resource: `${from}:output-0`,
      operation: to,
      port: "input-0",
    })),
    notes: [],
    settings: { dataTransferBatchSize: 400 },
  });
  // A scan, a filter on what it reads, and a sort of what the filter keeps, listed downstream first.
  const pipelineOperations: [string, string][] = [
    ["sort-3", "Sort"],
    ["filter-1", "Filter"],
    ["scan-2", "CSVFileScan"],
  ];
  const pipeline = workflowOf(pipelineOperations, [
    ["filter-1", "sort-3"],
    ["scan-2", "filter-1"],
  ]);
  const notCompiled = (operatorErrors: unknown) =>
    JSON.stringify({ code: 400, message: "The workflow does not compile.", eid: 345, operatorErrors });

  test("turns a workflow that does not compile into each operator's error, an operator before those downstream of it", () => {
    const summary = adaptCreateExecutionFailure(
      400,
      "Bad Request",
      // Keyed in an order that is not the workflow's.
      notCompiled({
        "filter-1": compilationError("filter-1", "java.lang.RuntimeException: column age does not exist"),
        "sort-3": compilationError("sort-3", "java.lang.RuntimeException: column age does not exist"),
        "scan-2": compilationError("scan-2", "java.lang.RuntimeException: No file selected."),
      }),
      pipeline
    );

    expect(summary.state).toBe(WorkflowExecutionState.COMPILATION_FAILED);
    expect(summary.operators).toEqual({});
    expect(summary.errors.map(error => [error.type.name, error.operatorId, error.message])).toEqual([
      [WorkflowFatalErrorType.COMPILATION_ERROR, "scan-2", "java.lang.RuntimeException: No file selected."],
      [WorkflowFatalErrorType.COMPILATION_ERROR, "filter-1", "java.lang.RuntimeException: column age does not exist"],
      [WorkflowFatalErrorType.COMPILATION_ERROR, "sort-3", "java.lang.RuntimeException: column age does not exist"],
    ]);
  });

  test("lists operators that do not depend on one another in the workflow's order, and drops no error", () => {
    const twoScans = workflowOf(
      [
        ["scan-z", "CSVFileScan"],
        ["scan-a", "CSVFileScan"],
      ],
      // A read that closes a cycle does not stop the listing.
      [
        ["scan-z", "scan-a"],
        ["scan-a", "scan-z"],
      ]
    );

    const summary = adaptCreateExecutionFailure(
      400,
      "Bad Request",
      notCompiled({
        ghost: compilationError("ghost", "g"),
        "scan-a": compilationError("scan-a", "a"),
        "scan-z": compilationError("scan-z", "z"),
      }),
      twoScans
    );

    // The error of an operator the workflow does not have comes last.
    expect(summary.errors.map(error => error.operatorId)).toEqual(["scan-a", "scan-z", "ghost"]);
  });

  test("reports no error for an operator that has none, whatever it is called", () => {
    // An id that every object answers to, as a member it inherits.
    const workflow = workflowOf([["toString", "Sort"], ...pipelineOperations], []);

    const summary = adaptCreateExecutionFailure(
      400,
      "Bad Request",
      notCompiled({ "scan-2": compilationError("scan-2", "java.lang.RuntimeException: No file selected.") }),
      workflow
    );

    expect(summary.errors.map(error => error.operatorId)).toEqual(["scan-2"]);
  });

  test("reads only each error's message", () => {
    const summary = adaptCreateExecutionFailure(
      400,
      "Bad Request",
      notCompiled({ "udf-1": { message: "invalid syntax" } }),
      pipeline
    );

    expect(summary.state).toBe(WorkflowExecutionState.COMPILATION_FAILED);
    expect(summary.errors).toHaveLength(1);
    expect(summary.errors[0]).toMatchObject({
      type: { name: WorkflowFatalErrorType.COMPILATION_ERROR },
      message: "invalid syntax",
      details: "",
      operatorId: "udf-1",
      workerId: "",
    });
  });

  test.each([
    [400, "Bad Request", "The request names no computing unit to run the workflow on."],
    [403, "Forbidden", "You may not run workflows on computing unit 3."],
    [409, "Conflict", "Computing unit 3 is terminated."],
    [500, "Internal Server Error", "Execution 345 could not be created: its plan could not be made."],
    [504, "Gateway Timeout", "Execution 345 could not be created: compiling the workflow took longer than 60 seconds."],
    // The execution is created, and its computing unit does not start it, or does not say.
    [409, "Conflict", "Execution 345 could not be started on computing unit 3. This is computing unit 5, not 3."],
    [503, "Service Unavailable", "Execution 345 could not be started: computing unit 3 could not be reached."],
    [504, "Gateway Timeout", "Computing unit 3 did not answer whether it started execution 345. It may be running."],
  ])("turns a %d refusal into an error with its status and message", (status, statusText, message) => {
    const summary = adaptCreateExecutionFailure(
      status,
      statusText,
      JSON.stringify({ code: status, message }),
      pipeline
    );

    expect(summary.state).toBe(WorkflowExecutionState.ERROR);
    expect(summary.operators).toEqual({});
    expect(summary.errors).toHaveLength(1);
    expect(summary.errors[0]).toMatchObject({
      type: { name: WorkflowFatalErrorType.EXECUTION_FAILURE },
      message: `Execution request failed: ${status} ${statusText} - ${message}`,
      operatorId: "",
    });
  });

  test("takes an answer that is not JSON as it is", () => {
    const body = "Credentials are required to access this resource.\n";

    const summary = adaptCreateExecutionFailure(401, "Unauthorized", body, pipeline);

    expect(summary.state).toBe(WorkflowExecutionState.ERROR);
    expect(summary.errors[0].message).toBe(
      "Execution request failed: 401 Unauthorized - Credentials are required to access this resource."
    );
  });

  test("names only what the answer has: no body, no status text, or a blank message", () => {
    const messageOf = (status: number, statusText: string, body: string) =>
      adaptCreateExecutionFailure(status, statusText, body, pipeline).errors[0].message;

    expect(messageOf(502, "Bad Gateway", "")).toBe("Execution request failed: 502 Bad Gateway");
    expect(messageOf(503, "", "upstream connect error")).toBe("Execution request failed: 503 - upstream connect error");
    expect(messageOf(500, "Internal Server Error", JSON.stringify({ code: 500, message: " " }))).toBe(
      "Execution request failed: 500 Internal Server Error"
    );
  });

  test("reports a refusal that lists no operator's error by its message", () => {
    const body = JSON.stringify({ code: 400, message: "The workflow does not compile.", eid: 345, operatorErrors: {} });

    const summary = adaptCreateExecutionFailure(400, "Bad Request", body, pipeline);

    expect(summary.state).toBe(WorkflowExecutionState.ERROR);
    expect(summary.errors.map(error => error.message)).toEqual([
      "Execution request failed: 400 Bad Request - The workflow does not compile.",
    ]);
  });

  test.each([
    ["has operators' errors and no message", { eid: 345, operatorErrors: { scan: { message: "No file selected." } } }],
    [
      "lists an operator's error that has no message",
      { code: 400, message: "no", operatorErrors: { scan: { operatorId: "scan" } } },
    ],
    ["has neither a message nor operators' errors", { eid: 345 }],
  ])("reports a 400 that %s as the answer it is", (_case, answer) => {
    const body = JSON.stringify(answer);

    const summary = adaptCreateExecutionFailure(400, "Bad Request", body, pipeline);

    expect(summary.state).toBe(WorkflowExecutionState.ERROR);
    expect(summary.errors.map(error => error.message)).toEqual([`Execution request failed: 400 Bad Request - ${body}`]);
  });
});

describe("adaptLegacySyncExecutionResult", () => {
  test("normalizes sampled table rows, row gaps, counts, and console messages", () => {
    const summary = adaptLegacySyncExecutionResult({
      success: true,
      state: "Completed",
      operators: {
        target: {
          state: "Completed",
          inputTuples: 10,
          outputTuples: 10,
          resultMode: "table",
          result: [
            { __row_index__: 2, name: "alice", score: 1, active: true },
            { __row_index__: 9, name: null, score: { nested: "value" }, active: false },
          ],
          totalRowCount: 10,
          displayedRows: 2,
          truncated: true,
          consoleLogs: [{ msgType: "PRINT", title: "WARNING: sampled", message: "sampled" }],
          warnings: ["WARNING: sampled"],
        },
      },
    });

    expect(summary).not.toHaveProperty("success");
    expect(summary).toMatchObject({
      state: WorkflowExecutionState.COMPLETED,
      errors: [],
      operators: {
        target: {
          state: OperatorState.COMPLETED,
          errorMessages: [],
          consoleMessages: [{ msgType: ConsoleMessageType.PRINT, title: "WARNING: sampled", message: "sampled" }],
          resultSummary: {
            resultMode: { type: "PaginationMode" },
            totalTuplesCount: 10,
          },
        },
      },
    });
    expect(summary.operators.target.resultSummary?.sampleTuples).toEqual([
      [
        2,
        {
          schema: {
            attributes: [
              { attributeName: "name", attributeType: "string" },
              { attributeName: "score", attributeType: "string" },
              { attributeName: "active", attributeType: "string" },
            ],
          },
          fields: ["alice", "1", "true"],
        },
      ],
      [
        9,
        {
          schema: {
            attributes: [
              { attributeName: "name", attributeType: "string" },
              { attributeName: "score", attributeType: "string" },
              { attributeName: "active", attributeType: "string" },
            ],
          },
          fields: [null, '{"nested":"value"}', "false"],
        },
      ],
    ]);
  });

  test("normalizes visualization markers without exposing backend metadata columns", () => {
    const summary = adaptLegacySyncExecutionResult({
      success: true,
      state: "Completed",
      operators: {
        chart: {
          state: "Completed",
          inputTuples: 1,
          outputTuples: 1,
          resultMode: "visualization",
          result: [{ __is_visualization__: true, "html-content": "<p>chart</p>" }],
          totalRowCount: 1,
        },
      },
    });

    expect(summary.operators.chart.resultSummary).toEqual({
      resultMode: { type: "SetSnapshotMode" },
      sampleTuples: [
        [
          0,
          {
            schema: { attributes: [{ attributeName: "html-content", attributeType: "string" }] },
            fields: ["<p>chart</p>"],
          },
        ],
      ],
      totalTuplesCount: 1,
    });
  });

  test("turns operator and workflow error strings into execution failures", () => {
    const summary = adaptLegacySyncExecutionResult({
      success: false,
      state: "Failed",
      operators: {
        broken: {
          state: "Failed",
          inputTuples: 0,
          outputTuples: 0,
          resultMode: "table",
          error: "operator exploded",
        },
      },
      errors: ["workflow stopped"],
    });

    expect(summary.operators.broken.errorMessages[0]).toMatchObject({
      type: { name: WorkflowFatalErrorType.EXECUTION_FAILURE },
      message: "operator exploded",
      operatorId: "broken",
    });
    expect(summary.errors).toHaveLength(1);
    expect(summary.errors[0]).toMatchObject({
      type: { name: WorkflowFatalErrorType.EXECUTION_FAILURE },
      message: "workflow stopped",
      operatorId: "",
    });
  });

  test("normalizes a completed legacy failure to the failed state", () => {
    const summary = adaptLegacySyncExecutionResult({
      success: false,
      state: "Completed",
      operators: {
        target: {
          state: "Completed",
          inputTuples: 1,
          outputTuples: 1,
          resultMode: "table",
          error: "console error",
        },
      },
    });

    expect(summary).not.toHaveProperty("success");
    expect(summary.state).toBe(WorkflowExecutionState.FAILED);
  });

  test("lists an error the unit reports more than once only once, as a failure of the run", () => {
    const summary = adaptLegacySyncExecutionResult({
      success: false,
      state: "Failed",
      operators: {},
      errors: [
        "EXECUTION_FAILURE: worker crashed",
        "EXECUTION_FAILURE: worker crashed",
        "EXECUTION_FAILURE: disk full",
      ],
    });

    expect(summary.state).toBe(WorkflowExecutionState.FAILED);
    expect(summary.errors.map(error => [error.type.name, error.message, error.operatorId])).toEqual([
      [WorkflowFatalErrorType.EXECUTION_FAILURE, "EXECUTION_FAILURE: worker crashed", ""],
      [WorkflowFatalErrorType.EXECUTION_FAILURE, "EXECUTION_FAILURE: disk full", ""],
    ]);
  });

  test("keeps an absent materialized result absent and defaults optional errors to empty", () => {
    const summary = adaptLegacySyncExecutionResult({
      success: true,
      state: "Completed",
      operators: {
        sink: {
          state: "Completed",
          inputTuples: 0,
          outputTuples: 0,
          resultMode: "table",
        },
      },
    });

    expect(summary.errors).toEqual([]);
    expect(summary.operators.sink.resultSummary).toBeUndefined();
    expect(summary.operators.sink.consoleMessages).toBeUndefined();
  });

  test("keeps the rows the unit counted of an operation whose result it did not store, and sends no rows of", () => {
    const summary = adaptLegacySyncExecutionResult({
      success: true,
      state: "Completed",
      operators: {
        // Its result is not kept: the unit counted its rows.
        scan: { state: "Completed", inputTuples: 0, outputTuples: 1200, resultMode: "table" },
        // The result an execution is for is stored, and sampled.
        keep: {
          state: "Completed",
          inputTuples: 1200,
          outputTuples: 900,
          resultMode: "table",
          result: [{ __row_index__: 0, region: "N" }],
          totalRowCount: 900,
        },
      },
    });

    expect(summary.operators.scan.resultSummary).toBeUndefined();
    expect(summary.operators.scan.outputTuples).toBe(1200);
    expect(summary.operators.keep.outputTuples).toBe(900);
    expect(summary.operators.keep.resultSummary?.totalTuplesCount).toBe(900);
  });

  test("drops console messages of an unrecognized type instead of rejecting the run", () => {
    const summary = adaptLegacySyncExecutionResult({
      success: true,
      state: "Completed",
      operators: {
        target: {
          state: "Completed",
          outputTuples: 1,
          resultMode: "table",
          result: [{ value: "x" }],
          consoleLogs: [
            { msgType: "UNRECOGNIZED", title: "from a newer engine", message: "" },
            { msgType: "PRINT", title: "WARNING: kept", message: "" },
          ],
        },
      },
    });

    expect(summary.state).toBe(WorkflowExecutionState.COMPLETED);
    expect(summary.operators.target.consoleMessages).toEqual([
      { msgType: ConsoleMessageType.PRINT, title: "WARNING: kept", message: "" },
    ]);
  });

  test("leaves console messages absent when none has a recognized type", () => {
    const summary = adaptLegacySyncExecutionResult({
      success: true,
      state: "Completed",
      operators: {
        target: {
          state: "Completed",
          outputTuples: 0,
          resultMode: "table",
          consoleLogs: [{ msgType: "UNRECOGNIZED", title: "", message: "" }],
        },
      },
    });

    expect(summary.operators.target.consoleMessages).toBeUndefined();
  });

  test("does not require legacy fields the adapter never reads", () => {
    // inputTuples, inputPortShapes, displayedRows, truncated and warnings are not
    // part of the canonical model, so their absence must not fail the run.
    const summary = adaptLegacySyncExecutionResult({
      success: true,
      state: "Completed",
      operators: { target: { state: "Completed", outputTuples: 3, resultMode: "table", result: [] } },
    });

    expect(summary.operators.target.resultSummary?.totalTuplesCount).toBe(3);
  });

  test("rejects a malformed response instead of trusting an unchecked cast", () => {
    expect(() => adaptLegacySyncExecutionResult({ success: "yes", state: "Completed", operators: {} })).toThrow(
      "Invalid legacy sync-execution response"
    );
  });

  test("rejects an unsupported legacy result mode", () => {
    expect(() =>
      adaptLegacySyncExecutionResult({
        success: true,
        state: "Completed",
        operators: {
          target: {
            state: "Completed",
            inputTuples: 1,
            outputTuples: 1,
            resultMode: "delta",
          },
        },
      })
    ).toThrow("Invalid legacy sync-execution response");
  });

  test("rejects malformed row-index metadata", () => {
    expect(() =>
      adaptLegacySyncExecutionResult({
        success: true,
        state: "Completed",
        operators: {
          target: {
            state: "Completed",
            inputTuples: 1,
            outputTuples: 1,
            resultMode: "table",
            result: [{ __row_index__: "first", value: "x" }],
          },
        },
      })
    ).toThrow("Invalid __row_index__ for sampled row 0");
  });
});
