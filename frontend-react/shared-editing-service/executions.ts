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

// An execution of a workflow as the Texera API tells it (Execution in api/catalog/kinds/execution.tsp), from what the
// Dashboard Service recorded of it, where it stands, what its operators did, failed with and warned of, and from the
// results it kept, which the result service reads. The names of its operations are those they have on the workflow now.

import type { Execution, ExecutionOperator, ExecutionResult, ExecutionState } from "@/lib/contract/gen/types.gen";
import { nameOf } from "@/lib/workflow/diff";
import { upstreamFirst } from "@/lib/workflow/graph";
import { resultIdOf, type ResultNode, resultsOf, type WorkflowContent } from "@/lib/workflow/model";
import type { Backend, ExecutionEntry, KeptResult, LoggedError, StatisticsSample } from "./backend";
import { Refusal } from "./http";
import { columnsOf, isChart } from "./workflow-graph";

/** How many of its result's first rows an execution is told with. */
export const firstRows = 20;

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
  7: "waiting",
};
export const stateOf = (status: number): ExecutionState => states[status] ?? "initializing";

/** Whether an execution has its unit's place for the workflow, which one that waits for a person has not taken yet. */
export const isUnderWay = (state: ExecutionState): boolean =>
  state === "initializing" || state === "running" || state === "paused";

const hasEnded = (state: ExecutionState): boolean => state !== "waiting" && !isUnderWay(state);

/** The result a request names: by its id on the workflow, or by the operation that makes it, for its first. */
export function resultNamed(content: WorkflowContent, name: string): ResultNode | undefined {
  const maker = content.operations.find(operation => operation.id === name);
  return maker ? resultsOf(content, maker).at(0) : content.results.find(result => result.id === name);
}

/**
 * An execution of a workflow as it stands.
 *
 * @param content  the workflow as its room holds it now
 * @param problems what is wrong with each operator of a workflow that does not compile, by the operator's id
 */
export async function executionOf(
  workflowId: number,
  entry: ExecutionEntry,
  content: WorkflowContent,
  backend: Backend,
  token: string,
  problems: Record<string, string> = {}
): Promise<Execution> {
  const state = stateOf(entry.status);
  const { target } = entry;
  const [operators, result] = await Promise.all([
    state === "waiting" ? [] : operatorsOf(workflowId, entry, content, backend, token, problems),
    // Someone who may not read what the execution kept is told of the execution without it.
    target !== null && state === "completed"
      ? resultPage(entry.eId, target, content, 1, firstRows, backend, token).catch(() => undefined)
      : undefined,
  ]);
  return {
    eid: entry.eId,
    workflow: workflowId,
    state,
    ...(hasEnded(state) && state !== "completed" && entry.reason && { error: entry.reason }),
    startedAt: new Date(entry.startingTime).toISOString(),
    ...(hasEnded(state) && entry.completionTime !== null && { endedAt: new Date(entry.completionTime).toISOString() }),
    startedBy: entry.userName,
    ...(entry.agent !== null && { agent: entry.agent }),
    ...(entry.cuId !== null && { computingUnit: entry.cuId }),
    ...(target !== null && { target }),
    operators,
    ...(result && { result }),
  };
}

/** An operator's error as it is told: with the traceback of Python code, which says the line it was raised at. */
function saidOf({ message, details = "" }: LoggedError): string {
  const traceback = details.trimEnd();
  return traceback.endsWith(message) ? traceback : message;
}

/**
 * What each operator of an execution did, in the order the rows go through them. What was not recorded, or what this
 * user may not read, is left out: where the execution stands is told all the same.
 */
async function operatorsOf(
  workflowId: number,
  { eId, status }: ExecutionEntry,
  content: WorkflowContent,
  backend: Backend,
  token: string,
  problems: Record<string, string>
): Promise<ExecutionOperator[]> {
  const state = stateOf(status);
  const [samples, errors, messages] = await Promise.all([
    backend.statistics(workflowId, eId, token).catch(() => []),
    state === "failed" ? backend.errors(eId, token).catch(() => []) : [],
    backend.console(eId, token).catch(() => []),
  ]);
  const last = new Map<string, StatisticsSample>();
  for (const sample of samples.toSorted((one, other) => one.timestamp - other.timestamp)) {
    last.set(sample.operatorId, sample);
  }
  const failedWith = new Map(Object.entries(problems));
  for (const error of errors) {
    if (error.operatorId && !failedWith.has(error.operatorId)) failedWith.set(error.operatorId, saidOf(error));
  }
  const names = new Map(content.operations.map(operation => [operation.id, nameOf(operation)]));
  const operators = [...new Set([...last.keys(), ...failedWith.keys()])].map((operatorId): ExecutionOperator => {
    const sample = last.get(operatorId);
    const error = failedWith.get(operatorId);
    const warnings = messages.flatMap(message =>
      message.operatorId === operatorId && message.title.startsWith(warningMark)
        ? message.title.slice(warningMark.length)
        : []
    );
    return {
      operatorId,
      // An operation that is no longer on the workflow goes by its id.
      name: names.get(operatorId) ?? operatorId,
      state: error === undefined ? operatorState(state, sample) : "failed",
      inputRows: sample?.inputTupleCount ?? 0,
      outputRows: sample?.outputTupleCount ?? 0,
      ...(error !== undefined && { error }),
      // Each worker of an operator says the same.
      ...(warnings.length > 0 && { warnings: [...new Set(warnings)] }),
    };
  });
  // Those that are no longer on the canvas come after the others.
  const flow = upstreamFirst(content);
  const place = (operatorId: string) => (flow.includes(operatorId) ? flow.indexOf(operatorId) : flow.length);
  return operators.toSorted((one, other) => place(one.operatorId) - place(other.operatorId));
}

/** How the engine starts the title of a console message that warns. */
const warningMark = "WARNING: ";

/**
 * Where an operator of an execution stands. The engine's last word on it can be older than its last word on the
 * execution: in one that completed it has completed too, and in one that ended otherwise it was stopped.
 */
function operatorState(execution: ExecutionState, sample: StatisticsSample | undefined): ExecutionState {
  if (execution === "completed") return execution;
  const state = stateOf(sample?.status ?? -1);
  return hasEnded(execution) && isUnderWay(state) ? "killed" : state;
}

/**
 * One page of a result an execution kept, by the result's name in a request (resultNamed). A chart is a page of HTML in
 * one cell, as large as what it draws, and is for a person to look at: of one, only why it could not be drawn is told.
 */
export async function resultPage(
  executionId: number,
  name: string,
  content: WorkflowContent,
  page: number,
  rows: number,
  backend: Backend,
  token: string
): Promise<ExecutionResult> {
  const kept = await keptResult(executionId, name, content, backend, token);
  const result = idOf(kept);
  if (isChart(kept)) {
    const notDrawn = await whyNotDrawn(executionId, kept, backend, token);
    return { result, columns: [], totalRows: 0, chart: true, ...(notDrawn !== undefined && { notDrawn }), rows: [] };
  }
  const { table, schema, rowCount } = await backend.resultPage(executionId, kept, page, rows, token);
  return { result, columns: columnsOf(schema), totalRows: rowCount, rows: table };
}

/** The id a result an execution keeps has on its workflow. */
const idOf = ({ operatorId, portIndex }: KeptResult) => resultIdOf(operatorId, `output-${portIndex}`);

/** What an execution kept of a result: the operation that makes it may be gone from the workflow since. */
async function keptResult(
  executionId: number,
  name: string,
  content: WorkflowContent,
  backend: Backend,
  token: string
): Promise<KeptResult> {
  const id = resultNamed(content, name)?.id ?? name;
  const kept = (await backend.results(executionId, token)).find(each => idOf(each) === id);
  if (!kept) throw new Refusal(404, `Execution ${executionId} keeps no result ${name}.`);
  return kept;
}

/**
 * Why a chart could not be drawn, if it could not: its page is then a short one that says so under a title such as "Bar
 * chart is not available." (render_error in the operators' Python).
 */
async function whyNotDrawn(
  executionId: number,
  chart: KeptResult,
  backend: Backend,
  token: string
): Promise<string | undefined> {
  const first = await backend.resultPage(executionId, chart, 1, 1, token);
  // The page an operator left last is the chart.
  const { table } = first.rowCount > 1 ? await backend.resultPage(executionId, chart, first.rowCount, 1, token) : first;
  const html = table.at(-1)?.["html-content"];
  if (typeof html !== "string" || html.length > 2000 || !/<h1>[^<]*not available[^<]*<\/h1>/i.test(html)) {
    return undefined;
  }
  return html
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** The execution of a workflow with an id: under another workflow it is not found. */
export async function entryOf(
  workflowId: number,
  executionId: number,
  backend: Backend,
  token: string
): Promise<ExecutionEntry> {
  const entry = (await backend.executions(workflowId, token)).find(each => each.eId === executionId);
  if (!entry) throw new Refusal(404, `Workflow ${workflowId} has no execution ${executionId}.`);
  return entry;
}
