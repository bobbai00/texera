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

// How the agent has a workflow executed: the Dashboard service creates the execution and has its computing unit start
// it, and the unit is then asked to wait for it, by its id, and answers with what each operation gave. What is
// executed, and the words the agent reads of it, are in workflow-execution-tools.spec.ts.

import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { executeWorkflowHttp, getWorkflowMutex, type ExecutionConfig } from "./workflow-execution-http";
import { getBackendConfig } from "../../api/backend-api";
import type { CreateExecutionRequest, SyncWaitRequest } from "../../api/execution-api";
import { env } from "../../config/env";
import { DEFAULT_AGENT_SETTINGS } from "../../types/agent";
import { WorkflowExecutionState, WorkflowFatalErrorType } from "../../types/execution";
import { pipeline } from "../../testing/workflow.fixture";

// The user every execution below is for, and a token that names them: only its payload is read here.
const USER_ID = 9;
const USER_TOKEN = `header.${Buffer.from(JSON.stringify({ userId: USER_ID, sub: "ada" })).toString("base64")}.signature`;

function makeConfig(overrides: Partial<ExecutionConfig> = {}): ExecutionConfig {
  return { userToken: USER_TOKEN, workflowId: 1, ...overrides };
}

/** op1 → op2 → op3, executed up to the result of op3. */
const upToOp3 = () => ({ workflow: pipeline(), target: "op3:output-0", operationIds: ["op1", "op2", "op3"] });

const { apiEndpoint: DASHBOARD, executionEndpoint: UNIT } = getBackendConfig();
const CREATE_URL = `${DASHBOARD}/api/executions`;
const WAIT_URL = `${UNIT}/api/execution/345/wait`;

let fetchSpy: ReturnType<typeof spyOn>;

function jsonResponse(body: unknown, init: ResponseInit = {}): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    ...init,
    headers: { "Content-Type": "application/json" },
  });
}

/** The Dashboard's answer to a create: the execution it created and had its unit start. */
const createdResponse = (body: unknown = { eid: 345 }) => jsonResponse(body, { status: 201 });

/** A create the Dashboard refuses, as `{code, message}`. */
const refusedResponse = (status: number, statusText: string, message: string) =>
  jsonResponse({ code: status, message }, { status, statusText });

/** A unit's answer to a wait for an execution that completed and gave nothing. */
const completed = () => jsonResponse({ success: true, state: "Completed", operators: {} });

/**
 * Answers the create with `create`, and the wait for an execution with `wait`. Any other request fails loudly: a wait
 * where none is given, and every other route of a unit, none of which starts an execution for a client.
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

/** The nth request: its URL and what it was sent with. */
const requestOf = (index: number) => fetchSpy.mock.calls[index] as [unknown, RequestInit];
const requestUrls = () => fetchSpy.mock.calls.map((call: unknown[]) => String(call[0]));
const requestBody = (index: number): unknown => JSON.parse(requestOf(index)[1].body as string);
const createBody = (index = 0) => requestBody(index) as CreateExecutionRequest;
const waitBody = (index = 1) => requestBody(index) as SyncWaitRequest;

/** The words of each error an execution's summary holds. */
const messagesOf = (outcome: Awaited<ReturnType<typeof executeWorkflowHttp>>) =>
  outcome.summary.errors.map(error => error.message);

beforeEach(() => {
  // A network call that a test does not answer fails loudly instead of reaching a service.
  fetchSpy = spyOn(globalThis, "fetch").mockRejectedValue(new Error("unexpected fetch"));
});

afterEach(() => {
  fetchSpy.mockRestore();
});

describe("executeWorkflowHttp - create, then wait", () => {
  test("creates the execution at the Dashboard with the workflow as it stands, then waits for it at the unit, by its id", async () => {
    // Not the usual answer: the wait has to name the execution this create answered with.
    routeFetch(createdResponse({ eid: 12 }), completed());
    const controller = new AbortController();
    const executed = upToOp3();

    const outcome = await executeWorkflowHttp(
      makeConfig({
        workflowId: 7,
        computingUnitId: 3,
        executionTimeoutMs: 4200,
        maxOperatorResultCharLimit: 111,
        maxOperatorResultCellCharLimit: 22,
      }),
      executed,
      { abortSignal: controller.signal }
    );

    expect(outcome).toEqual({
      summary: { state: WorkflowExecutionState.COMPLETED, operators: {}, errors: [] },
      executionId: 12,
    });
    expect(requestUrls()).toEqual([CREATE_URL, `${UNIT}/api/execution/12/wait`]);
    // Both are ended by the same stop.
    for (const index of [0, 1]) {
      expect(requestOf(index)[1].method).toBe("POST");
      expect(requestOf(index)[1].signal).toBe(controller.signal);
    }
    // The Dashboard is asked with the user's token, which it verifies. A unit verifies no token: it is handed none,
    // and told the id of the user the token names.
    expect(requestOf(0)[1].headers).toEqual({
      "Content-Type": "application/json",
      Authorization: `Bearer ${USER_TOKEN}`,
    });
    expect(requestOf(1)[1].headers).toEqual({ "Content-Type": "application/json", "x-user-id": String(USER_ID) });
    // Exactly these: the workflow as it stands in its room, the result to execute up to, and no warehouse, as none
    // is picked. The services make the plan, executing the operation that makes the result and what it reads from.
    expect(createBody()).toEqual({
      wid: 7,
      executionName: "agent-execution",
      workflow: executed.workflow,
      target: "op3:output-0",
      computingUnitId: 3,
      emailNotificationEnabled: false,
      agent: { name: "Texera Agent" },
    });
    // The unit is sent no workflow: the Dashboard handed it the plan as it started the execution. It answers for the
    // operations the execution executes. 4200 rather than a round 4500: with 4500 the time holds for rounding up,
    // to the nearest, and down plus one alike, so it would not notice the rounding being changed.
    expect(waitBody()).toEqual({
      targetOperatorIds: ["op1", "op2", "op3"],
      timeoutSeconds: 5,
      maxOperatorResultCharLimit: 111,
      maxOperatorResultCellCharLimit: 22,
    });
  });

  test("names no result in the create when it executes the whole workflow", async () => {
    routeFetch(createdResponse(), completed());

    await executeWorkflowHttp(makeConfig(), { workflow: pipeline(), operationIds: ["op1", "op2", "op3"] });

    expect(createBody()).not.toHaveProperty("target");
    expect(waitBody().targetOperatorIds).toEqual(["op1", "op2", "op3"]);
  });

  test("carries the picked warehouse in the create, and leaves it out when none is picked; the wait never names one", async () => {
    // The last hop of the chain: the id has travelled request → agent → delegate config → here, and the Dashboard
    // refuses a create without it while the feature is enabled (#7751).
    routeFetch(createdResponse(), completed());
    await executeWorkflowHttp(makeConfig({ computingUnitId: 3, warehouseId: 42 }), upToOp3());
    expect(createBody(0).warehouseId).toBe(42);
    // The unit has the warehouse from the plan the Dashboard handed it.
    expect("warehouseId" in waitBody(1)).toBe(false);

    routeFetch(createdResponse(), completed());
    await executeWorkflowHttp(makeConfig({ computingUnitId: 3 }), upToOp3());
    expect("warehouseId" in createBody(2)).toBe(false);
  });

  test("names the chat message it is asked in and who approved it, and leaves both out where there is none", async () => {
    routeFetch(createdResponse(), completed());
    await executeWorkflowHttp(makeConfig({ computingUnitId: 3, askedIn: { conversation: 9, seq: 4 } }), {
      ...upToOp3(),
      approverUid: 6,
    });
    expect(createBody(0)).toMatchObject({
      agent: { name: "Texera Agent", askedIn: { conversation: 9, seq: 4 } },
      approverUid: 6,
    });
    // The unit is told neither: the Dashboard records them with the execution.
    expect(Object.keys(waitBody(1))).not.toContain("agent");

    routeFetch(createdResponse(), completed());
    await executeWorkflowHttp(makeConfig({ computingUnitId: 3 }), upToOp3());
    expect(createBody(2).agent).toEqual({ name: "Texera Agent" });
    expect(Object.keys(createBody(2))).not.toContain("approverUid");
  });

  test("waits as long as the agent's settings say, for records of the size they say, where the config says nothing", async () => {
    routeFetch(createdResponse(), completed());

    await executeWorkflowHttp(makeConfig({ computingUnitId: 3 }), upToOp3());

    expect(waitBody()).toEqual({
      targetOperatorIds: ["op1", "op2", "op3"],
      timeoutSeconds: Math.ceil(DEFAULT_AGENT_SETTINGS.executionTimeoutMs / 1000),
      maxOperatorResultCharLimit: DEFAULT_AGENT_SETTINGS.maxOperatorResultCharLimit,
      maxOperatorResultCellCharLimit: DEFAULT_AGENT_SETTINGS.maxOperatorResultCellCharLimit,
    });
  });

  test("names no computing unit as unit 0, which the Dashboard refuses before any unit is asked", async () => {
    const message = "The request names no computing unit to run the workflow on.";
    routeFetch(refusedResponse(400, "Bad Request", message));

    const outcome = await executeWorkflowHttp(makeConfig(), upToOp3());

    expect(createBody().computingUnitId).toBe(0);
    expect(requestUrls()).toEqual([CREATE_URL]);
    expect(outcome.summary.state).toBe(WorkflowExecutionState.ERROR);
    expect(messagesOf(outcome)).toEqual([`Execution request failed: 400 Bad Request - ${message}`]);
    expect(outcome.executionId).toBeUndefined();
  });

  test("gives each operation's compilation error of a workflow that does not compile, the cause first, and waits for nothing", async () => {
    const compileError = (operatorId: string, message: string) => ({
      type: { name: "COMPILATION_ERROR" },
      timestamp: { seconds: 1794873600, nanos: 0 },
      message,
      details: `${message}\n\tat org.apache.texera.common.compiler.WorkflowCompiler.compile`,
      operatorId,
      workerId: "",
    });
    // Keyed with op3's first: op1's error, the cause, comes before it.
    routeFetch(
      jsonResponse(
        {
          code: 400,
          message: "The workflow does not compile: 2 operators have errors.",
          eid: 345,
          operatorErrors: {
            op3: compileError("op3", "java.lang.RuntimeException: column age does not exist"),
            op1: compileError("op1", "java.lang.RuntimeException: No file selected."),
          },
        },
        { status: 400, statusText: "Bad Request" }
      )
    );

    const outcome = await executeWorkflowHttp(makeConfig({ computingUnitId: 3 }), upToOp3());

    expect(outcome.summary.state).toBe(WorkflowExecutionState.COMPILATION_FAILED);
    expect(outcome.summary.errors.map(error => [error.type.name, error.operatorId, error.message])).toEqual([
      [WorkflowFatalErrorType.COMPILATION_ERROR, "op1", "java.lang.RuntimeException: No file selected."],
      [WorkflowFatalErrorType.COMPILATION_ERROR, "op3", "java.lang.RuntimeException: column age does not exist"],
    ]);
    // There is no execution to wait for.
    expect(requestUrls()).toEqual([CREATE_URL]);
    expect(outcome.executionId).toBeUndefined();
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
  ])("gives the words of a create refused with %d, and waits for nothing", async (status, statusText, message) => {
    routeFetch(refusedResponse(status, statusText, message));

    const outcome = await executeWorkflowHttp(makeConfig({ computingUnitId: 3 }), upToOp3());

    expect(outcome.summary.state).toBe(WorkflowExecutionState.ERROR);
    expect(messagesOf(outcome)).toEqual([`Execution request failed: ${status} ${statusText} - ${message}`]);
    expect(requestUrls()).toEqual([CREATE_URL]);
  });

  test("gives an error for a create whose answer names no execution, and waits for nothing", async () => {
    routeFetch(createdResponse({}), completed());

    const outcome = await executeWorkflowHttp(makeConfig({ computingUnitId: 3 }), upToOp3());

    expect(outcome.summary.state).toBe(WorkflowExecutionState.ERROR);
    expect(messagesOf(outcome)[0]).toContain("Invalid create-execution response");
    expect(outcome.executionId).toBeUndefined();
    expect(requestUrls()).toEqual([CREATE_URL]);
  });

  test("gives an error for a create that cannot be sent", async () => {
    fetchSpy.mockRejectedValue(new Error("network down"));

    const outcome = await executeWorkflowHttp(makeConfig({ computingUnitId: 3 }), upToOp3());

    expect(outcome.summary.state).toBe(WorkflowExecutionState.ERROR);
    expect(messagesOf(outcome)).toEqual(["network down"]);
    expect(outcome.executionId).toBeUndefined();
  });

  test("gives what the unit says when it does not wait for the execution, which it names", async () => {
    routeFetch(
      createdResponse(),
      jsonResponse({ success: false, state: "Error", operators: {}, errors: ["Execution 345 is not running here."] })
    );

    const outcome = await executeWorkflowHttp(makeConfig({ computingUnitId: 3 }), upToOp3());

    expect(outcome.summary.state).toBe(WorkflowExecutionState.ERROR);
    expect(messagesOf(outcome)).toEqual(["Execution 345 is not running here."]);
    expect(outcome.executionId).toBe(345);
    expect(requestUrls()).toEqual([CREATE_URL, WAIT_URL]);
  });

  test("gives an error for a wait that fails, and names the execution it created", async () => {
    routeFetch(createdResponse(), new Response("backend detail", { status: 500, statusText: "Server Error" }));

    const outcome = await executeWorkflowHttp(makeConfig({ computingUnitId: 3 }), upToOp3());

    expect(messagesOf(outcome)).toEqual(["Waiting for execution 345 failed: 500 Server Error - backend detail"]);
    expect(outcome.executionId).toBe(345);
  });

  test("gives an error for an answer to the wait that is not as a unit answers", async () => {
    routeFetch(
      createdResponse(),
      jsonResponse({
        success: true,
        state: "Completed",
        operators: { op3: { state: "Completed", outputTuples: 0, resultMode: "table", result: { rows: [] } } },
      })
    );

    const outcome = await executeWorkflowHttp(makeConfig({ computingUnitId: 3 }), upToOp3());

    expect(outcome.summary.state).toBe(WorkflowExecutionState.ERROR);
    expect(messagesOf(outcome)[0]).toContain("Invalid legacy sync-execution response");
    expect(outcome.executionId).toBe(345);
  });

  test("gives an error for a unit that cannot be reached once the execution is started", async () => {
    routeFetch(createdResponse(), new Error("connection refused"));

    const outcome = await executeWorkflowHttp(makeConfig({ computingUnitId: 3 }), upToOp3());

    expect(messagesOf(outcome)).toEqual(["connection refused"]);
    expect(outcome.executionId).toBe(345);
    expect(requestUrls()).toEqual([CREATE_URL, WAIT_URL]);
  });

  test("creates at the Dashboard, and waits at the unit's own endpoint where each unit has one", async () => {
    // In Kubernetes each unit is a pod of its own, reached through EXECUTION_ENDPOINT_TEMPLATE. Only the wait goes
    // there: no unit creates executions.
    const saved = env.EXECUTION_ENDPOINT_TEMPLATE;
    env.EXECUTION_ENDPOINT_TEMPLATE = "http://computing-unit-{cuid}.pool.svc:8085";
    try {
      routeFetch(createdResponse(), completed());

      await executeWorkflowHttp(makeConfig({ computingUnitId: 3 }), upToOp3());

      expect(requestUrls()).toEqual([CREATE_URL, "http://computing-unit-3.pool.svc:8085/api/execution/345/wait"]);
    } finally {
      env.EXECUTION_ENDPOINT_TEMPLATE = saved;
    }
  });
});

describe("executeWorkflowHttp - a stopped tool call", () => {
  const stop = (message: string) => Object.assign(new Error(message), { name: "AbortError" });

  test("throws a stop that ends the create", async () => {
    fetchSpy.mockRejectedValue(stop("aborted"));

    await expect(
      executeWorkflowHttp(makeConfig(), upToOp3(), { abortSignal: new AbortController().signal })
    ).rejects.toThrow("aborted");
  });

  test("throws a stop that ends the wait, and leaves the execution to its unit", async () => {
    routeFetch(createdResponse(), stop("aborted during the wait"));

    await expect(
      executeWorkflowHttp(makeConfig(), upToOp3(), { abortSignal: new AbortController().signal })
    ).rejects.toThrow("aborted during the wait");
    expect(requestUrls()).toEqual([CREATE_URL, WAIT_URL]);
  });

  test("does not wait for an execution once the tool call has been stopped", async () => {
    const controller = new AbortController();
    fetchSpy.mockImplementation(async () => {
      // The stop arrives as the Dashboard answers the create: too late to end that request, or the start of the
      // execution it made.
      controller.abort();
      return createdResponse();
    });

    await expect(
      executeWorkflowHttp(makeConfig({ computingUnitId: 3 }), upToOp3(), { abortSignal: controller.signal })
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(requestUrls()).toEqual([CREATE_URL]);
  });
});

describe("getWorkflowMutex", () => {
  test("gives a workflow's executions their turns in the order they asked, and another workflow's at once", async () => {
    const turns: string[] = [];
    const mutex = getWorkflowMutex(901);
    expect(getWorkflowMutex(901)).toBe(mutex);

    const releaseFirst = await mutex.acquire();
    const second = mutex.acquire().then(release => (turns.push("second"), release));
    const third = mutex.acquire().then(release => (turns.push("third"), release));
    // Another workflow's turn does not wait for this one's.
    const releaseOther = await getWorkflowMutex(902).acquire();
    turns.push("other workflow");
    await Bun.sleep(0);
    expect(turns).toEqual(["other workflow"]);

    releaseFirst();
    (await second)();
    (await third)();
    releaseOther();
    expect(turns).toEqual(["other workflow", "second", "third"]);
  });
});
