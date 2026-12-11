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

// The executions of a workflow, for someone who is not at its canvas, as the user whose token they present: the
// work behind the Executions routes of the Texera API (api/catalog/kinds/execution.tsp). This is how an agent that
// has Texera's tools over MCP executes a workflow and learns how it went.
//
//   POST /rooms/<workflow id>/executions                    { computingUnit, waitSeconds? } -> Execution
//   GET  /rooms/<workflow id>/executions/<eid>              ?waitSeconds -> Execution
//   GET  /rooms/<workflow id>/executions/<eid>/operators/<operator id>/result    ?page&limit -> ExecutionResult
//
// The Resource Catalog Service is where those routes come in: it checks the caller and hands each request here,
// inside the deployment, in the contract's shapes. The gateway sends nothing here but the rooms' sockets. Like the
// rooms' own API beside it (room-api.ts), this one cannot tell who is calling, so it opens the workflow as the
// user whose token the request carries, whoever handed it over.
//
// The work is this service's because it holds the workflow as it stands, saved or not: what is executed is what the
// room holds, made into a plan as the app's own Run makes it. The Dashboard Service creates the execution, records
// how it goes and says where it stands, and the result service reads what it kept: no computing unit is asked here.
//
// An execution takes as long as its workflow does, and a request does not. So a request waits a short while for the
// execution to end, and answers with the execution as it stands by then. Nothing is told to whoever asked afterwards:
// they read it again.

import type { Hocuspocus } from "@hocuspocus/server";
import type {
  Error as ApiError,
  ExecuteWorkflow,
  Execution,
  ExecutionOperator,
  ExecutionResult,
  ExecutionState,
} from "./gen/types.gen";
import { nameOf } from "@/lib/workflow/diff";
import { readContent } from "@/lib/workflow/document";
import type { WorkflowContent } from "@/lib/workflow/model";
import { logicalPlan, upstreamFirst } from "@/lib/workflow/plan";
import { roomName } from "@/lib/workflow/shared-editing";
import { type Backend, BackendError, type StatisticsSample } from "./backend";
import { type ApiAnswer, type ApiRequest, jsonOf, Refusal, tokenOf, within } from "./http";

const route = /^\/rooms\/(\d+)\/executions(?:\/(\d+)(?:\/operators\/([^/]+)\/result)?)?\/?$/;

/** The longest a request waits for an execution: under the minute after which an agent's client gives a call up. */
const longestWaitSeconds = 50;
/** How long executing waits where the request does not say. */
const usualWaitSeconds = 30;
const usualRows = 20;
const mostRows = 200;

export interface ExecutionApiOptions {
  /** How often the backend is asked where an execution stands while a request waits for it. */
  askAgainMs?: number;
}

/** Whether a request is one for a workflow's executions. */
export function isExecutionRequest(path: string): boolean {
  return route.test(path);
}

/** The words of the Texera API for a refusal, by its status (ErrorMapper.scala in the Resource Catalog Service). */
const codes: Record<number, string> = {
  400: "bad_request",
  401: "unauthorized",
  403: "forbidden",
  404: "not_found",
  405: "not_allowed",
  409: "conflict",
};

/** How the Texera API says that a request was not done: a word for code to read, and why, for a person. */
export function executionRefusal(error: unknown): ApiAnswer {
  const refusal = (status: number, message: string): ApiAnswer => ({
    status,
    body: { code: codes[status] ?? (status >= 500 ? "failed" : "refused"), message } satisfies ApiError,
  });
  if (error instanceof Refusal) return refusal(error.status, error.message);
  if (error instanceof BackendError) return refusal(error.status, error.said ?? error.message);
  console.error("A request about an execution failed.", error);
  return refusal(500, "The request could not be answered.");
}

/** Answers a request for a workflow's executions. */
export async function answerExecutionRequest(
  request: ApiRequest,
  instance: Hocuspocus,
  backend: Backend,
  { askAgainMs = 1000 }: ExecutionApiOptions = {}
): Promise<ApiAnswer> {
  try {
    const [, rid, eid, operatorId] = route.exec(request.path) ?? [];
    if (rid === undefined) throw new Refusal(404, "There is nothing at this address.");
    const token = tokenOf(request);
    const workflowId = Number(rid);
    const asked = new URLSearchParams(request.query);
    // Opening the workflow as this user is the check, as at the room's door: the backend refuses someone who may not
    // see it. What an execution asks beyond that, such as the use of its unit, the backend checks when it is asked.
    await backend.open(workflowId, token);

    if (eid === undefined) {
      if (request.method !== "POST") throw new Refusal(405, `${request.method} is not done here.`);
      const { computingUnit, waitSeconds } = (jsonOf(request.body) ?? {}) as Partial<ExecuteWorkflow>;
      if (!Number.isInteger(computingUnit)) throw new Refusal(400, "A computing unit is needed, by its rid.");
      const wait = wholeOf("waitSeconds", waitSeconds, usualWaitSeconds, 0, longestWaitSeconds);
      const content = await within(instance, roomName(workflowId), token, readContent);
      // While an execution of the workflow is under way no second one starts: a unit has one place for a workflow, and
      // gives it to the newer execution, which would end the one someone is waiting for. Whoever asks is told of the
      // one under way, as after an answer that never reached them.
      const underWay = (await backend.executions(workflowId, token))
        .filter(({ status }) => isUnderWay(stateOf(status)))
        .toSorted((one, other) => other.eId - one.eId)
        .at(0);
      if (underWay) {
        await settled(underWay.eId, wait, token, backend, askAgainMs);
        return ok(await executionOf(workflowId, underWay.eId, content, token, backend));
      }
      const plan = logicalPlan(content);
      if (plan.operators.length === 0) throw new Refusal(400, "The workflow has no operator to execute.");
      const warehouseId = await usualWarehouse(token, backend);
      const created = await backend.execute(
        {
          wid: workflowId,
          executionName: "",
          engineVersion: "",
          logicalPlan: plan,
          workflowSettings: content.settings,
          emailNotificationEnabled: false,
          computingUnitId: computingUnit as number,
          // Where the deployment has no warehouses none is named: the backend refuses one there.
          ...(warehouseId !== undefined && { warehouseId }),
        },
        token
      );
      // An execution of a workflow that does not compile has ended as it was created: there is nothing to wait for.
      if (created.operatorErrors === undefined) await settled(created.eid, wait, token, backend, askAgainMs);
      return ok(await executionOf(workflowId, created.eid, content, token, backend, created.operatorErrors));
    }

    if (request.method !== "GET") throw new Refusal(405, `${request.method} is not done here.`);
    const executionId = Number(eid);
    // An execution is read under its own workflow only: under another it is not found.
    if (!(await backend.executions(workflowId, token)).some(each => each.eId === executionId)) {
      throw new Refusal(404, `Workflow ${workflowId} has no execution ${executionId}.`);
    }

    if (operatorId === undefined) {
      const wait = wholeOf("waitSeconds", asked.get("waitSeconds"), 0, 0, longestWaitSeconds);
      await settled(executionId, wait, token, backend, askAgainMs);
      const content = await within(instance, roomName(workflowId), token, readContent);
      return ok(await executionOf(workflowId, executionId, content, token, backend));
    }

    const operator = decodeURIComponent(operatorId);
    const page = wholeOf("page", asked.get("page"), 1, 1, Number.MAX_SAFE_INTEGER);
    const rows = wholeOf("limit", asked.get("limit"), usualRows, 1, mostRows);
    const kept = (await backend.results(executionId, token)).find(
      each => each.operatorId === operator && each.portIndex === 0
    );
    if (!kept) throw new Refusal(404, `Execution ${executionId} keeps no result of operator ${operator}.`);
    // A visualization is a page of HTML in one cell, as large as its chart: it is for a person to look at.
    if (kept.outputMode === "SINGLE_SNAPSHOT") {
      throw new Refusal(409, "This result is a visualization: it is looked at in Texera, and has no rows to read.");
    }
    const { table, schema, rowCount } = await backend.resultPage(executionId, operator, page, rows, token);
    return ok({
      columns: schema.map(({ attributeName, attributeType }) => ({ name: attributeName, type: attributeType })),
      rows: table,
      totalRows: rowCount,
    } satisfies ExecutionResult);
  } catch (error) {
    return executionRefusal(error);
  }
}

const ok = (body: Execution | ExecutionResult): ApiAnswer => ({ status: 200, body });

/**
 * The warehouse an execution keeps its results in: the first of the user's, as the app's own Run takes it where the
 * user chose none, and none on a deployment that keeps results in no warehouse. A request names none (see
 * api/catalog/kinds/execution.tsp).
 */
async function usualWarehouse(token: string, backend: Backend): Promise<number | undefined> {
  const { enabled, warehouses } = await backend.warehouses(token);
  if (!enabled) return undefined;
  const first = warehouses.at(0);
  if (!first) {
    throw new Refusal(
      409,
      "An execution keeps its results in a warehouse of yours, and you have none: make one first."
    );
  }
  return first.whid;
}

/**
 * The states by the backend's codes for them (WorkflowExecutionStatus.scala). An execution that is created and that
 * no unit has started yet (6) is initializing, and so is one whose state could not be read (-1, or any other code):
 * it has not said where it stands.
 */
const states: Record<number, ExecutionState> = {
  0: "initializing",
  1: "running",
  2: "paused",
  3: "completed",
  4: "failed",
  5: "killed",
};
const stateOf = (status: number): ExecutionState => states[status] ?? "initializing";

const isUnderWay = (state: ExecutionState) => state === "initializing" || state === "running" || state === "paused";

/**
 * Waits, for so many seconds at most, until an execution stands still: until it has ended, or is paused, which only
 * the person who resumes it ends.
 */
async function settled(
  executionId: number,
  seconds: number,
  token: string,
  backend: Backend,
  askAgainMs: number
): Promise<void> {
  const until = Date.now() + seconds * 1000;
  while (Date.now() < until) {
    const state = stateOf((await backend.executionState(executionId, token)).status);
    if (state !== "initializing" && state !== "running") return;
    await new Promise(resolve => setTimeout(resolve, Math.min(askAgainMs, Math.max(0, until - Date.now()))));
  }
}

/**
 * An execution of a workflow as it stands, as the Texera API tells it.
 *
 * @param content  the workflow as its room holds it now, for the names of the operators
 * @param problems what is wrong with each operator of a workflow that does not compile, by the operator's id
 */
async function executionOf(
  workflowId: number,
  executionId: number,
  content: WorkflowContent,
  token: string,
  backend: Backend,
  problems: Record<string, string> = {}
): Promise<Execution> {
  const entry = (await backend.executions(workflowId, token)).find(each => each.eId === executionId);
  if (!entry) throw new Refusal(404, `Workflow ${workflowId} has no execution ${executionId}.`);
  const state = stateOf(entry.status);
  const names = new Map(content.operators.map(operator => [operator.operatorID, nameOf(operator)]));
  // An operator that is no longer on the canvas goes by its id.
  const named = (operatorId: string) => names.get(operatorId) ?? operatorId;
  // An execution that made no statistics has none to read, which the backend answers as an error.
  const samples = await backend.statistics(workflowId, executionId, token).catch(() => [] as StatisticsSample[]);
  const last = new Map<string, StatisticsSample>();
  for (const sample of samples.toSorted((one, other) => one.timestamp - other.timestamp)) {
    last.set(sample.operatorId, sample);
  }
  const operators: ExecutionOperator[] = [...last.values()].map(sample => ({
    operatorId: sample.operatorId,
    name: named(sample.operatorId),
    // Once an execution has completed, so has each of its operators: the engine's last word on an operator can be
    // older than its last word on the execution.
    state: state === "completed" ? state : stateOf(sample.status ?? -1),
    inputRows: sample.inputTupleCount,
    outputRows: sample.outputTupleCount,
  }));
  for (const [operatorId, error] of Object.entries(problems)) {
    operators.push({ operatorId, name: named(operatorId), state: "failed", inputRows: 0, outputRows: 0, error });
  }
  // The operators come as the rows go through them, and those that are no longer on the canvas after the others.
  const flow = upstreamFirst(logicalPlan(content));
  const place = (operatorId: string) => (flow.includes(operatorId) ? flow.indexOf(operatorId) : flow.length);
  const ended = !isUnderWay(state);
  return {
    eid: executionId,
    workflow: workflowId,
    state,
    ...(ended && state !== "completed" && entry.reason && { error: entry.reason }),
    startedAt: new Date(entry.startingTime).toISOString(),
    ...(ended && entry.completionTime !== null && { endedAt: new Date(entry.completionTime).toISOString() }),
    startedBy: entry.userName,
    ...(entry.cuId !== null && { computingUnit: entry.cuId }),
    operators: operators.toSorted((one, other) => place(one.operatorId) - place(other.operatorId)),
  };
}

/** A whole number that a request gives, within its bounds, or the usual one where the request gives none. */
function wholeOf(name: string, asked: unknown, usual: number, least: number, most: number): number {
  if (asked === undefined || asked === null) return usual;
  const value = typeof asked === "string" && asked.trim() !== "" ? Number(asked) : asked;
  if (typeof value !== "number" || !Number.isInteger(value) || value < least || value > most) {
    const bounds = most === Number.MAX_SAFE_INTEGER ? `${least} or more` : `from ${least} to ${most}`;
    throw new Refusal(400, `${name} is a whole number, ${bounds}.`);
  }
  return value;
}
