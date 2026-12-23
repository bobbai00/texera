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

// The executions of a workflow, for whoever is not at its canvas, as the user whose token they present: the work
// behind the Executions routes of the Texera API (api/catalog/kinds/execution.tsp). This is how an agent executes a
// workflow and learns how it went.
//
//   POST /rooms/<workflow id>/executions                          ExecuteWorkflow -> Execution
//   GET  /rooms/<workflow id>/executions/<eid>                    ?waitSeconds -> Execution
//   GET  /rooms/<workflow id>/executions/<eid>/results/<result>   ?page&limit -> ExecutionResult
//
// The work is this service's because it holds the workflow as it stands, saved or not: what is executed is what the
// room holds, sent as an execution from the canvas sends it, and the compiler makes its plan. The Dashboard Service
// creates the execution, records how it goes and says where it stands, and the result service reads what it kept: no
// computing unit is asked here. One that an agent asks for in manual mode waits there until a person approves it.
//
// An execution takes as long as its workflow does, and a request does not. So a request waits a short while for the
// execution to end, and answers with the execution as it stands by then (executions.ts). Nothing is told to whoever
// asked afterwards: they read it again. Those in the workflow's room are told that there is a new execution.

import type { ExecuteWorkflow, Execution, ExecutionResult } from "@/lib/contract/gen/types.gen";
import { readContent } from "@/lib/workflow/document";
import { upstreamFirst } from "@/lib/workflow/graph";
import type { RoomNotice } from "@/lib/workflow/shared-editing";
import type { Backend } from "./backend";
import { entryOf, executionOf, firstRows, isUnderWay, resultNamed, resultPage, stateOf } from "./executions";
import { type ApiContext, type ApiRequest, jsonOf, type OpenedWorkflow, openWorkflow, Refusal, within } from "./http";

const route = /^\/rooms\/(\d+)\/executions(?:\/(\d+)(?:\/results\/([^/]+))?)?\/?$/;

/** The longest a request waits for an execution: under the minute after which an agent's client gives a call up. */
const longestWaitSeconds = 50;
/** How long executing waits where the request does not say. */
const usualWaitSeconds = 30;
const mostRows = 200;

/** Whether a request is one for a workflow's executions. */
export function isExecutionRequest(path: string): boolean {
  return route.test(path);
}

/** Answers a request for a workflow's executions. */
export async function answerExecutionRequest(
  request: ApiRequest,
  context: ApiContext
): Promise<Execution | ExecutionResult> {
  const [, rid, eid, result] = route.exec(request.path) ?? [];
  if (request.method !== (eid === undefined ? "POST" : "GET")) {
    throw new Refusal(405, `${request.method} is not done here.`);
  }
  // What an execution asks beyond opening the workflow, such as the use of its unit, the backend checks when it is asked.
  const opened = await openWorkflow(request, context, Number(rid));
  if (eid === undefined) return execute(request, opened, context);

  const { workflowId, room, token } = opened;
  const { instance, backend } = context;
  const executionId = Number(eid);
  const asked = new URLSearchParams(request.query);
  await entryOf(workflowId, executionId, backend, token);
  if (result !== undefined) {
    const page = wholeOf("page", asked.get("page"), 1, 1, Number.MAX_SAFE_INTEGER);
    const rows = wholeOf("limit", asked.get("limit"), firstRows, 1, mostRows);
    const content = await within(instance, room, token, readContent);
    return resultPage(executionId, decodeURIComponent(result), content, page, rows, backend, token);
  }
  const wait = wholeOf("waitSeconds", asked.get("waitSeconds"), 0, 0, longestWaitSeconds);
  await settled(executionId, wait, token, context);
  const content = await within(instance, room, token, readContent);
  return executionOf(workflowId, await entryOf(workflowId, executionId, backend, token), content, backend, token);
}

async function execute(
  { agent, body }: ApiRequest,
  { workflowId, room, token }: OpenedWorkflow,
  context: ApiContext
): Promise<Execution> {
  const { instance, backend } = context;
  const { computingUnit, result, waitSeconds } = (jsonOf(body) ?? {}) as Partial<ExecuteWorkflow>;
  if (computingUnit === undefined || !Number.isInteger(computingUnit)) {
    throw new Refusal(400, "A computing unit is needed, by its rid.");
  }
  const wait = wholeOf("waitSeconds", waitSeconds, usualWaitSeconds, 0, longestWaitSeconds);
  const content = await within(instance, room, token, readContent);
  const told = async (executionId: number, problems?: Record<string, string>) =>
    executionOf(workflowId, await entryOf(workflowId, executionId, backend, token), content, backend, token, problems);

  // While an execution of the workflow is under way no second one starts: a unit has one place for a workflow, and
  // gives it to the newer execution, which would end the one someone is waiting for. Whoever asks is told of the one
  // under way, as after an answer that never reached them.
  const underWay = (await backend.executions(workflowId, token))
    .filter(({ status }) => isUnderWay(stateOf(status)))
    .toSorted((one, other) => other.eId - one.eId)
    .at(0);
  if (underWay) {
    await settled(underWay.eId, wait, token, context);
    return told(underWay.eId);
  }

  const target = result === undefined ? undefined : resultNamed(content, result);
  if (result !== undefined && !target) throw new Refusal(404, `The workflow has no result ${result}.`);
  if (upstreamFirst(content, target?.operation).length === 0) {
    throw new Refusal(400, "The workflow has no operation to execute.");
  }
  const warehouseId = await usualWarehouse(token, backend);
  const created = await backend.execute(
    {
      wid: workflowId,
      executionName: "",
      workflow: content,
      ...(target && { target: target.id }),
      emailNotificationEnabled: false,
      computingUnitId: computingUnit,
      // Where the deployment has no warehouses none is named: the backend refuses one there.
      ...(warehouseId !== undefined && { warehouseId }),
      ...(agent && {
        agent: {
          name: agent.name,
          awaitsApproval: agent.mode === "manual",
          ...(agent.askedIn && { askedIn: agent.askedIn }),
        },
      }),
    },
    token
  );
  const notice: RoomNotice = { execution: created.eid };
  instance.documents.get(room)?.broadcastStateless(JSON.stringify(notice));
  // An execution of a workflow that does not compile has ended as it was created: there is nothing to wait for.
  if (created.operatorErrors === undefined) await settled(created.eid, wait, token, context);
  return told(created.eid, created.operatorErrors);
}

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
 * Waits, for so many seconds at most, until an execution stands still: until it has ended, or is paused, which only
 * the person who resumes it ends. One that waits for a person's approval is waited for too.
 */
async function settled(
  executionId: number,
  seconds: number,
  token: string,
  { backend, askAgainMs }: ApiContext
): Promise<void> {
  const until = Date.now() + seconds * 1000;
  while (Date.now() < until) {
    const state = stateOf((await backend.executionState(executionId, token)).status);
    if (state !== "waiting" && state !== "initializing" && state !== "running") return;
    await new Promise(resolve => setTimeout(resolve, Math.min(askAgainMs, Math.max(0, until - Date.now()))));
  }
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
