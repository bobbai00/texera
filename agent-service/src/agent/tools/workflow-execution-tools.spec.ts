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

import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import {
  createExecuteWorkflowTool,
  executeAndFormat,
  requestAfterEdit,
  TOOL_NAME_EXECUTE_WORKFLOW,
  type ExecutionConfig,
} from "./workflow-execution-tools";
import { WorkflowState } from "../workflow-state";
import { WorkflowSystemMetadata } from "../util/workflow-system-metadata";
import { getBackendConfig } from "../../api/backend-api";
import type { CreateExecutionRequest, SyncWaitRequest } from "../../api/execution-api";
import { env } from "../../config/env";
import {
  ConsoleMessageType,
  OperatorState,
  WorkflowExecutionState,
  WorkflowFatalErrorType,
  type OperatorExecutionSummary,
  type Tuple,
  type WorkflowExecutionSummary,
  type WorkflowFatalError,
} from "../../types/execution";
import type { OperatorLink, OperatorPredicate } from "../../types/workflow";

// --- fixtures -------------------------------------------------------------

// Build an engine-style Tuple (all-STRING schema) from a column->value record.
function recordToTuple(row: Record<string, unknown>): Tuple {
  return {
    schema: { attributes: Object.keys(row).map(name => ({ attributeName: name, attributeType: "string" })) },
    fields: Object.values(row),
  };
}

function makeOperator(id: string, overrides: Partial<OperatorPredicate> = {}): OperatorPredicate {
  return {
    operatorID: id,
    operatorType: "TestOp",
    operatorVersion: "1",
    operatorProperties: {},
    inputPorts: [],
    outputPorts: [{ portID: "out-0" }],
    showAdvanced: false,
    ...overrides,
  };
}

function makeLink(source: string, sourcePort: string, target: string, targetPort: string): OperatorLink {
  return {
    linkID: `${source}.${sourcePort}->${target}.${targetPort}`,
    source: { operatorID: source, portID: sourcePort },
    target: { operatorID: target, portID: targetPort },
  };
}

function makeState(...operators: OperatorPredicate[]): WorkflowState {
  const state = new WorkflowState();
  for (const op of operators) state.addOperator(op);
  return state;
}

// A valid two-operator DAG: src (no inputs) --> tgt (one required input).
function makeLinearState(): { state: WorkflowState; source: string; target: string } {
  const source = "src";
  const target = "tgt";
  const state = makeState(
    makeOperator(source),
    makeOperator(target, { inputPorts: [{ portID: "in-0", disallowMultiInputs: true }] })
  );
  state.addLink(makeLink(source, "out-0", target, "in-0"));
  return { state, source, target };
}

// The user every run below is for, and a token that names them: only its payload is read here.
const USER_ID = 9;
const USER_TOKEN = `header.${Buffer.from(JSON.stringify({ userId: USER_ID, sub: "ada" })).toString("base64")}.signature`;

function makeConfig(overrides: Partial<ExecutionConfig> = {}): ExecutionConfig {
  return { userToken: USER_TOKEN, workflowId: 1, ...overrides };
}

function makeFatal(message: string): WorkflowFatalError {
  return {
    type: { name: WorkflowFatalErrorType.EXECUTION_FAILURE },
    timestamp: { seconds: 0, nanos: 0 },
    message,
    details: "",
    operatorId: "",
    workerId: "",
  };
}

// --- fetch / metadata stubbing -------------------------------------------

let fetchSpy: ReturnType<typeof spyOn>;
let validateSpy: ReturnType<typeof spyOn>;

// An execution is created at the Dashboard service, which has its computing unit start it; the
// unit is then asked to wait for it.
const { apiEndpoint: DASHBOARD, executionEndpoint: UNIT } = getBackendConfig();
const CREATE_URL = `${DASHBOARD}/api/executions`;

// What the Dashboard answers a create with, unless a test says otherwise, and the wait for it.
const CREATED = { eid: 345 };
const WAIT_URL = `${UNIT}/api/execution/345/wait`;

function createdResponse(body: unknown = CREATED): Response {
  return new Response(JSON.stringify(body), { status: 201, headers: { "Content-Type": "application/json" } });
}

// A create the Dashboard refuses: `{code, message}`.
function refusedResponse(status: number, statusText: string, message: string): Response {
  return new Response(JSON.stringify({ code: status, message }), {
    status,
    statusText,
    headers: { "Content-Type": "application/json" },
  });
}

// A create of a workflow that does not compile: the execution the Dashboard recorded as failed,
// each operator's error, a WorkflowFatalError, under the operator's id, and the errors of no
// operator after them.
function compileFailureResponse(messageByOperator: Record<string, string>): Response {
  const compileError = (message: string, operatorId: string) => ({
    type: { name: "COMPILATION_ERROR" },
    timestamp: { seconds: 1794873600, nanos: 0 },
    message,
    details: `${message}\n\tat org.apache.texera.common.compiler.WorkflowCompiler.compile`,
    operatorId,
    workerId: "",
  });
  const operatorErrors = Object.fromEntries(
    Object.entries(messageByOperator).map(([operatorId, message]) => [operatorId, compileError(message, operatorId)])
  );
  const count = Object.keys(operatorErrors).length;
  return new Response(
    JSON.stringify({
      code: 400,
      message: `The workflow does not compile: ${count} operators have errors.`,
      eid: 345,
      operatorErrors,
    }),
    { status: 400, statusText: "Bad Request", headers: { "Content-Type": "application/json" } }
  );
}

// Answers the create with `create`, and a wait for an execution with `wait`. Any other request
// fails loudly: a wait when `wait` is absent, and every other route of a unit, none of which
// starts an execution for a client.
function routeFetch(create: Response, wait?: Response | Error): void {
  fetchSpy.mockImplementation(async (input: unknown) => {
    const url = String(input);
    if (url === CREATE_URL) return create;
    if (wait !== undefined && /\/api\/execution\/\d+\/wait$/.test(url)) {
      if (wait instanceof Error) throw wait;
      return wait;
    }
    throw new Error(`unexpected fetch: ${url}`);
  });
}

// The Dashboard creates and starts the execution, and the unit's wait for it answers `value`.
function setFetchResolving(value: Response): void {
  routeFetch(createdResponse(), value);
}

// Every request fails, so the create does.
function setFetchRejecting(error: Error): void {
  fetchSpy.mockRejectedValue(error);
}

// The URLs requested so far, in order.
function requestUrls(): string[] {
  return fetchSpy.mock.calls.map((call: unknown[]) => String(call[0]));
}

// The JSON body of the nth request: an execution's create comes first (0), then the wait for it (1).
function requestBody(callIndex = 0): unknown {
  return JSON.parse((fetchSpy.mock.calls[callIndex][1] as RequestInit).body as string);
}

// The body of the nth request, which creates an execution.
const createBody = (callIndex = 0) => requestBody(callIndex) as CreateExecutionRequest;

// The body of the nth request, which waits for an execution.
const waitBody = (callIndex = 1) => requestBody(callIndex) as SyncWaitRequest;

// The headers of the nth request.
function requestHeaders(callIndex = 0): Record<string, string> {
  return (fetchSpy.mock.calls[callIndex][1] as RequestInit).headers as Record<string, string>;
}

// Project a canonical summary onto the backend's legacy wire JSON, which is what
// fetch still returns and what `adaptLegacySyncExecutionResult` converts back.
function toLegacyResponse(summary: WorkflowExecutionSummary) {
  return {
    success: summary.state === WorkflowExecutionState.COMPLETED,
    state: summary.state,
    operators: Object.fromEntries(
      Object.entries(summary.operators).map(([operatorId, operator]) => {
        const resultSummary = operator.resultSummary;
        const error =
          operator.errorMessages
            .map(item => item.message)
            .filter(Boolean)
            .join("; ") || undefined;
        const result = resultSummary?.sampleTuples.map(([rowIndex, tuple]) => ({
          __row_index__: rowIndex,
          ...Object.fromEntries(
            tuple.schema.attributes.map((attribute, index) => [attribute.attributeName, tuple.fields[index]])
          ),
        }));

        return [
          operatorId,
          {
            state: operator.state,
            inputTuples: 0,
            outputTuples: resultSummary?.totalTuplesCount ?? 0,
            resultMode: resultSummary?.resultMode.type === "SetSnapshotMode" ? "visualization" : "table",
            result,
            totalRowCount: resultSummary?.totalTuplesCount,
            consoleLogs: operator.consoleMessages ? [...operator.consoleMessages] : undefined,
            error,
          },
        ];
      })
    ),
    errors: summary.errors.map(error => error.message),
  };
}

// An ok Response carrying raw legacy wire JSON (for legacy-only fields the canonical model lacks).
function legacyJsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

function jsonResponse(summary: WorkflowExecutionSummary): Response {
  return legacyJsonResponse(toLegacyResponse(summary));
}

// Invoke the AI-SDK tool's execute without constructing full ToolCallOptions.
function runTool(executeTool: ReturnType<typeof createExecuteWorkflowTool>, operatorIds?: string[]): Promise<any> {
  return (executeTool.execute as (a: { operatorIds?: string[] }, o: object) => Promise<any>)({ operatorIds }, {});
}

/** Executes the workflow up to one operator, and gives the words of what the execution gave. */
async function executeUpTo(
  state: WorkflowState,
  config: ExecutionConfig,
  operatorId: string,
  options?: Parameters<typeof executeAndFormat>[3]
): Promise<string> {
  return (await executeAndFormat(state, config, { operatorIds: [operatorId] }, options)).text;
}

/** A completed operator that gave `rows` rows with the columns of `row`. */
function gave(rows: number, row: Record<string, unknown>): OperatorExecutionSummary {
  return {
    state: OperatorState.COMPLETED,
    errorMessages: [],
    resultSummary: {
      resultMode: { type: "PaginationMode" },
      sampleTuples: [[0, recordToTuple(row)]],
      totalTuplesCount: rows,
    },
  };
}

beforeEach(() => {
  // Default: any unexpected network call fails loudly instead of hitting localhost.
  fetchSpy = spyOn(globalThis, "fetch").mockRejectedValue(new Error("unexpected fetch"));
  // Default: every operator's schema validates, so validation never short-circuits.
  validateSpy = spyOn(WorkflowSystemMetadata.getInstance(), "validateOperatorProperties").mockReturnValue({
    isValid: true,
  });
});

afterEach(() => {
  fetchSpy.mockRestore();
  validateSpy.mockRestore();
});

// --- tests ----------------------------------------------------------------

describe("executeAndFormat - pre-flight guards", () => {
  test("returns an error when the workflow is empty", async () => {
    const out = await executeAndFormat(new WorkflowState(), makeConfig());
    expect(out).toEqual({ text: "[ERROR] Cannot execute: workflow has no operators." });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  test("returns an error that names the operators asked for that the workflow does not have", async () => {
    const state = makeState(makeOperator("other"));
    const out = await executeAndFormat(state, makeConfig(), { operatorIds: ["missing", "other", "ghost"] });
    expect(out).toEqual({ text: "[ERROR] Not executed: there is no operator missing, ghost." });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  test("blocks on the target operator's schema validation errors", async () => {
    const { state, target } = makeLinearState();
    validateSpy.mockReturnValue({ isValid: false, messages: { attributeName: "must not be empty" } });

    const out = await executeUpTo(state, makeConfig(), target);
    expect(out).toBe(`[ERROR] Operator ${target}:\n  - attributeName: must not be empty`);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  test("merges schema and connection violations into one blocking message", async () => {
    validateSpy.mockReturnValue({ isValid: false, messages: { limit: "must be a number" } });
    const state = makeState(makeOperator("solo", { inputPorts: [{ portID: "in-0" }] }));

    const out = await executeUpTo(state, makeConfig(), "solo");
    expect(out).toBe(
      "[ERROR] Operator solo:\n  - limit: must be a number\n  - inputs: in-0 requires at least 1 input, has 0."
    );
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  test("blocks when a disallow-multi-input port has no incoming link", async () => {
    const state = makeState(makeOperator("solo", { inputPorts: [{ portID: "in-0", disallowMultiInputs: true }] }));

    const out = await executeUpTo(state, makeConfig(), "solo");
    expect(out).toBe("[ERROR] Operator solo:\n  - inputs: in-0 requires 1 input, has 0.");
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  test("blocks when a regular input port has no incoming link", async () => {
    const state = makeState(makeOperator("solo", { inputPorts: [{ portID: "in-0" }] }));

    const out = await executeUpTo(state, makeConfig(), "solo");
    expect(out).toBe("[ERROR] Operator solo:\n  - inputs: in-0 requires at least 1 input, has 0.");
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  test("rejects a single-input port that has more than one incoming link, naming it by display name", async () => {
    const dst = makeOperator("dst", {
      inputPorts: [{ portID: "in-0", displayName: "Left", disallowMultiInputs: true }],
    });
    const state = makeState(makeOperator("a"), makeOperator("b"), dst);
    state.addLink(makeLink("a", "out-0", "dst", "in-0"));
    state.addLink(makeLink("b", "out-0", "dst", "in-0"));

    const out = await executeUpTo(state, makeConfig(), "dst");
    expect(out).toBe("[ERROR] Operator dst:\n  - inputs: Left requires 1 input, has 2.");
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe("executeAndFormat - successful runs", () => {
  test("renders the shape, warnings, gaps, and every cell type", async () => {
    const { state, source, target } = makeLinearState();

    const sampleTuples: [number, Tuple][] = [
      [
        0,
        recordToTuple({
          num: 1,
          bool: true,
          str: "hello",
          nil: null,
          nullstr: "NULL",
          escaped: "a\tb\nc",
          obj: { k: 1 },
        }),
      ],
      [
        3, // gap after 0 -> a "..." separator row is inserted
        recordToTuple({
          num: 2,
          bool: false,
          str: "world",
          nil: null,
          nullstr: "kept",
          escaped: "plain",
          obj: [1, 2],
        }),
      ],
    ];

    const summary: WorkflowExecutionSummary = {
      state: WorkflowExecutionState.COMPLETED,
      operators: {
        [target]: {
          state: OperatorState.COMPLETED,
          errorMessages: [],
          resultSummary: { resultMode: { type: "PaginationMode" }, sampleTuples, totalTuplesCount: 10 },
          consoleMessages: [
            { msgType: ConsoleMessageType.PRINT, title: "WARNING: truncated output", message: "" },
            { msgType: ConsoleMessageType.PRINT, title: "just info, not a warning", message: "" },
          ],
        },
        [source]: { state: OperatorState.COMPLETED, errorMessages: [] },
        // An operator the execution was not for, which failed: its failure is kept as the unit answered it.
        ghost: { state: OperatorState.FAILED, errorMessages: [makeFatal("ignored")] },
      },
      errors: [],
    };
    setFetchResolving(jsonResponse(summary));

    const onResult = mock(() => {});
    const out = await executeUpTo(state, makeConfig(), target, { onResult });

    expect(out).toStartWith(
      `Executed operator ${target}:\n- ${target}: 10 rows, 7 columns (num, bool, str, nil, nullstr, escaped, obj)\n` +
        `  WARNING: truncated output\n\nRecords of ${target}:\n\tnum\tbool`
    );
    // What the line of an operator says, its shape and its warnings, is not said again above its records.
    expect(out.match(/WARNING: truncated output/g)).toHaveLength(1);
    expect(out).not.toContain("Output table shape");
    expect(out).not.toContain("just info");
    expect(out).toContain("NaN"); // null cell
    expect(out).toContain("a\\tb\\nc"); // tab/newline escaped
    expect(out).toContain('{"k":1}'); // object serialized
    expect(out).toContain("...\t"); // gap separator

    // Told of every operator the unit answered for: what each gave, or its error.
    const notified = onResult.mock.calls.map(c => (c as unknown as [string])[0]);
    expect(notified.sort()).toEqual(["ghost", source, target]);
  });

  test("renders backend row indices, inserting an ellipsis row where they skip", async () => {
    const state = makeState(makeOperator("op1"));
    setFetchResolving(
      legacyJsonResponse({
        success: true,
        state: "Completed",
        operators: {
          op1: {
            state: "Completed",
            inputTuples: 0,
            outputTuples: 4,
            resultMode: "table",
            totalRowCount: 4,
            result: [
              { __row_index__: 0, a: 1, b: "x" },
              { __row_index__: 1, a: null, b: "NULL" },
              { __row_index__: 10, a: true, b: "has\ttab\nand newline" },
              { __row_index__: 11, a: { k: 1 } }, // a column missing from the row renders as an empty cell
            ],
          },
        },
      })
    );

    const out = await executeUpTo(state, makeConfig(), "op1");

    expect(out.split("\n")).toEqual([
      "Executed operator op1:",
      "- op1: 4 rows, 2 columns (a, b)", // __row_index__ is internal and not counted as a column
      "",
      "Records of op1:",
      "\ta\tb",
      "0\t1\tx",
      "1\tNaN\tNaN",
      "...\t...\t...",
      "10\ttrue\thas\\ttab\\nand newline",
      '11\t{"k":1}\t',
    ]);
  });

  test("renders only the output shape, taking totalRowCount over outputTuples; input-port shapes are not rendered", async () => {
    const dst = makeOperator("dst", { inputPorts: [{ portID: "in-0" }, { portID: "in-1" }] });
    const state = makeState(makeOperator("a"), makeOperator("b"), dst);
    state.addLink(makeLink("a", "out-0", "dst", "in-0"));
    state.addLink(makeLink("b", "out-0", "dst", "in-1"));
    setFetchResolving(
      legacyJsonResponse({
        success: true,
        state: "Completed",
        operators: {
          dst: {
            state: "Completed",
            inputTuples: 0,
            outputTuples: 99,
            resultMode: "table",
            totalRowCount: 4,
            // Legacy-only field: the adapter drops it, so it must not leak into the tool text.
            inputPortShapes: [
              { portIndex: 1, rows: 20, columns: 2 },
              { portIndex: 0, rows: 5, columns: 3 },
            ],
            result: [{ x: 1 }],
          },
        },
      })
    );

    const out = await executeUpTo(state, makeConfig(), "dst");

    expect(out).toBe("Executed operator dst:\n- dst: 4 rows, 1 column (x)\n\nRecords of dst:\n\tx\n0\t1");
    expect(out).not.toContain("Input operator");
  });

  test("falls back to outputTuples for the row count and derives warnings from WARNING-titled console messages", async () => {
    const state = makeState(makeOperator("op1"));
    setFetchResolving(
      legacyJsonResponse({
        success: true,
        state: "Completed",
        operators: {
          op1: {
            state: "Completed",
            inputTuples: 0,
            outputTuples: 3,
            resultMode: "table",
            // The legacy `warnings` field is no longer a source of warnings.
            warnings: ["legacy warning"],
            consoleLogs: [
              { msgType: "PRINT", title: "WARNING: result truncated", message: "" },
              { msgType: "PRINT", title: "just info", message: "" },
            ],
            result: [{ x: 1 }],
          },
        },
      })
    );

    const out = await executeUpTo(state, makeConfig(), "op1");

    expect(out.split("\n").slice(0, 3)).toEqual([
      "Executed operator op1:",
      "- op1: 3 rows, 1 column (x)",
      "  WARNING: result truncated",
    ]);
    expect(out).not.toContain("legacy warning");
    expect(out).not.toContain("just info");
  });

  test("returns a placeholder when the operator produced no result summary", async () => {
    const { state, target } = makeLinearState();
    const summary: WorkflowExecutionSummary = {
      state: WorkflowExecutionState.COMPLETED,
      operators: { [target]: { state: OperatorState.COMPLETED, errorMessages: [] } },
      errors: [],
    };
    setFetchResolving(jsonResponse(summary));

    const out = await executeUpTo(state, makeConfig(), target);
    expect(out).toBe(`Executed operator ${target}:\n- ${target}: no output table`);
  });

  test("gives the line alone, and no records, when the result has zero sample tuples", async () => {
    const { state, target } = makeLinearState();
    const summary: WorkflowExecutionSummary = {
      state: WorkflowExecutionState.COMPLETED,
      operators: {
        [target]: {
          state: OperatorState.COMPLETED,
          errorMessages: [],
          resultSummary: { resultMode: { type: "PaginationMode" }, sampleTuples: [], totalTuplesCount: 0 },
        },
      },
      errors: [],
    };
    setFetchResolving(jsonResponse(summary));

    const out = await executeUpTo(state, makeConfig(), target);
    expect(out).toBe(`Executed operator ${target}:\n- ${target}: 0 rows`);
  });

  test("truncates output that exceeds the character budget, keeping the header plus head and tail rows", async () => {
    const { state, target } = makeLinearState();
    const sampleTuples: [number, Tuple][] = Array.from({ length: 12 }, (_, i) => [
      i,
      recordToTuple({ col: `value-${i}` }),
    ]);
    const summary: WorkflowExecutionSummary = {
      state: WorkflowExecutionState.COMPLETED,
      operators: {
        [target]: {
          state: OperatorState.COMPLETED,
          errorMessages: [],
          resultSummary: { resultMode: { type: "PaginationMode" }, sampleTuples, totalTuplesCount: 12 },
        },
      },
      errors: [],
    };
    setFetchResolving(jsonResponse(summary));

    const out = await executeUpTo(state, makeConfig({ maxOperatorResultCharLimit: 40 }), target);

    // A 40-char budget minus the header leaves room for one head row and one tail row.
    expect(out.split("\n")).toEqual([
      `Executed operator ${target}:`,
      `- ${target}: 12 rows, 1 column (col)`,
      "",
      `Records of ${target}:`,
      "\tcol",
      "0\tvalue-0",
      "11\tvalue-11",
    ]);
  });

  test("redacts visualization payloads from tool text without mutating the stored result", async () => {
    const { state, target } = makeLinearState();
    const html = `<div>${"x".repeat(200)}</div>`;
    const json = JSON.stringify({ points: "y".repeat(200) });
    const summary: WorkflowExecutionSummary = {
      state: WorkflowExecutionState.COMPLETED,
      operators: {
        [target]: {
          state: OperatorState.COMPLETED,
          errorMessages: [],
          resultSummary: {
            resultMode: { type: "SetSnapshotMode" },
            sampleTuples: [[0, recordToTuple({ "html-content": html, "json-content": json, label: "chart" })]],
            totalTuplesCount: 1,
          },
        },
      },
      errors: [],
    };
    setFetchResolving(jsonResponse(summary));

    const onResult = mock((_operatorId: string, _info: OperatorExecutionSummary) => {});
    const out = await executeUpTo(state, makeConfig({ maxOperatorResultCharLimit: 80 }), target, {
      onResult,
    });

    expect(out).toContain("<skipped: visualization content>");
    expect(out).not.toContain(html);
    expect(out).not.toContain(json);

    const notified = onResult.mock.calls.find(([operatorId]) => operatorId === target)?.[1];
    expect(notified?.resultSummary?.sampleTuples[0][1].fields).toContain(html);
    expect(notified?.resultSummary?.sampleTuples[0][1].fields).toContain(json);
  });
});

describe("executeAndFormat - execution failures", () => {
  test("formats per-operator errors and notifies with a synthetic failure summary (FAILED)", async () => {
    const { state, target } = makeLinearState();
    const summary: WorkflowExecutionSummary = {
      state: WorkflowExecutionState.FAILED,
      operators: {
        [target]: { state: OperatorState.FAILED, errorMessages: [makeFatal("kaboom")] },
      },
      errors: [],
    };
    setFetchResolving(jsonResponse(summary));

    const onResult = mock(() => {});
    const out = await executeUpTo(state, makeConfig(), target, { onResult });

    expect(out).toContain("[ERROR]");
    expect(out).toContain("Execution error:");
    expect(out).toContain(`${target}: kaboom`);

    expect(onResult).toHaveBeenCalledTimes(1);
    const [, info] = onResult.mock.calls[0] as unknown as [string, OperatorExecutionSummary];
    expect(info.state).toBe(OperatorState.FAILED);
    expect(info.errorMessages[0].type.name).toBe(WorkflowFatalErrorType.EXECUTION_FAILURE);
    expect(info.errorMessages[0].message).toContain("kaboom");
  });

  test("reports why the unit killed the execution, when it says", async () => {
    const { state, target } = makeLinearState();
    const summary: WorkflowExecutionSummary = {
      state: WorkflowExecutionState.KILLED,
      operators: {},
      errors: [makeFatal("Timeout after 5 seconds")],
    };
    setFetchResolving(jsonResponse(summary));

    const out = await executeUpTo(state, makeConfig(), target);

    expect(out).toBe("[ERROR] Execution failed due to the following error:\nError:\n  Timeout after 5 seconds");
  });

  test("says that an execution killed for no stated reason was stopped or replaced, not that it timed out", async () => {
    const { state, target } = makeLinearState();
    // What a unit answers for an execution that another execution of the workflow took the place of.
    const summary: WorkflowExecutionSummary = { state: WorkflowExecutionState.KILLED, operators: {}, errors: [] };
    setFetchResolving(jsonResponse(summary));

    const out = await executeUpTo(state, makeConfig(), target);

    expect(out).toBe(
      "[ERROR] Execution failed due to the following error:\nError:\n" +
        "  The execution was stopped, or replaced by another execution of the workflow."
    );
  });

  test("surfaces general errors when the HTTP request itself fails (ERROR state)", async () => {
    const { state, target } = makeLinearState();
    setFetchResolving(new Response("backend detail", { status: 500, statusText: "Server Error" }));

    const out = await executeUpTo(state, makeConfig(), target);
    expect(out).toContain("[ERROR]");
    expect(out).toContain("Waiting for execution 345 failed: 500 Server Error - backend detail");
  });

  test("surfaces a malformed legacy response (non-array result) as a general error", async () => {
    const state = makeState(makeOperator("op1"));
    setFetchResolving(
      legacyJsonResponse({
        success: true,
        state: "Completed",
        operators: {
          op1: { state: "Completed", inputTuples: 0, outputTuples: 0, resultMode: "table", result: { rows: [] } },
        },
      })
    );

    const out = await executeUpTo(state, makeConfig(), "op1");
    expect(out).toContain("[ERROR]");
    expect(out).toContain("Invalid legacy sync-execution response");
  });

  test("surfaces the message when fetch rejects with a non-abort error", async () => {
    const { state, target } = makeLinearState();
    setFetchRejecting(new Error("network down"));

    const out = await executeUpTo(state, makeConfig(), target);
    expect(out).toContain("[ERROR]");
    expect(out).toContain("network down");
  });

  test("returns a 'no result' error when the operator is missing from a completed execution", async () => {
    const { state, target } = makeLinearState();
    const summary: WorkflowExecutionSummary = {
      state: WorkflowExecutionState.COMPLETED,
      operators: {},
      errors: [],
    };
    setFetchResolving(jsonResponse(summary));

    const out = await executeUpTo(state, makeConfig(), target);
    expect(out).toContain("[ERROR]");
    expect(out).toContain(`No result found for operator: ${target}`);
  });

  test("joins operator error messages when a completed execution still reports operator errors", async () => {
    const { state, target } = makeLinearState();
    const summary: WorkflowExecutionSummary = {
      state: WorkflowExecutionState.COMPLETED,
      operators: {
        [target]: { state: OperatorState.FAILED, errorMessages: [makeFatal("e1"), makeFatal("e2")] },
      },
      errors: [],
    };
    setFetchResolving(jsonResponse(summary));

    const onResult = mock(() => {});
    const out = await executeUpTo(state, makeConfig(), target, { onResult });
    expect(out).toContain("[ERROR]");
    expect(out).toContain("Execution error:");
    expect(out).toContain(`${target}: e1; e2`);

    // The operator's own summary (not a synthetic one) is what gets notified.
    expect(onResult).toHaveBeenCalledTimes(1);
    const [notifiedId, info] = onResult.mock.calls[0] as unknown as [string, OperatorExecutionSummary];
    expect(notifiedId).toBe(target);
    expect(info.errorMessages.map(e => e.message)).toEqual(["e1; e2"]);
  });
});

/** The ids of the operations a create's workflow executes, and of the results it keeps. */
function executedOf({ workflow }: CreateExecutionRequest): { executed: string[]; kept: string[] } {
  return {
    executed: workflow.operations.filter(operation => operation.disabled !== true).map(operation => operation.id),
    kept: workflow.results.filter(result => result.kept).map(result => result.id),
  };
}

describe("executeAndFormat - request construction", () => {
  test("sends the workflow, executing the operator named and what it reads from, and keeping each of their results", async () => {
    const src = makeOperator("src", {
      operatorProperties: { limit: 3 },
      outputPorts: [{ portID: "output-0" }, { portID: "output-1" }],
    });
    const dst = makeOperator("dst", { inputPorts: [{ portID: "input-0" }, { portID: "input-1" }] });
    const other = makeOperator("other");
    const state = makeState(src, dst, other);
    state.addLink(makeLink("src", "output-1", "dst", "input-0"));
    // A link from a port the operator does not have reads nothing.
    state.addLink(makeLink("src", "output-9", "dst", "input-1"));
    setFetchResolving(legacyJsonResponse({ success: true, state: "Completed", operators: {} }));

    await executeUpTo(state, makeConfig({ workflowId: 7, computingUnitId: 3 }), "dst");

    // The workflow goes to the Dashboard, which has it compiled: the create's body carries it.
    const body = createBody();
    // What is not executed is disabled: the request names no target for the services to cut at.
    expect(body).not.toHaveProperty("target");
    expect(executedOf(body)).toEqual({
      executed: ["src", "dst"],
      // The result of every operation executed is kept, so that each can be looked at and reused afterwards.
      kept: ["src:output-0", "src:output-1", "dst:out-0"],
    });
    // The unit answers for each of them.
    expect(waitBody(1).targetOperatorIds).toEqual(["src", "dst"]);
    expect(body.workflow.reads).toEqual([
      { id: "src.output-1->dst.input-0", resource: "src:output-1", operation: "dst", port: "input-0" },
    ]);
    // Operator properties are the operation's settings.
    expect(body.workflow.operations).toContainEqual(
      expect.objectContaining({ id: "src", operatorType: "TestOp", settings: { limit: 3 } })
    );
  });

  test("the create carries the picked warehouse, and omits it when none is picked; the wait never names one", async () => {
    // The last hop of the chain: the id has travelled request -> agent ->
    // delegate config -> here, and the Dashboard refuses a create without it while
    // the feature is enabled (#7751).
    const state = makeState(makeOperator("dst"));
    setFetchResolving(legacyJsonResponse({ success: true, state: "Completed", operators: {} }));

    await executeUpTo(state, makeConfig({ workflowId: 7, computingUnitId: 3, warehouseId: 42 }), "dst");
    expect(createBody(0).warehouseId).toBe(42);
    // The unit has the warehouse from the plan the Dashboard handed it.
    expect("warehouseId" in waitBody(1)).toBe(false);

    fetchSpy.mockClear();
    setFetchResolving(legacyJsonResponse({ success: true, state: "Completed", operators: {} }));

    await executeUpTo(state, makeConfig({ workflowId: 7, computingUnitId: 3 }), "dst");
    expect("warehouseId" in createBody(0)).toBe(false);
  });

  test("executes the whole workflow, not an upstream slice, when no operator is named", async () => {
    // `sink` and `orphan` are the tell: neither is upstream of `mid`, so a sub-DAG walk would have dropped them.
    const src = makeOperator("src", {
      operatorProperties: { limit: 3 },
      outputPorts: [{ portID: "output-0" }, { portID: "output-1" }],
    });
    const mid = makeOperator("mid", { inputPorts: [{ portID: "input-0" }], outputPorts: [{ portID: "output-0" }] });
    const sink = makeOperator("sink", { inputPorts: [{ portID: "input-0" }, { portID: "input-1" }] });
    const orphan = makeOperator("orphan");
    const off = makeOperator("off", { isDisabled: true });
    const state = makeState(src, mid, sink, orphan, off);
    state.addLink(makeLink("src", "output-1", "mid", "input-0"));
    state.addLink(makeLink("src", "output-0", "sink", "input-0"));
    state.addLink(makeLink("mid", "output-0", "sink", "input-1"));
    setFetchResolving(legacyJsonResponse({ success: true, state: "Completed", operators: {} }));

    await executeAndFormat(state, makeConfig());

    const body = createBody();
    const everyOperator = ["src", "mid", "sink", "orphan"];
    // An operator left out of executions is sent disabled, and is not executed.
    expect(body.workflow.operations.map(operation => operation.id)).toEqual([...everyOperator, "off"]);
    expect(executedOf(body).executed).toEqual(everyOperator);
    expect(
      body.workflow.reads.map((read: { resource: string; operation: string }) => `${read.resource}>${read.operation}`)
    ).toEqual(["src:output-1>mid", "src:output-0>sink", "mid:output-0>sink"]);
    // Every operator's result is kept and answered for.
    expect(executedOf(body).kept).toEqual([
      "src:output-0",
      "src:output-1",
      "mid:output-0",
      "sink:out-0",
      "orphan:out-0",
    ]);
    expect(waitBody(1).targetOperatorIds).toEqual(everyOperator);

    // Contrast: a named operator executes only what feeds it.
    fetchSpy.mockClear();
    setFetchResolving(legacyJsonResponse({ success: true, state: "Completed", operators: {} }));
    await executeUpTo(state, makeConfig(), "mid");
    expect(executedOf(createBody()).executed).toEqual(["src", "mid"]);
  });

  test("executes the operators named and everything they read from, each once, for several operators", async () => {
    // src feeds left and right, which join feeds from; alone is not read by any of them.
    const one = { inputPorts: [{ portID: "in-0" }] };
    const state = makeState(
      makeOperator("src"),
      makeOperator("left", one),
      makeOperator("right", one),
      makeOperator("alone")
    );
    state.addLink(makeLink("src", "out-0", "left", "in-0"));
    state.addLink(makeLink("src", "out-0", "right", "in-0"));
    setFetchResolving(legacyJsonResponse({ success: true, state: "Completed", operators: {} }));

    await executeAndFormat(state, makeConfig(), { operatorIds: ["left", "right"] });

    expect(executedOf(createBody())).toEqual({
      executed: ["src", "left", "right"],
      kept: ["src:out-0", "left:out-0", "right:out-0"],
    });
  });
});

describe("executeAndFormat - create, then wait", () => {
  const completed = () => legacyJsonResponse({ success: true, state: "Completed", operators: {} });

  test("creates the execution at the Dashboard, then waits for it at the unit, by its id", async () => {
    const state = makeState(makeOperator("dst"));
    // Not the default answer: the wait has to name the execution this create answered.
    routeFetch(createdResponse({ eid: 12 }), completed());
    const controller = new AbortController();

    await executeUpTo(
      state,
      makeConfig({
        workflowId: 7,
        computingUnitId: 3,
        executionTimeoutMs: 4200,
        maxOperatorResultCharLimit: 111,
        maxOperatorResultCellCharLimit: 22,
      }),
      "dst",
      { abortSignal: controller.signal }
    );

    expect(requestUrls()).toEqual([CREATE_URL, `${UNIT}/api/execution/12/wait`]);
    // Both are ended by the same stop.
    for (const [, init] of fetchSpy.mock.calls) {
      const request = init as RequestInit;
      expect(request.method).toBe("POST");
      expect(request.signal).toBe(controller.signal);
    }
    // The Dashboard is asked with the user's token, which it verifies. A unit verifies no token:
    // it is handed none, and told the id of the user the token names.
    expect(requestHeaders(0)).toEqual({ "Content-Type": "application/json", Authorization: `Bearer ${USER_TOKEN}` });
    expect(requestHeaders(1)).toEqual({ "Content-Type": "application/json", "x-user-id": String(USER_ID) });
    // Exactly these fields: the workflow with its settings, and no warehouse, as none is picked.
    const position = { x: 100, y: 100 };
    expect(requestBody(0)).toEqual({
      wid: 7,
      executionName: "agent-execution",
      workflow: {
        versions: [],
        externalResources: [],
        results: [{ id: "dst:out-0", operation: "dst", port: "out-0", kept: true, position }],
        operations: [
          {
            id: "dst",
            operatorType: "TestOp",
            operatorVersion: "1",
            settings: {},
            inputPorts: [],
            outputPorts: [{ portID: "out-0" }],
            position,
          },
        ],
        reads: [],
        notes: [],
        settings: { dataTransferBatchSize: 400 },
      },
      computingUnitId: 3,
      emailNotificationEnabled: false,
    });
    // The unit is sent no plan and no workflow: the Dashboard handed it the plan as it started the
    // execution. 4200 rather than a round 4500: with 4500 the timeout holds for ceil, round *and*
    // floor-plus-one, so it would not notice the rounding being changed. 4200 separates them.
    expect(requestBody(1)).toEqual({
      targetOperatorIds: ["dst"],
      timeoutSeconds: 5,
      maxOperatorResultCharLimit: 111,
      maxOperatorResultCellCharLimit: 22,
    });
  });

  test("names no computing unit as unit 0, which the Dashboard refuses before any unit is asked", async () => {
    const state = makeState(makeOperator("dst"));
    const message = "The request names no computing unit to run the workflow on.";
    routeFetch(refusedResponse(400, "Bad Request", message));

    const out = await executeUpTo(state, makeConfig(), "dst");

    expect(createBody(0).computingUnitId).toBe(0);
    expect(requestUrls()).toEqual([CREATE_URL]);
    expect(out).toBe(
      "[ERROR] Execution failed due to the following error:\nError:\n" +
        `  Execution request failed: 400 Bad Request - ${message}`
    );
  });

  test("reports each operator's compilation error, naming the operator, and waits for nothing", async () => {
    const { state, source, target } = makeLinearState();
    // The answer keys the errors by operator, here with the target's first: the tool lists the
    // source's, the cause, before it.
    routeFetch(
      compileFailureResponse({
        [target]: "java.lang.RuntimeException: column age does not exist",
        [source]: "java.lang.RuntimeException: No file selected.",
      })
    );
    const onResult = mock((_operatorId: string, _info: OperatorExecutionSummary) => {});

    const out = await executeUpTo(state, makeConfig({ computingUnitId: 3 }), target, { onResult });

    const expected = [
      "Execution failed due to the following error:",
      "Compilation error:",
      `  ${source}: java.lang.RuntimeException: No file selected.`,
      `  ${target}: java.lang.RuntimeException: column age does not exist`,
    ].join("\n");
    expect(out).toBe(`[ERROR] ${expected}`);
    // There is no execution to wait for.
    expect(requestUrls()).toEqual([CREATE_URL]);
    // The target is told of the failure, as it is of any run that does not complete.
    expect(onResult).toHaveBeenCalledTimes(1);
    const [notifiedId, info] = onResult.mock.calls[0];
    expect(notifiedId).toBe(target);
    expect(info.state).toBe(OperatorState.FAILED);
    expect(info.errorMessages.map(error => error.message)).toEqual([expected]);
  });

  test.each([
    [400, "Bad Request", "A warehouse must be selected for this execution."],
    [403, "Forbidden", "You may not run workflows on computing unit 3."],
    [409, "Conflict", "Computing unit 3 is terminated."],
    [500, "Internal Server Error", "Execution 345 could not be created: its plan could not be made."],
    [504, "Gateway Timeout", "Execution 345 could not be created: compiling the workflow took longer than 60 seconds."],
    // The execution is created, and its computing unit does not start it, or does not say.
    [409, "Conflict", "Execution 345 could not be started on computing unit 3. This is computing unit 5, not 3."],
    [503, "Service Unavailable", "Execution 345 could not be started: computing unit 3 could not be reached."],
    [504, "Gateway Timeout", "Computing unit 3 did not answer whether it started execution 345. It may be running."],
  ])("reports a create refused with %d, and waits for nothing", async (status, statusText, message) => {
    const { state, target } = makeLinearState();
    routeFetch(refusedResponse(status, statusText, message));

    const out = await executeUpTo(state, makeConfig({ computingUnitId: 3 }), target);

    expect(out).toBe(
      "[ERROR] Execution failed due to the following error:\nError:\n" +
        `  Execution request failed: ${status} ${statusText} - ${message}`
    );
    expect(requestUrls()).toEqual([CREATE_URL]);
  });

  test("reports a create whose answer names no execution, and waits for nothing", async () => {
    const { state, target } = makeLinearState();
    routeFetch(createdResponse({}), completed());

    const out = await executeUpTo(state, makeConfig({ computingUnitId: 3 }), target);

    expect(out).toStartWith("[ERROR] Execution failed due to the following error:\nError:\n");
    expect(out).toContain("Invalid create-execution response");
    expect(requestUrls()).toEqual([CREATE_URL]);
  });

  test("reports why the unit does not wait for the execution", async () => {
    const { state, target } = makeLinearState();
    routeFetch(
      createdResponse(),
      legacyJsonResponse({
        success: false,
        state: "Error",
        operators: {},
        errors: ["Execution 345 is not running here."],
      })
    );

    const out = await executeUpTo(state, makeConfig({ computingUnitId: 3 }), target);

    expect(out).toBe(
      "[ERROR] Execution failed due to the following error:\nError:\n  Execution 345 is not running here."
    );
    expect(requestUrls()).toEqual([CREATE_URL, WAIT_URL]);
  });

  test("reports a unit that cannot be reached once the execution is started", async () => {
    const { state, target } = makeLinearState();
    routeFetch(createdResponse(), new Error("connection refused"));

    const out = await executeUpTo(state, makeConfig({ computingUnitId: 3 }), target);

    expect(out).toBe("[ERROR] Execution failed due to the following error:\nError:\n  connection refused");
    expect(requestUrls()).toEqual([CREATE_URL, WAIT_URL]);
  });

  test("creates at the Dashboard, and waits at the unit's own endpoint where each unit has one", async () => {
    // In K8s each unit is a pod of its own, reached through EXECUTION_ENDPOINT_TEMPLATE. Only the
    // wait goes there: no unit creates executions.
    const saved = env.EXECUTION_ENDPOINT_TEMPLATE;
    env.EXECUTION_ENDPOINT_TEMPLATE = "http://computing-unit-{cuid}.pool.svc:8085";
    try {
      const state = makeState(makeOperator("dst"));
      routeFetch(createdResponse(), completed());

      await executeUpTo(state, makeConfig({ computingUnitId: 3 }), "dst");

      expect(requestUrls()).toEqual([CREATE_URL, "http://computing-unit-3.pool.svc:8085/api/execution/345/wait"]);
    } finally {
      env.EXECUTION_ENDPOINT_TEMPLATE = saved;
    }
  });
});

describe("executeAndFormat - abort and callback failures", () => {
  test("re-throws AbortError raised by the HTTP layer", async () => {
    const { state, target } = makeLinearState();
    const abortErr = new Error("aborted");
    abortErr.name = "AbortError";
    setFetchRejecting(abortErr);

    await expect(
      executeUpTo(state, makeConfig(), target, { abortSignal: new AbortController().signal })
    ).rejects.toThrow("aborted");
  });

  test("re-throws AbortError raised while the unit is waited for", async () => {
    const { state, target } = makeLinearState();
    const abortErr = new Error("aborted during the wait");
    abortErr.name = "AbortError";
    routeFetch(createdResponse(), abortErr);

    await expect(
      executeUpTo(state, makeConfig(), target, { abortSignal: new AbortController().signal })
    ).rejects.toThrow("aborted during the wait");
    expect(requestUrls()).toEqual([CREATE_URL, WAIT_URL]);
  });

  test("does not wait for an execution once the tool call has been stopped", async () => {
    const { state, target } = makeLinearState();
    const controller = new AbortController();
    fetchSpy.mockImplementation(async () => {
      // The stop arrives as the Dashboard answers the create: too late to end that request, or the
      // start of the execution it made.
      controller.abort();
      return createdResponse();
    });

    await expect(
      executeUpTo(state, makeConfig({ computingUnitId: 3 }), target, { abortSignal: controller.signal })
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(requestUrls()).toEqual([CREATE_URL]);
  });

  test("wraps a throwing onResult callback into an error result", async () => {
    const { state, target } = makeLinearState();
    const summary: WorkflowExecutionSummary = {
      state: WorkflowExecutionState.COMPLETED,
      operators: {
        [target]: {
          state: OperatorState.COMPLETED,
          errorMessages: [],
          resultSummary: {
            resultMode: { type: "PaginationMode" },
            sampleTuples: [[0, recordToTuple({ col: "v" })]],
            totalTuplesCount: 1,
          },
        },
      },
      errors: [],
    };
    setFetchResolving(jsonResponse(summary));

    const onResult = () => {
      throw new Error("cb boom");
    };
    const out = await executeUpTo(state, makeConfig(), target, { onResult });
    expect(out).toContain("[ERROR] Execution failed: cb boom");
  });
});

describe("createExecuteWorkflowTool", () => {
  test("resolves the config per invocation, executes up to the operators named, and answers with the execution", async () => {
    const { state, target } = makeLinearState();
    const summary: WorkflowExecutionSummary = {
      state: WorkflowExecutionState.COMPLETED,
      operators: { [target]: gave(1, { col: "v" }) },
      errors: [],
    };
    setFetchResolving(jsonResponse(summary));

    const onResult = mock(() => {});
    let workflowId = 42;
    const getConfig = mock(() => makeConfig({ workflowId, computingUnitId: 2 }));

    const executeTool = createExecuteWorkflowTool(state, getConfig, onResult);
    expect(typeof executeTool.execute).toBe("function");

    // Named twice, an operator is executed up to once.
    const out = await runTool(executeTool, [target, target]);
    // Invoked twice, with the workflow id changing in between. One invocation cannot tell
    // per-invocation resolution from a config captured once when the tool was built: the call
    // count is 1 either way. The second create is what proves the later config is the one used.
    workflowId = 43;
    setFetchResolving(jsonResponse(summary)); // a Response body is single-use
    await runTool(executeTool, [target]);

    expect(getConfig).toHaveBeenCalledTimes(2);
    // The model reads the words, and the chat is told which execution it was.
    expect(out).toEqual({
      text: `Executed operator ${target}:\n- ${target}: 1 row, 1 column (col)\n\nRecords of ${target}:\n\tcol\n0\tv`,
      execution: { id: 345 },
    });
    expect((executeTool as any).toModelOutput({ output: out })).toEqual({ type: "text", value: out.text });
    // Each invocation creates its own execution, then waits for it.
    expect(requestUrls()).toEqual([CREATE_URL, WAIT_URL, CREATE_URL, WAIT_URL]);
    expect(requestBody(0)).toMatchObject({ wid: 42, computingUnitId: 2 });
    expect(executedOf(createBody(0)).executed).toEqual(["src", target]);
    expect(requestBody(2)).toMatchObject({ wid: 43, computingUnitId: 2 });
    expect(onResult).toHaveBeenCalledTimes(2);
    expect(onResult).toHaveBeenCalledWith(target, expect.anything());
  });

  test("executes the whole workflow when no operator is named, and gives the records of its last operators", async () => {
    const { state, source, target } = makeLinearState();
    const summary: WorkflowExecutionSummary = {
      state: WorkflowExecutionState.COMPLETED,
      operators: { [source]: gave(30, { a: 1, b: 2 }), [target]: gave(4, { a: 1 }) },
      errors: [],
    };
    const tool = createExecuteWorkflowTool(state, () => makeConfig({ computingUnitId: 2 }));

    for (const none of [undefined, []]) {
      setFetchResolving(jsonResponse(summary));
      const out = await runTool(tool, none);
      expect(out.text).toBe(
        "Executed 2 operators:\n" +
          `- ${source}: 30 rows, 2 columns (a, b)\n` +
          `- ${target}: 4 rows, 1 column (a)\n\n` +
          // Nothing reads from the target: it is the workflow's last operator.
          `Records of ${target}:\n\ta\n0\t1`
      );
    }
  });

  test("answers with its words alone when no execution was created", async () => {
    const { state, target } = makeLinearState();
    routeFetch(refusedResponse(409, "Conflict", "Computing unit 3 is terminated."));

    const out = await runTool(
      createExecuteWorkflowTool(state, () => makeConfig({ computingUnitId: 3 })),
      [target]
    );

    expect(out).toBe(
      "[ERROR] Execution failed due to the following error:\nError:\n" +
        "  Execution request failed: 409 Conflict - Computing unit 3 is terminated."
    );
  });

  test("is named in snake_case, and takes the operators to execute up to", () => {
    const tool = createExecuteWorkflowTool(new WorkflowState(), () => makeConfig()) as any;

    expect(TOOL_NAME_EXECUTE_WORKFLOW).toBe("execute_workflow");
    expect(Object.keys(tool.inputSchema.shape)).toEqual(["operatorIds"]);
    expect(tool.inputSchema.safeParse({}).success).toBe(true);
    expect(tool.description).toContain("Execute the workflow as it is, without changing it");
  });
});

// One execution is for several operators: each is executed with what it reads from, each gets a line in the
// answer, and the records of only some are given.
describe("executeAndFormat - an execution for several operators", () => {
  /** scan → keep → count, and a chart that reads count. */
  function chain(): WorkflowState {
    const one = { inputPorts: [{ portID: "in-0", disallowMultiInputs: true }] };
    const state = makeState(
      makeOperator("scan"),
      makeOperator("keep", one),
      makeOperator("count", one),
      makeOperator("chart", one)
    );
    state.addLink(makeLink("scan", "out-0", "keep", "in-0"));
    state.addLink(makeLink("keep", "out-0", "count", "in-0"));
    state.addLink(makeLink("count", "out-0", "chart", "in-0"));
    return state;
  }
  const completed = (operators: Record<string, OperatorExecutionSummary>): Response =>
    jsonResponse({ state: WorkflowExecutionState.COMPLETED, operators, errors: [] });

  test("gives a line for each operator it was for, and the records of the ones shown", async () => {
    setFetchResolving(
      completed({
        scan: gave(1200, { region: "N", sales: 3 }),
        keep: gave(900, { region: "N", sales: 3 }),
        count: gave(4, { region: "N", total: 30 }),
      })
    );
    const kept: string[] = [];

    const out = await executeAndFormat(
      chain(),
      makeConfig({ computingUnitId: 2 }),
      { operatorIds: ["keep", "count"], show: ["count"] },
      { onResult: operatorId => kept.push(operatorId) }
    );

    expect(out).toEqual({
      text:
        "Executed 2 operators:\n" +
        "- keep: 900 rows, 2 columns (region, sales)\n" +
        "- count: 4 rows, 2 columns (region, total)\n\n" +
        "Records of count:\n\tregion\ttotal\n0\tN\t30",
      executionId: 345,
    });
    // The result of scan, which they read from, is kept too: the unit answered for it.
    expect(kept.sort()).toEqual(["count", "keep", "scan"]);
    expect(executedOf(createBody(0)).executed.sort()).toEqual(["count", "keep", "scan"]);
  });

  test("gives the records of every operator it was for when none are named to show", async () => {
    setFetchResolving(completed({ scan: gave(2, { a: 1 }), keep: gave(1, { a: 1 }) }));

    const { text } = await executeAndFormat(chain(), makeConfig(), { operatorIds: ["scan", "keep"] });

    expect(text).toBe(
      "Executed 2 operators:\n- scan: 2 rows, 1 column (a)\n- keep: 1 row, 1 column (a)\n\n" +
        "Records of scan:\n\ta\n0\t1\n\nRecords of keep:\n\ta\n0\t1"
    );
  });

  test("names at most 24 columns of a wide table, and counts the others", async () => {
    const wide = Object.fromEntries(Array.from({ length: 30 }, (_, index) => [`c${index}`, index]));
    setFetchResolving(completed({ scan: gave(5, wide) }));

    const { text } = await executeAndFormat(chain(), makeConfig(), { operatorIds: ["scan"], show: [] });

    expect(text).toBe(
      "Executed operator scan:\n" +
        `- scan: 5 rows, 30 columns (${Array.from({ length: 24 }, (_, index) => `c${index}`).join(", ")}, and 6 more)`
    );
  });

  test("stops before the execution only for a problem of an operator it is for", async () => {
    const state = chain();
    // The chart reads from nothing once its link is gone: a problem of the chart alone.
    state.deleteLink("count.out-0->chart.in-0");
    setFetchResolving(completed({ scan: gave(2, { a: 1 }), keep: gave(1, { a: 1 }), count: gave(1, { a: 1 }) }));

    const upToCount = await executeAndFormat(state, makeConfig(), { operatorIds: ["count"] });
    expect(upToCount.text).toStartWith("Executed operator count:");

    fetchSpy.mockClear();
    const whole = await executeAndFormat(state, makeConfig());
    expect(whole).toEqual({ text: "[ERROR] Operator chart:\n  - inputs: in-0 requires 1 input, has 0." });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  test("keeps what completed before an execution failed, and records every other operator it was for as failed", async () => {
    setFetchResolving(
      jsonResponse({
        state: WorkflowExecutionState.FAILED,
        operators: {
          scan: gave(1200, { region: "N" }),
          keep: { state: OperatorState.FAILED, errorMessages: [makeFatal("column sales does not exist")] },
        },
        errors: [],
      })
    );
    const kept = new Map<string, OperatorExecutionSummary>();

    const out = await executeAndFormat(
      chain(),
      makeConfig(),
      { operatorIds: ["scan", "keep", "count"] },
      { onResult: (operatorId, info) => kept.set(operatorId, info) }
    );

    const failure =
      "Execution failed due to the following error:\nExecution error:\n  keep: column sales does not exist";
    // The execution was created, so the answer names it, failed as it is.
    expect(out).toEqual({ text: `[ERROR] ${failure}`, executionId: 345 });
    expect([...kept.keys()].sort()).toEqual(["count", "keep", "scan"]);
    expect(kept.get("scan")?.resultSummary?.totalTuplesCount).toBe(1200);
    for (const failed of ["keep", "count"]) {
      expect(kept.get(failed)?.state).toBe(OperatorState.FAILED);
      expect(kept.get(failed)?.errorMessages.map(error => error.message)).toEqual([failure]);
    }
  });

  test("says which operators were left out of it, and why, after the lines of the ones it was for", async () => {
    setFetchResolving(completed({ scan: gave(2, { a: 1 }), keep: gave(1, { a: 1 }) }));

    const { text } = await executeAndFormat(chain(), makeConfig(), {
      operatorIds: ["keep"],
      leftOut: new Map([
        ["count", "attribute: must not be empty"],
        ["chart", "It reads from count."],
      ]),
    });

    expect(text).toBe(
      "Executed operator keep:\n- keep: 1 row, 1 column (a)\n" +
        "Operator count was not executed: attribute: must not be empty\n" +
        "Operator chart was not executed: It reads from count.\n\n" +
        "Records of keep:\n\ta\n0\t1"
    );
  });
});

// What is executed after a batch wrote some operators: those and what reads from them, whose results no longer hold.
describe("requestAfterEdit", () => {
  const one = { inputPorts: [{ portID: "in-0", disallowMultiInputs: true }] };
  /** scan → keep → count → chart, and scan → other. */
  function workflow(): WorkflowState {
    const state = makeState(
      makeOperator("scan"),
      makeOperator("keep", one),
      makeOperator("count", one),
      makeOperator("chart", one),
      makeOperator("other", one)
    );
    state.addLink(makeLink("scan", "out-0", "keep", "in-0"));
    state.addLink(makeLink("keep", "out-0", "count", "in-0"));
    state.addLink(makeLink("count", "out-0", "chart", "in-0"));
    state.addLink(makeLink("scan", "out-0", "other", "in-0"));
    return state;
  }

  test("is for the operators the batch wrote and every operator that reads from them, and shows the batch's last", () => {
    expect(requestAfterEdit(workflow(), ["keep", "count"])).toEqual({
      // The chart reads from count: its result no longer holds. Neither scan nor other is after the batch.
      operatorIds: ["keep", "count", "chart"],
      // count is the last of the batch: keep is read by it.
      show: ["count"],
    });
  });

  test("shows each operator of a batch that no other operator of the batch reads from", () => {
    expect(requestAfterEdit(workflow(), ["keep", "other"])).toEqual({
      operatorIds: ["keep", "other", "count", "chart"],
      show: ["keep", "other"],
    });
  });

  test("leaves out an operator after the batch that cannot be executed as it is, and what reads from it", () => {
    const state = workflow();
    // Only count is not as its type takes it.
    validateSpy.mockImplementation((_type: string, properties: Record<string, unknown>) =>
      properties.broken ? { isValid: false, messages: { attribute: "must not be empty" } } : { isValid: true }
    );
    state.updateOperatorProperties("count", { broken: true });

    const request = requestAfterEdit(state, ["keep"]);

    expect(request.operatorIds).toEqual(["keep"]);
    expect(request.show).toEqual(["keep"]);
    expect([...request.leftOut!]).toEqual([
      ["count", "attribute: must not be empty"],
      ["chart", "It reads from count."],
    ]);
  });

  test("keeps an operator of the batch itself that cannot be executed, for the execution to say what it lacks", () => {
    const state = workflow();
    validateSpy.mockImplementation((_type: string, properties: Record<string, unknown>) =>
      properties.broken ? { isValid: false, messages: { attribute: "must not be empty" } } : { isValid: true }
    );
    state.updateOperatorProperties("count", { broken: true });

    const request = requestAfterEdit(state, ["keep", "count"]);

    expect(request.operatorIds).toEqual(["keep", "count", "chart"]);
    expect(request.leftOut).toBeUndefined();
  });
});
