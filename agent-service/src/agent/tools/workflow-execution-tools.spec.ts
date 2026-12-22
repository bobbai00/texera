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

// What the agent executes of a workflow, and the words it reads of what an execution gave: up to one result, the
// operation that makes it and every one it reads from; the whole workflow, every operation that is not disabled. The
// workflow is sent as the agent's copy holds it. How an execution is created and waited for is in
// workflow-execution-http.spec.ts.

import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import {
  createExecuteWorkflowTool,
  executeAndFormat,
  requestAfterEdit,
  TOOL_NAME_EXECUTE_WORKFLOW,
  type ExecuteToolOptions,
  type ExecutionConfig,
  type ExecutionRequest,
} from "./workflow-execution-tools";
import type { RichToolResult } from "./tools-utility";
import { WorkflowState } from "../workflow-state";
import { WorkflowSystemMetadata } from "../util/workflow-system-metadata";
import { getBackendConfig } from "../../api/backend-api";
import type { CreateExecutionRequest, SyncWaitRequest } from "../../api/execution-api";
import { OperatorState, type OperatorExecutionSummary } from "../../types/execution";
import type { WorkflowContent } from "../../types/workflow";
import { operation, read, result, testMetadata, version, workflowOf } from "../../testing/workflow.fixture";

// --- workflows ------------------------------------------------------------

// The user every execution below is for, and a token that names them: only its payload is read here.
const USER_TOKEN = `header.${Buffer.from(JSON.stringify({ userId: 9, sub: "ada" })).toString("base64")}.signature`;

function makeConfig(overrides: Partial<ExecutionConfig> = {}): ExecutionConfig {
  return { userToken: USER_TOKEN, workflowId: 1, ...overrides };
}

/** The agent's copy of a workflow, as it was read from the workflow's room. */
function stateOf(content: WorkflowContent): WorkflowState {
  const state = new WorkflowState();
  state.setWorkflowContent(content);
  return state;
}

/**
 * Sales that a scan loads, of which a filter keeps a part, which is counted by region, which a chart draws; and one
 * more operation that reads the scan: scan → keep → count → chart, and scan → other.
 */
function sales(): WorkflowContent {
  return workflowOf({
    operations: [
      operation("scan", "TestScan", { name: "Load sales" }),
      operation("keep", "TestOp", { name: "Keep 2024", single: true }),
      operation("count", "TestOp", { name: "Count by region", single: true }),
      operation("chart", "TestOp", { name: "Chart counts", single: true }),
      operation("other", "TestOp", { single: true }),
    ],
    reads: [
      read("scan:output-0", "keep"),
      read("keep:output-0", "count"),
      read("count:output-0", "chart"),
      read("scan:output-0", "other"),
    ],
  });
}

/** A workflow of one scan, whose result an execution goes up to. */
function scanAlone(): WorkflowContent {
  return workflowOf({ operations: [operation("scan", "TestScan")] });
}

/** The operation of a workflow with this id. */
function operationOf(content: WorkflowContent, id: string) {
  const found = content.operations.find(each => each.id === id);
  if (!found) throw new Error(`no operation ${id}`);
  return found;
}

// --- what the unit answers ------------------------------------------------

/** An operation as a computing unit answers for it after a wait (OperatorInfo in SyncExecutionResource.scala). */
interface UnitOperation {
  state: string;
  inputTuples: number;
  outputTuples: number;
  resultMode: "table" | "visualization";
  result?: Record<string, unknown>[];
  totalRowCount?: number;
  consoleLogs?: { msgType: string; title: string; message: string }[];
  error?: string;
}

/** A completed operation whose result the unit stored: `total` rows, of which these were sampled, each at its place. */
function stored(total: number, ...rows: Record<string, unknown>[]): UnitOperation {
  return {
    state: "Completed",
    inputTuples: 0,
    outputTuples: total,
    resultMode: "table",
    result: rows.map((row, index) => ({ __row_index__: index, ...row })),
    totalRowCount: total,
  };
}

/** A completed operation whose result the unit did not store: it counted the rows, and sends none. */
function counted(total: number): UnitOperation {
  return { state: "Completed", inputTuples: 0, outputTuples: total, resultMode: "table" };
}

/** An operation that failed, with what it failed with. */
function failedWith(error: string): UnitOperation {
  return { state: "Failed", inputTuples: 0, outputTuples: 0, resultMode: "table", error };
}

function jsonResponse(body: unknown, init: ResponseInit = {}): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    ...init,
    headers: { "Content-Type": "application/json" },
  });
}

/** A unit's answer to a wait: what each operation gave, the state the execution ended in, and its errors. */
function unitAnswer(operators: Record<string, UnitOperation>, state = "Completed", errors: string[] = []): Response {
  return jsonResponse({ success: state === "Completed", state, operators, errors });
}

// --- the services ---------------------------------------------------------

// An execution is created at the Dashboard service, which has its computing unit start it; the unit is then asked to
// wait for it.
const { apiEndpoint: DASHBOARD, executionEndpoint: UNIT } = getBackendConfig();
const CREATE_URL = `${DASHBOARD}/api/executions`;
const WAIT_URL = `${UNIT}/api/execution/345/wait`;

let fetchSpy: ReturnType<typeof spyOn>;

/** The Dashboard's answer to a create: the execution it created and had its unit start. */
const createdResponse = (eid = 345) => jsonResponse({ eid }, { status: 201 });

/** A create the Dashboard refuses, as `{code, message}`. */
const refusedResponse = (status: number, statusText: string, message: string) =>
  jsonResponse({ code: status, message }, { status, statusText });

/**
 * Answers the create with `create`, and the wait for an execution with `wait`. Any other request fails loudly: a wait
 * where none is given, and every other route of a unit.
 */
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

/** The Dashboard creates the execution, and the unit's wait for it answers `wait`. */
const unitAnswers = (wait: Response | Error) => routeFetch(createdResponse(), wait);

/** The URLs requested so far, in order. */
const requestUrls = () => fetchSpy.mock.calls.map((call: unknown[]) => String(call[0]));

/** The JSON body of the nth request: an execution's create comes first (0), then the wait for it (1). */
const requestBody = (index: number): unknown =>
  JSON.parse((fetchSpy.mock.calls[index] as [unknown, RequestInit])[1].body as string);
const createBody = (index = 0) => requestBody(index) as CreateExecutionRequest;
const waitBody = (index = 1) => requestBody(index) as SyncWaitRequest;

type OnResult = (operationId: string, info: OperatorExecutionSummary) => void;

/** Executes the workflow as a request asks, and gives the words of what the execution gave. */
async function execute(state: WorkflowState, request: ExecutionRequest = {}, onResult?: OnResult): Promise<string> {
  return (await executeAndFormat(state, makeConfig(), request, { onResult })).text;
}

/** Executes the workflow up to a result, and gives the words of what the execution gave. */
const executeUpTo = (state: WorkflowState, target: string, onResult?: OnResult) => execute(state, { target }, onResult);

/** Records what each operation is told it gave, in the order it is told. */
function recorder(): { onResult: OnResult; told: Map<string, OperatorExecutionSummary> } {
  const told = new Map<string, OperatorExecutionSummary>();
  return { onResult: (operationId, info) => told.set(operationId, info), told };
}

beforeEach(() => {
  // A network call that a test does not answer fails loudly instead of reaching a service.
  fetchSpy = spyOn(globalThis, "fetch").mockRejectedValue(new Error("unexpected fetch"));
  // The operations are checked against the test types, as against the types a deployment has.
  testMetadata(WorkflowSystemMetadata.getInstance());
});

afterEach(() => {
  fetchSpy.mockRestore();
});

// --- tests ----------------------------------------------------------------

// What is executed after a batch wrote some operations: up to the result of the batch's last one.
describe("requestAfterEdit", () => {
  test("goes up to the first result of the batch's last operation: the last written that no other of them reads", () => {
    // count reads what keep keeps, so count is the batch's last, in whichever order the two were written.
    expect(requestAfterEdit(sales(), ["keep", "count"])).toEqual({ target: "count:output-0" });
    expect(requestAfterEdit(sales(), ["count", "keep"])).toEqual({ target: "count:output-0" });
  });

  test("finds the batch's last through operations it did not write: one that another of them reads from at all", () => {
    // chart reads count, which reads keep: chart is the batch's last, though keep was written after it.
    expect(requestAfterEdit(sales(), ["chart", "keep"])).toEqual({ target: "chart:output-0" });
  });

  test("says which written operations an execution up to that result does not reach", () => {
    // Neither reads the other: other was written last, and the execution up to its result does not reach keep.
    expect(requestAfterEdit(sales(), ["keep", "other"])).toEqual({ target: "other:output-0", leftOut: ["keep"] });
  });

  test("goes up to the first result of an operation that makes several", () => {
    const content = workflowOf({
      operations: [operation("scan", "TestScan"), operation("split", "TestSplit")],
      reads: [read("scan:output-0", "split")],
    });

    expect(requestAfterEdit(content, ["scan", "split"])).toEqual({ target: "split:output-0" });
  });

  test("passes over a written operation that is disabled: what it reads is then the batch's last", () => {
    const content = sales();
    operationOf(content, "count").disabled = true;

    // count is not executed, so it reads nothing in an execution, and the execution up to keep leaves it out.
    expect(requestAfterEdit(content, ["keep", "count"])).toEqual({ target: "keep:output-0", leftOut: ["count"] });
  });

  test("passes over a written operation that makes no result to go up to", () => {
    const content = workflowOf({
      operations: [operation("scan", "TestScan"), operation("sink", "TestOp", { outputs: 0 })],
      reads: [read("scan:output-0", "sink")],
    });

    expect(requestAfterEdit(content, ["scan", "sink"])).toEqual({ target: "scan:output-0", leftOut: ["sink"] });
  });

  test("asks for no execution when no written operation is executed and makes a result", () => {
    const content = sales();
    for (const each of content.operations) each.disabled = true;

    expect(requestAfterEdit(content, ["keep", "count"])).toBeUndefined();
    expect(requestAfterEdit(sales(), [])).toBeUndefined();
    expect(requestAfterEdit(sales(), ["gone"])).toBeUndefined();
  });
});

describe("executeAndFormat - what is executed", () => {
  test("sends the workflow exactly as the agent's copy holds it, with the result it is executed up to", async () => {
    const content = workflowOf({
      operations: [
        operation("scan", "TestFileScan", { name: "Load sales" }),
        operation("keep", "TestOp", { name: "Keep 2024", settings: { title: "2024", count: 3 }, single: true }),
        operation("off", "TestOp", { disabled: true }),
      ],
      reads: [
        read("v1", "scan", "setting:fileName", { file: "sales.csv" }),
        read("scan:output-0", "keep"),
        read("keep:output-0", "off"),
      ],
      versions: [version("v1", 12, 3)],
      kept: ["scan:output-0"],
    });
    content.notes = [{ id: "note-1", comments: [], position: { x: 5, y: 6 } }];
    const state = stateOf(content);
    unitAnswers(unitAnswer({ scan: stored(2, { region: "N" }), keep: stored(1, { region: "N" }) }));

    await executeUpTo(state, "keep:output-0");

    // Nothing is disabled or kept for the execution, and nothing is put in another shape: the services execute up
    // to the target themselves, and store the results the workflow keeps.
    expect(createBody().workflow).toEqual(state.getWorkflowContent());
    expect(createBody().target).toBe("keep:output-0");
  });

  test("names no result in the create when it executes the whole workflow", async () => {
    unitAnswers(unitAnswer({}));

    await execute(stateOf(sales()));

    expect(createBody()).not.toHaveProperty("target");
    expect(createBody().workflow).toEqual(sales());
  });

  test("waits for the operation that makes the result and every one it reads from, in the workflow's order", async () => {
    unitAnswers(unitAnswer({}));

    await executeUpTo(stateOf(sales()), "count:output-0");

    // Neither the chart, which reads count, nor other, which reads the scan alone, makes count's result.
    expect(waitBody().targetOperatorIds).toEqual(["scan", "keep", "count"]);
  });

  test("waits for every operation that is not disabled when it executes the whole workflow", async () => {
    const content = sales();
    operationOf(content, "other").disabled = true;
    unitAnswers(unitAnswer({}));

    await execute(stateOf(content));

    expect(waitBody().targetOperatorIds).toEqual(["scan", "keep", "count", "chart"]);
  });

  test("leaves out a disabled operation, and what the result comes from only through it", async () => {
    // scan → off → after, with off disabled, and more → after: in an execution, after reads only what more makes, and
    // its result does not come from the scan.
    const content = workflowOf({
      operations: [
        operation("scan", "TestScan"),
        operation("off", "TestOp", { disabled: true }),
        operation("more", "TestScan"),
        operation("after"),
      ],
      reads: [read("scan:output-0", "off"), read("off:output-0", "after"), read("more:output-0", "after")],
    });
    unitAnswers(unitAnswer({}));

    await executeUpTo(stateOf(content), "after:output-0");

    expect(waitBody().targetOperatorIds).toEqual(["more", "after"]);
  });
});

describe("executeAndFormat - what stops an execution before it is created", () => {
  /** The words of an execution up to `target` that was not created. */
  async function refusedUpTo(content: WorkflowContent, target: string): Promise<string> {
    const text = await executeUpTo(stateOf(content), target);
    expect(fetchSpy).not.toHaveBeenCalled();
    return text;
  }

  test("a result the workflow does not have", async () => {
    expect(await refusedUpTo(sales(), "ghost:output-0")).toBe(
      "[ERROR] Not executed: the workflow has no result ghost:output-0."
    );
  });

  test("a result whose operation is disabled", async () => {
    const content = sales();
    operationOf(content, "count").disabled = true;

    expect(await refusedUpTo(content, "count:output-0")).toBe(
      "[ERROR] Not executed: count, which makes count:output-0, is disabled."
    );
  });

  test("a workflow with no operation that is executed", async () => {
    const content = sales();
    for (const each of content.operations) each.disabled = true;

    for (const workflow of [content, workflowOf({ operations: [] })]) {
      expect(await execute(stateOf(workflow))).toBe(
        "[ERROR] Cannot execute: the workflow has no operation that is executed."
      );
    }
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  test("a data port that reads no result, named under its operation", async () => {
    const content = workflowOf({ operations: [operation("keep", "TestOp", { name: "Keep 2024" })] });

    expect(await refusedUpTo(content, "keep:output-0")).toBe(
      "[ERROR] Operation keep (Keep 2024):\n  - input-0: reads no result. Read the result it is to take into it."
    );
  });

  test("a data port that reads only what disabled operations make, which an execution leaves out", async () => {
    // scan → off → after, with off disabled: after would read nothing in an execution.
    const content = workflowOf({
      operations: [operation("scan", "TestScan"), operation("off", "TestOp", { disabled: true }), operation("after")],
      reads: [read("scan:output-0", "off"), read("off:output-0", "after")],
    });

    expect(await refusedUpTo(content, "after:output-0")).toBe(
      "[ERROR] Operation after:\n" +
        "  - input-0: reads only results of disabled operations, which an execution leaves out: off. Read another " +
        "result into it, or ask the person to enable it."
    );
  });

  test("a port that takes one result and reads two", async () => {
    const content = workflowOf({
      operations: [
        operation("a", "TestScan"),
        operation("b", "TestScan"),
        operation("join", "TestOp", { single: true }),
      ],
      reads: [read("a:output-0", "join"), read("b:output-0", "join")],
    });

    expect(await refusedUpTo(content, "join:output-0")).toBe(
      "[ERROR] Operation join:\n  - input-0: takes one result, and reads 2."
    );
  });

  test("a file to load that no version is read for", async () => {
    const content = workflowOf({ operations: [operation("scan", "TestFileScan")] });

    expect(await refusedUpTo(content, "scan:output-0")).toBe(
      "[ERROR] Operation scan:\n" +
        "  - setting:fileName: reads no file. Read a file of a dataset's or a model's version into it."
    );
  });

  test("a setting that holds a path where a version is read into it", async () => {
    const content = workflowOf({
      operations: [
        operation("scan", "TestFileScan", { settings: { fileName: "/dataset/ada@example.com/sales/v3/sales.csv" } }),
      ],
      reads: [read("v1", "scan", "setting:fileName", { file: "sales.csv" })],
      versions: [version("v1", 12, 3)],
    });

    expect(await refusedUpTo(content, "scan:output-0")).toBe(
      "[ERROR] Operation scan:\n" +
        "  - fileName: holds a value of its own. A file of a version is read into setting:fileName instead: leave " +
        "fileName out of the settings."
    );
  });

  test("a parameter that holds a value where a version is read into it, and one that no version is read into", async () => {
    const parameter = (name: string, value: string) => ({
      attribute: { attributeName: name, attributeType: "string" },
      inputType: "dataset",
      value,
    });
    const content = workflowOf({
      operations: [
        operation("scan", "TestScan"),
        operation("fit", "TestUDF", {
          settings: {
            uiParameters: [parameter("cohort", "/dataset/ada@example.com/cohort/v2"), parameter("controls", "")],
          },
        }),
      ],
      reads: [read("scan:output-0", "fit"), read("v1", "fit", "parameter:cohort")],
      versions: [version("v1", 7, 2)],
    });

    expect(await refusedUpTo(content, "fit:output-0")).toBe(
      "[ERROR] Operation fit:\n" +
        '  - cohort: holds a value of its own. A version is read into parameter:cohort instead: leave the parameter\'s value empty ("").\n' +
        "  - parameter:controls: reads no version. Read a version of a dataset into it."
    );
  });

  test("a setting that is not as the operation's type takes it", async () => {
    const content = workflowOf({ operations: [operation("scan", "TestScan", { settings: { count: "many" } })] });

    expect(await refusedUpTo(content, "scan:output-0")).toBe("[ERROR] Operation scan:\n  - count: must be number");
  });

  test("an operation of a type there is none of", async () => {
    const content = workflowOf({ operations: [operation("mystery", "Mystery", { inputs: 0 })] });

    expect(await refusedUpTo(content, "mystery:output-0")).toBe(
      "[ERROR] Operation mystery:\n  - error: Unknown operator type: Mystery"
    );
  });

  test("every operation the execution executes that has a problem, each with its own", async () => {
    const content = workflowOf({
      operations: [operation("scan", "TestFileScan"), operation("keep", "TestOp", { settings: { count: "many" } })],
    });

    expect(await execute(stateOf(content))).toBe(
      "[ERROR] Operation scan:\n" +
        "  - setting:fileName: reads no file. Read a file of a dataset's or a model's version into it.\n" +
        "Operation keep:\n" +
        "  - count: must be number\n" +
        "  - input-0: reads no result. Read the result it is to take into it."
    );
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  test("only a problem of an operation the execution executes", async () => {
    const content = sales();
    // loose reads nothing: an execution that executes it cannot be made, and one up to count does not.
    content.operations.push(operation("loose"));
    content.results.push(result("loose"));
    unitAnswers(unitAnswer({ scan: counted(2), keep: counted(1), count: stored(1, { a: 1 }) }));

    expect(await executeUpTo(stateOf(content), "count:output-0")).toStartWith(
      "Executed 3 operations, up to count:output-0:"
    );

    fetchSpy.mockClear();
    expect(await execute(stateOf(content))).toBe(
      "[ERROR] Operation loose:\n  - input-0: reads no result. Read the result it is to take into it."
    );
    expect(fetchSpy).not.toHaveBeenCalled();

    // Disabled, it is not executed, and nothing stops the whole workflow.
    operationOf(content, "loose").disabled = true;
    unitAnswers(
      unitAnswer({
        scan: counted(2),
        keep: counted(1),
        count: counted(1),
        chart: stored(1, { a: 1 }),
        other: stored(2, { a: 1 }),
      })
    );
    expect(await execute(stateOf(content))).toStartWith("Executed the whole workflow, 5 operations:");
  });
});

describe("executeAndFormat - the answer", () => {
  test("gives a line for each operation it executed, by its id and name, and the records of the result it was for", async () => {
    unitAnswers(unitAnswer({ scan: counted(1200), keep: counted(900), count: stored(4, { region: "N", total: 30 }) }));

    const outcome = await executeAndFormat(stateOf(sales()), makeConfig(), { target: "count:output-0" });

    expect(outcome).toEqual({
      text:
        "Executed 3 operations, up to count:output-0:\n" +
        // The unit stores only the results the workflow keeps, and the one the execution is for: it counts the rows
        // of the others.
        "- scan (Load sales): 1200 rows, not kept\n" +
        "- keep (Keep 2024): 900 rows, not kept\n" +
        "- count (Count by region): 4 rows, 2 columns (region, total)\n\n" +
        "Records of count:\n\tregion\ttotal\n0\tN\t30",
      executionId: 345,
    });
  });

  test("says that the records are of an operation's first result where the execution was for another of its results", async () => {
    const content = workflowOf({
      operations: [
        operation("scan", "TestScan", { name: "Load sales" }),
        operation("split", "TestSplit", { name: "Split by year" }),
      ],
      reads: [read("scan:output-0", "split")],
    });
    // The unit stores the first result of the operation that makes the result an execution is for.
    unitAnswers(unitAnswer({ scan: counted(1200), split: stored(700, { region: "N", sales: 3 }) }));

    expect(await executeUpTo(stateOf(content), "split:output-1")).toBe(
      "Executed 2 operations, up to split:output-1:\n" +
        "- scan (Load sales): 1200 rows, not kept\n" +
        "- split (Split by year): 700 rows, 2 columns (region, sales)\n\n" +
        "split:output-1 is not the first result of split, and an execution gives the records of an operation's " +
        "first result alone: the records below are of split:output-0.\n\n" +
        "Records of split:\n\tregion\tsales\n0\tN\t3"
    );
  });

  test("gives the columns of a result the workflow keeps, and the records of the result it was for alone", async () => {
    const content = sales();
    content.results.find(each => each.id === "scan:output-0")!.kept = true;
    unitAnswers(
      unitAnswer({ scan: stored(1200, { region: "N", sales: 3 }), keep: stored(900, { region: "N", sales: 3 }) })
    );

    expect(await executeUpTo(stateOf(content), "keep:output-0")).toBe(
      "Executed 2 operations, up to keep:output-0:\n" +
        "- scan (Load sales): 1200 rows, 2 columns (region, sales)\n" +
        "- keep (Keep 2024): 900 rows, 2 columns (region, sales)\n\n" +
        "Records of keep:\n\tregion\tsales\n0\tN\t3"
    );
  });

  test("executes the whole workflow, and gives the records of its last operations: those no other one reads", async () => {
    unitAnswers(
      unitAnswer({
        scan: counted(1200),
        keep: counted(900),
        count: counted(4),
        chart: stored(4, { region: "N", total: 30 }),
        other: stored(1200, { region: "N", sales: 3 }),
      })
    );

    expect(await execute(stateOf(sales()))).toBe(
      "Executed the whole workflow, 5 operations:\n" +
        "- scan (Load sales): 1200 rows, not kept\n" +
        "- keep (Keep 2024): 900 rows, not kept\n" +
        "- count (Count by region): 4 rows, not kept\n" +
        "- chart (Chart counts): 4 rows, 2 columns (region, total)\n" +
        "- other: 1200 rows, 2 columns (region, sales)\n\n" +
        "Records of chart:\n\tregion\ttotal\n0\tN\t30\n\n" +
        "Records of other:\n\tregion\tsales\n0\tN\t3"
    );
  });

  test("says one operation, and the whole workflow of one operation, in the singular", async () => {
    unitAnswers(unitAnswer({ scan: stored(1, { a: 1 }) }));
    expect(await executeUpTo(stateOf(scanAlone()), "scan:output-0")).toStartWith(
      "Executed 1 operation, up to scan:output-0:\n- scan: 1 row, 1 column (a)"
    );

    unitAnswers(unitAnswer({ scan: stored(1, { a: 1 }) }));
    expect(await execute(stateOf(scanAlone()))).toStartWith("Executed the whole workflow, 1 operation:\n");
  });

  test("says which written operations it did not execute, and why, after the lines of the ones it did", async () => {
    const content = sales();
    operationOf(content, "chart").disabled = true;
    unitAnswers(unitAnswer({ scan: counted(1200), keep: stored(900, { a: 1 }) }));

    expect(await execute(stateOf(content), { target: "keep:output-0", leftOut: ["other", "chart"] })).toBe(
      "Executed 2 operations, up to keep:output-0:\n" +
        "- scan (Load sales): 1200 rows, not kept\n" +
        "- keep (Keep 2024): 900 rows, 1 column (a)\n" +
        "Operation other was not executed: the execution up to keep:output-0 does not reach it. Execute up to its " +
        "result to see it.\n" +
        "Operation chart (Chart counts) was not executed: it is disabled.\n\n" +
        "Records of keep:\n\ta\n0\t1"
    );
  });

  test("gives the shape, the warnings, the gaps between the rows sent, and every kind of value", async () => {
    unitAnswers(
      unitAnswer({
        scan: {
          ...stored(10),
          result: [
            {
              __row_index__: 0,
              num: 1,
              bool: true,
              str: "hello",
              nil: null,
              nullstr: "NULL",
              escaped: "a\tb\nc",
              obj: { k: 1 },
            },
            // Rows 1 and 2 were not sent: a row of "..." stands for them.
            {
              __row_index__: 3,
              num: 2,
              bool: false,
              str: "world",
              nil: null,
              nullstr: "kept",
              escaped: "plain",
              obj: [1, 2],
            },
          ],
          consoleLogs: [
            { msgType: "PRINT", title: "WARNING: truncated output", message: "" },
            { msgType: "PRINT", title: "just info, not a warning", message: "" },
          ],
        },
        // An operation the execution was not for, which failed: it is told what it gave as the unit answered it.
        ghost: failedWith("ignored"),
      })
    );
    const { onResult, told } = recorder();

    const text = await executeUpTo(stateOf(scanAlone()), "scan:output-0", onResult);

    expect(text).toStartWith(
      "Executed 1 operation, up to scan:output-0:\n" +
        "- scan: 10 rows, 7 columns (num, bool, str, nil, nullstr, escaped, obj)\n" +
        "  WARNING: truncated output\n\nRecords of scan:\n\tnum\tbool"
    );
    // What the line of an operation says, its shape and its warnings, is not said again above its records.
    expect(text.match(/WARNING: truncated output/g)).toHaveLength(1);
    expect(text).not.toContain("Output table shape");
    expect(text).not.toContain("just info");
    expect(text).toContain("NaN");
    expect(text).toContain("a\\tb\\nc");
    expect(text).toContain('{"k":1}');
    expect(text).toContain("...\t");
    expect([...told.keys()].sort()).toEqual(["ghost", "scan"]);
  });

  test("counts the rows as the unit does: its total where it gives one, else the rows the operation gave", async () => {
    // The unit sends these too, and neither is read: what each input port read, and warnings apart from the console.
    const extra = { inputPortShapes: [{ portIndex: 0, rows: 5, columns: 3 }], warnings: ["legacy warning"] };
    const { totalRowCount: _total, ...withoutTotal } = stored(3, { x: 1 });
    for (const [scan, rows] of [
      [{ ...stored(4, { x: 1 }), outputTuples: 99 }, 4],
      [withoutTotal, 3],
    ] as const) {
      unitAnswers(
        unitAnswer({
          scan: {
            ...scan,
            ...extra,
            consoleLogs: [
              { msgType: "PRINT", title: "WARNING: result truncated", message: "" },
              { msgType: "PRINT", title: "just info", message: "" },
            ],
          } as UnitOperation,
        })
      );

      expect(await executeUpTo(stateOf(scanAlone()), "scan:output-0")).toBe(
        "Executed 1 operation, up to scan:output-0:\n" +
          `- scan: ${rows} rows, 1 column (x)\n` +
          // A warning is a message of the operation's console whose title says so.
          "  WARNING: result truncated\n\n" +
          "Records of scan:\n\tx\n0\t1"
      );
    }
  });

  test("gives the line alone, and no records, for a result of no rows", async () => {
    unitAnswers(unitAnswer({ scan: stored(0) }));

    expect(await executeUpTo(stateOf(scanAlone()), "scan:output-0")).toBe(
      "Executed 1 operation, up to scan:output-0:\n- scan: 0 rows"
    );
  });

  test("keeps the records within the size it is given: the header, and rows from the start and from the end", async () => {
    const rows = Array.from({ length: 12 }, (_, index) => ({ col: `value-${index}` }));
    unitAnswers(unitAnswer({ scan: stored(12, ...rows) }));

    const { text } = await executeAndFormat(stateOf(scanAlone()), makeConfig({ maxOperatorResultCharLimit: 40 }), {
      target: "scan:output-0",
    });

    // 40 characters, less the header, leave room for one row from the start and one from the end.
    expect(text.split("\n")).toEqual([
      "Executed 1 operation, up to scan:output-0:",
      "- scan: 12 rows, 1 column (col)",
      "",
      "Records of scan:",
      "\tcol",
      "0\tvalue-0",
      "11\tvalue-11",
    ]);
  });

  test("leaves the content of a chart out of its words, and keeps it in the result recorded", async () => {
    const html = `<div>${"x".repeat(200)}</div>`;
    const json = JSON.stringify({ points: "y".repeat(200) });
    unitAnswers(
      unitAnswer({
        scan: {
          ...stored(1, { "html-content": html, "json-content": json, label: "chart" }),
          resultMode: "visualization",
        },
      })
    );
    const { onResult, told } = recorder();

    const { text } = await executeAndFormat(
      stateOf(scanAlone()),
      makeConfig({ maxOperatorResultCharLimit: 80 }),
      { target: "scan:output-0" },
      { onResult }
    );

    expect(text).toContain("<skipped: visualization content>");
    expect(text).not.toContain(html);
    expect(text).not.toContain(json);
    const fields = told.get("scan")?.resultSummary?.sampleTuples[0][1].fields;
    expect(fields).toContain(html);
    expect(fields).toContain(json);
  });
});

describe("executeAndFormat - when an execution fails", () => {
  /** The Dashboard's answer to a create of a workflow that does not compile: each operation's error, in no order. */
  function notCompiled(messageByOperation: Record<string, string>): Response {
    const operatorErrors = Object.fromEntries(
      Object.entries(messageByOperation).map(([operatorId, message]) => [
        operatorId,
        {
          type: { name: "COMPILATION_ERROR" },
          timestamp: { seconds: 1794873600, nanos: 0 },
          message,
          details: `${message}\n\tat org.apache.texera.common.compiler.WorkflowCompiler.compile`,
          operatorId,
          workerId: "",
        },
      ])
    );
    return jsonResponse(
      { code: 400, message: "The workflow does not compile.", eid: 345, operatorErrors },
      { status: 400, statusText: "Bad Request" }
    );
  }

  test("names each operation's compilation error, the cause first, and records every operation it was for as failed", async () => {
    // Keyed with count's first: the scan's error, the cause, is named before it.
    routeFetch(
      notCompiled({
        count: "java.lang.RuntimeException: column age does not exist",
        scan: "java.lang.RuntimeException: No file selected.",
      })
    );
    const { onResult, told } = recorder();

    const outcome = await executeAndFormat(stateOf(sales()), makeConfig(), { target: "count:output-0" }, { onResult });

    const failure = [
      "Execution failed due to the following error:",
      "Compilation error:",
      "  scan: java.lang.RuntimeException: No file selected.",
      "  count: java.lang.RuntimeException: column age does not exist",
    ].join("\n");
    expect(outcome).toEqual({ text: `[ERROR] ${failure}` });
    // No execution was created to wait for.
    expect(requestUrls()).toEqual([CREATE_URL]);
    expect([...told.keys()]).toEqual(["scan", "keep", "count"]);
    for (const info of told.values()) {
      expect(info.state).toBe(OperatorState.FAILED);
      expect(info.errorMessages.map(error => error.message)).toEqual([failure]);
    }
  });

  test("keeps what completed before the execution failed, and records every other operation it was for as failed", async () => {
    unitAnswers(
      unitAnswer({ scan: stored(1200, { region: "N" }), keep: failedWith("column sales does not exist") }, "Failed")
    );
    const { onResult, told } = recorder();

    const outcome = await executeAndFormat(stateOf(sales()), makeConfig(), { target: "count:output-0" }, { onResult });

    const failure =
      "Execution failed due to the following error:\nExecution error:\n  keep: column sales does not exist";
    // The execution was created, so the answer names it, failed as it is.
    expect(outcome).toEqual({ text: `[ERROR] ${failure}`, executionId: 345 });
    expect([...told.keys()].sort()).toEqual(["count", "keep", "scan"]);
    expect(told.get("scan")?.resultSummary?.totalTuplesCount).toBe(1200);
    for (const failed of ["keep", "count"]) {
      expect(told.get(failed)?.state).toBe(OperatorState.FAILED);
      expect(told.get(failed)?.errorMessages.map(error => error.message)).toEqual([failure]);
    }
  });

  test.each([
    ["why the unit ended the execution, when it says", ["Timeout after 5 seconds"], "Timeout after 5 seconds"],
    // What a unit answers for an execution that another execution of the workflow took the place of.
    [
      "that an execution ended for no stated reason was stopped or replaced, not that it timed out",
      [],
      "The execution was stopped, or replaced by another execution of the workflow.",
    ],
  ])("says %s", async (_case, errors, said) => {
    unitAnswers(unitAnswer({}, "Killed", errors));

    expect(await executeUpTo(stateOf(scanAlone()), "scan:output-0")).toBe(
      `[ERROR] Execution failed due to the following error:\nError:\n  ${said}`
    );
  });

  test("names an operation it executed that the unit gave no result for", async () => {
    unitAnswers(unitAnswer({ scan: counted(2) }));

    expect(await executeUpTo(stateOf(sales()), "keep:output-0")).toBe(
      "[ERROR] Execution failed due to the following error:\nError:\n  No result found for operation: keep"
    );
  });

  test("gives the errors of an operation in an execution that completed, as the operation was told them", async () => {
    unitAnswers(unitAnswer({ scan: { ...stored(1, { a: 1 }), state: "Failed", error: "e1; e2" } }));
    const { onResult, told } = recorder();

    expect(await executeUpTo(stateOf(scanAlone()), "scan:output-0", onResult)).toBe(
      "[ERROR] Execution failed due to the following error:\nExecution error:\n  scan: e1; e2"
    );
    // What the operation gave is what it is told, and not a failure made up for it.
    expect([...told.keys()]).toEqual(["scan"]);
    expect(told.get("scan")?.errorMessages.map(error => error.message)).toEqual(["e1; e2"]);
  });

  test("says which written operations it did not execute after the error too", async () => {
    unitAnswers(unitAnswer({ scan: failedWith("No file selected.") }, "Failed"));

    expect(await execute(stateOf(sales()), { target: "scan:output-0", leftOut: ["other"] })).toBe(
      "[ERROR] Execution failed due to the following error:\nExecution error:\n  scan: No file selected.\n" +
        "Operation other was not executed: the execution up to scan:output-0 does not reach it. Execute up to its " +
        "result to see it."
    );
  });

  test("answers with an error when what it tells of each result throws", async () => {
    unitAnswers(unitAnswer({ scan: stored(1, { col: "v" }) }));

    const text = await executeUpTo(stateOf(scanAlone()), "scan:output-0", () => {
      throw new Error("cb boom");
    });

    expect(text).toBe("[ERROR] Execution failed: cb boom");
  });

  test("throws when the tool call is stopped: a stop is not a failure to put in words", async () => {
    const stop = new Error("aborted");
    stop.name = "AbortError";
    fetchSpy.mockRejectedValue(stop);

    await expect(executeUpTo(stateOf(scanAlone()), "scan:output-0")).rejects.toThrow("aborted");
  });
});

describe("executeAndFormat - one execution of a workflow at a time", () => {
  test("makes the executions of one workflow one after another, and those of two workflows side by side", async () => {
    const events: string[] = [];
    let created = 0;
    let firstWaiting!: () => void;
    const firstIsWaiting = new Promise<void>(resolve => (firstWaiting = resolve));
    let answerFirst!: () => void;
    const firstAnswered = new Promise<void>(resolve => (answerFirst = resolve));
    fetchSpy.mockImplementation(async (input: unknown, init?: RequestInit) => {
      const url = String(input);
      if (url === CREATE_URL) {
        const { wid } = JSON.parse(String(init?.body)) as CreateExecutionRequest;
        events.push(`create ${++created} of workflow ${wid}`);
        return createdResponse(created);
      }
      const eid = Number(/\/execution\/(\d+)\/wait$/.exec(url)?.[1]);
      events.push(`wait for ${eid}`);
      if (eid === 1) {
        firstWaiting();
        await firstAnswered;
      }
      return unitAnswer({ scan: stored(1, { a: 1 }) });
    });
    const state = stateOf(scanAlone());
    const upTo = (workflowId: number) =>
      executeAndFormat(state, makeConfig({ workflowId }), { target: "scan:output-0" });

    const first = upTo(71);
    const second = upTo(71);
    await firstIsWaiting;
    // Another workflow's execution is made while the first waits for its unit; the second of that workflow is not.
    await upTo(72);
    expect(events).toEqual(["create 1 of workflow 71", "wait for 1", "create 2 of workflow 72", "wait for 2"]);

    answerFirst();
    await Promise.all([first, second]);
    expect(events.slice(4)).toEqual(["create 3 of workflow 71", "wait for 3"]);
  });
});

describe("execute_workflow", () => {
  /** The tool as the SDK calls it, with what the tests read of it. */
  interface ExecuteTool {
    description: string;
    inputSchema: {
      shape: Record<string, { description?: string }>;
      safeParse: (input: unknown) => { success: boolean };
    };
    execute: (input: { result?: string }, options: { abortSignal?: AbortSignal }) => Promise<RichToolResult | string>;
    toModelOutput: (result: { output: unknown }) => unknown;
  }
  const toolOf = (
    state: WorkflowState,
    getConfig: () => ExecutionConfig = () => makeConfig(),
    options: ExecuteToolOptions = {}
  ): ExecuteTool => createExecuteWorkflowTool(state, getConfig, options) as unknown as ExecuteTool;
  /** Calls the tool, naming a result to execute up to or none. */
  const call = (state: WorkflowState, named?: string) =>
    toolOf(state).execute(named === undefined ? {} : { result: named }, {});

  /** A scan whose result an operation that makes two results reads. */
  const split = () =>
    workflowOf({
      operations: [operation("scan", "TestScan"), operation("split", "TestSplit")],
      reads: [read("scan:output-0", "split")],
    });

  test("executes up to the result named, and answers with the execution", async () => {
    unitAnswers(unitAnswer({ scan: counted(1200), keep: stored(900, { a: 1 }) }));
    const tool = toolOf(stateOf(sales()));

    const out = await tool.execute({ result: "keep:output-0" }, {});

    expect(out).toEqual({
      text:
        "Executed 2 operations, up to keep:output-0:\n" +
        "- scan (Load sales): 1200 rows, not kept\n" +
        "- keep (Keep 2024): 900 rows, 1 column (a)\n\n" +
        "Records of keep:\n\ta\n0\t1",
      execution: { id: 345 },
    });
    // The model reads the words, and the chat is told which execution it was.
    expect(tool.toModelOutput({ output: out })).toEqual({ type: "text", value: (out as RichToolResult).text });
    expect(createBody().target).toBe("keep:output-0");
  });

  test("takes an operation's id for its first result, and another result by the result's id", async () => {
    unitAnswers(unitAnswer({ scan: counted(3), split: stored(2, { a: 1 }) }));
    await call(stateOf(split()), "split");
    expect(createBody(0).target).toBe("split:output-0");

    unitAnswers(unitAnswer({ scan: counted(3), split: stored(2, { a: 1 }) }));
    await call(stateOf(split()), "split:output-1");
    expect(createBody(2).target).toBe("split:output-1");
  });

  test("executes the whole workflow when no result is named", async () => {
    unitAnswers(unitAnswer({ scan: stored(1, { a: 1 }) }));

    expect(await call(stateOf(scanAlone()))).toEqual({
      text: "Executed the whole workflow, 1 operation:\n- scan: 1 row, 1 column (a)\n\nRecords of scan:\n\ta\n0\t1",
      execution: { id: 345 },
    });
    expect(createBody()).not.toHaveProperty("target");
  });

  test("executes nothing for an id that is neither a result nor an operation of the workflow", async () => {
    expect(await call(stateOf(sales()), "ghost")).toBe(
      "[ERROR] Not executed: the workflow has no result and no operation ghost."
    );
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  test("executes nothing up to a result of a disabled operation, named either way", async () => {
    const content = sales();
    operationOf(content, "keep").disabled = true;

    for (const named of ["keep", "keep:output-0"]) {
      expect(await call(stateOf(content), named)).toBe(
        "[ERROR] Not executed: keep, which makes keep:output-0, is disabled."
      );
    }
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  test("executes nothing up to an operation that makes no result", async () => {
    const content = workflowOf({
      operations: [operation("scan", "TestScan"), operation("sink", "TestOp", { outputs: 0 })],
      reads: [read("scan:output-0", "sink")],
    });

    expect(await call(stateOf(content), "sink")).toBe("[ERROR] Not executed: sink makes no result to execute up to.");
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  test("asks where and as whom to execute each time it is called", async () => {
    let workflowId = 42;
    const getConfig = mock(() => makeConfig({ workflowId, computingUnitId: 2 }));
    const tool = toolOf(stateOf(scanAlone()), getConfig);

    unitAnswers(unitAnswer({ scan: stored(1, { a: 1 }) }));
    await tool.execute({}, {});
    // One call alone cannot tell a config asked for each call from one kept since the tool was made.
    workflowId = 43;
    unitAnswers(unitAnswer({ scan: stored(1, { a: 1 }) }));
    await tool.execute({}, {});

    expect(getConfig).toHaveBeenCalledTimes(2);
    expect(requestUrls()).toEqual([CREATE_URL, WAIT_URL, CREATE_URL, WAIT_URL]);
    expect(createBody(0)).toMatchObject({ wid: 42, computingUnitId: 2 });
    expect(createBody(2)).toMatchObject({ wid: 43, computingUnitId: 2 });
  });

  test("tells whoever records results what each operation gave", async () => {
    unitAnswers(unitAnswer({ scan: counted(1200), keep: stored(900, { a: 1 }) }));
    const { onResult, told } = recorder();

    await toolOf(stateOf(sales()), () => makeConfig(), { onResult }).execute({ result: "keep:output-0" }, {});

    expect([...told.keys()].sort()).toEqual(["keep", "scan"]);
    expect(told.get("scan")?.outputTuples).toBe(1200);
  });

  test("asks the person first what it executes, and executes as approved by whoever approved it", async () => {
    unitAnswers(unitAnswer({ scan: counted(1200), keep: stored(900, { a: 1 }) }));
    const asked: [string, string[]][] = [];
    const approve = async (question: string, details: string[]) => {
      asked.push([question, details]);
      return { by: 7 };
    };

    await toolOf(stateOf(sales()), () => makeConfig(), { approve }).execute({ result: "keep:output-0" }, {});
    unitAnswers(unitAnswer({ scan: counted(1200), keep: stored(900, { a: 1 }) }));
    await toolOf(stateOf(sales()), () => makeConfig(), { approve }).execute({}, {});

    expect(asked).toEqual([
      ["Execute the workflow up to keep:output-0?", ["scan (Load sales)", "keep (Keep 2024)"]],
      [
        "Execute the whole workflow?",
        ["scan (Load sales)", "keep (Keep 2024)", "count (Count by region)", "chart (Chart counts)", "other"],
      ],
    ]);
    expect(createBody(0).approverUid).toBe(7);
  });

  test("executes as approved by no one where nothing was asked", async () => {
    unitAnswers(unitAnswer({ scan: counted(1200), keep: stored(900, { a: 1 }) }));

    await toolOf(stateOf(sales()), () => makeConfig(), { approve: async () => ({}) }).execute({}, {});

    expect(Object.keys(createBody())).not.toContain("approverUid");
  });

  test("asks nothing about an execution that is not made, and answers why", async () => {
    const content = sales();
    operationOf(content, "count").disabled = true;
    const asked: string[] = [];
    const approve = async (question: string) => {
      asked.push(question);
      return { by: 7 };
    };

    const out = await toolOf(stateOf(content), () => makeConfig(), { approve }).execute(
      { result: "count:output-0" },
      {}
    );

    expect(out).toBe("[ERROR] Not executed: count, which makes count:output-0, is disabled.");
    expect(asked).toEqual([]);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  test("executes nothing when the person declines, and says so for the agent to ask them", async () => {
    const tool = toolOf(stateOf(sales()), () => makeConfig(), { approve: async () => undefined });

    expect(await tool.execute({ result: "keep:output-0" }, {})).toBe(
      "[ERROR] Nothing was executed: the person declined this execution. Ask them what they would like instead."
    );
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  test("answers with its words alone when no execution was created", async () => {
    routeFetch(refusedResponse(409, "Conflict", "Computing unit 3 is terminated."));

    expect(await call(stateOf(scanAlone()), "scan:output-0")).toBe(
      "[ERROR] Execution failed due to the following error:\nError:\n" +
        "  Execution request failed: 409 Conflict - Computing unit 3 is terminated."
    );
  });

  test("is named execute_workflow, and says it takes the result to execute up to, or none", () => {
    const tool = toolOf(new WorkflowState());

    expect(TOOL_NAME_EXECUTE_WORKFLOW).toBe("execute_workflow");
    expect(tool.description).toContain(
      "Execute the workflow as it is, without changing it: the whole workflow, or up to one result"
    );
    expect(Object.keys(tool.inputSchema.shape)).toEqual(["result"]);
    expect(tool.inputSchema.shape.result.description).toBe(
      "The result to execute up to, by its id as get_workflow lists it, or an operation's id for its first " +
        "result. Leave it out to execute the whole workflow."
    );
    expect(tool.inputSchema.safeParse({}).success).toBe(true);
    expect(tool.inputSchema.safeParse({ result: "scan:output-0" }).success).toBe(true);
    expect(tool.inputSchema.safeParse({ result: 3 }).success).toBe(false);
  });
});
