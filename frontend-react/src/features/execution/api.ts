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

// The calls the app makes about executions: the user's warehouses, and past executions
// (WorkflowExecutionsResource.scala). Executing a workflow on a unit, which the Dashboard service starts and the
// unit's socket follows, is lib/execution/client.ts; the units themselves are resources (components/resource/api.ts).

import { queryOptions } from "@tanstack/react-query";
import { api, ApiError } from "@/lib/api-client";
import type { ExecutionStateAnswer } from "@/lib/execution/protocol";
import type { WorkflowContent } from "@/lib/workflow/model";

/** A warehouse: where an execution keeps its results, on a deployment that gives each user their own. */
export interface Warehouse {
  id: number;
  name: string;
}

/**
 * The user's warehouses, and whether the deployment keeps each execution's results in one, which it then requires.
 * A deployment without warehouses has none, and its executions name none.
 */
export interface Warehouses {
  required: boolean;
  warehouses: Warehouse[];
}

export function warehouseListQuery() {
  return queryOptions({
    queryKey: ["warehouses"],
    queryFn: async (): Promise<Warehouses> => {
      const { enabled, warehouses } = await api<{ enabled: boolean; warehouses: { whid: number; name: string }[] }>(
        "/warehouse/status"
      );
      return { required: enabled, warehouses: enabled ? warehouses.map(({ whid, name }) => ({ id: whid, name })) : [] };
    },
  });
}

/**
 * How an execution ended, or where it stands, as its history keeps it. One that is "Waiting" was asked for by an agent
 * and waits for a person to approve it. One that is "Created" was created by the Dashboard service and not started by
 * any unit yet, and may never be.
 */
export type PastExecutionStatus =
  "Waiting" | "Created" | "Initializing" | "Running" | "Paused" | "Completed" | "Failed" | "Killed" | "Unknown";

/** An execution of a workflow, as its history keeps it. */
export interface PastExecution {
  id: number;
  /** The version of the workflow that was newest when it started. */
  versionId: number;
  unitId: number | null;
  name: string;
  /** Who started it, and their id. An agent starts one as the person it works for. */
  by: string;
  userId: number;
  /** The agent that asked for it, when one did. */
  agent?: string;
  /** The chat in which it was asked for, when the agent answered a message of one. */
  chatId?: number;
  /** The result it executes up to, by its id on the workflow: without one it executes the whole workflow. */
  target?: string;
  /** Who approved it, when the agent had to ask. */
  approvedBy?: string;
  status: PastExecutionStatus;
  /** Why it is in its status, when the service says, such as "unit lost" or "replaced by execution 12". */
  reason?: string;
  /** In epoch milliseconds. */
  startedAt: number;
  /** When it ended; while it is open, when it took the status it has, or else when it was created. */
  updatedAt: number;
  bookmarked: boolean;
}

/**
 * The codes of where an execution stands (WorkflowExecutionStatus.scala): -1 is a state that could not be read, or
 * that has no code of its own, such as pausing. Any other code is unknown too.
 */
const statuses: Record<number, PastExecutionStatus> = {
  7: "Waiting",
  6: "Created",
  0: "Initializing",
  1: "Running",
  2: "Paused",
  3: "Completed",
  4: "Failed",
  5: "Killed",
  [-1]: "Unknown",
};

/** An execution as the server lists it (WorkflowExecutionEntry), with the fields the app reads. */
interface PastExecutionAnswer {
  eId: number;
  vId: number;
  cuId: number | null;
  uId: number;
  userName: string;
  agent: string | null;
  cId: number | null;
  target: string | null;
  approvedBy: string | null;
  status: number;
  /** Null when there is none, and for someone who may not read what the execution recorded. */
  reason: string | null;
  startingTime: number;
  completionTime: number;
  bookmarked: boolean;
  name: string;
}

/** The key of a workflow's executions, under which each one's statistics are kept too. */
export const executionsKey = (workflowId: number) => ["executions", workflowId] as const;

/** Where an ended execution stands: its history holds one of these once the Dashboard service has closed it. */
const endings: ReadonlySet<PastExecutionStatus> = new Set(["Completed", "Failed", "Killed"]);

/** Whether an execution has started, or is about to, and has not ended. One that waits to be approved has not. */
export const isUnderWay = ({ status }: PastExecution) => !endings.has(status) && status !== "Waiting";

/** How often a workflow's executions are asked for again while one of them has not ended. */
export const openExecutionPollMs = 2_000;

/**
 * How often to ask again for a workflow's executions, as they were last answered: while one of them has not ended,
 * every so often, since such an execution changes with no word to this page. Its unit records each change of its
 * state, which can land a moment after the unit's socket has said so, and the Dashboard service closes one that no
 * unit holds any longer.
 */
export function historyRefetchInterval(executions: PastExecution[] | undefined): number | false {
  return executions?.some(({ status }) => !endings.has(status)) ? openExecutionPollMs : false;
}

/** A workflow's executions, newest first. Someone who may not see the workflow is told of none. */
export function executionHistoryQuery(workflowId: number) {
  return queryOptions({
    queryKey: executionsKey(workflowId),
    refetchInterval: query => historyRefetchInterval(query.state.data),
    queryFn: async (): Promise<PastExecution[]> =>
      (await api<PastExecutionAnswer[]>(`/executions/${workflowId}`)).map(answer => ({
        id: answer.eId,
        versionId: answer.vId,
        unitId: answer.cuId,
        name: answer.name,
        by: answer.userName,
        userId: answer.uId,
        agent: answer.agent ?? undefined,
        chatId: answer.cId ?? undefined,
        target: answer.target ?? undefined,
        approvedBy: answer.approvedBy ?? undefined,
        status: statuses[answer.status] ?? "Unknown",
        reason: answer.reason || undefined,
        startedAt: answer.startingTime,
        updatedAt: answer.completionTime,
        bookmarked: answer.bookmarked,
      })),
  });
}

/**
 * Approves an execution that waits for it, which starts it, or declines it, which ends it. That is up to the person it
 * was asked for and to whoever may change the workflow.
 */
export function decideExecution(executionId: number, approved: boolean): Promise<void> {
  return api(`/executions/${executionId}/approval`, { method: "POST", json: { approved }, responseType: "void" });
}

export function renameExecution(workflowId: number, executionId: number, name: string): Promise<void> {
  return api("/executions/update_execution_name", {
    method: "POST",
    json: { wid: workflowId, eId: executionId, executionName: name },
    responseType: "void",
  });
}

/** Bookmarks an execution, or takes its bookmark away. */
export function bookmarkExecution(workflowId: number, executionId: number, bookmarked: boolean): Promise<void> {
  return api("/executions/set_execution_bookmarks", {
    method: "PUT",
    // The server reads isBookmarked as what the execution was before, and makes it the other.
    json: { wid: workflowId, eIds: [executionId], isBookmarked: !bookmarked },
    responseType: "void",
  });
}

/** Deletes an execution from the history, with its results and statistics. */
export function deleteExecution(workflowId: number, executionId: number): Promise<void> {
  return api("/executions/delete_executions", {
    method: "PUT",
    json: { wid: workflowId, eIds: [executionId] },
    responseType: "void",
  });
}

/** What one operator did in an execution. */
export interface OperatorStatistics {
  operatorId: string;
  inputRows: number;
  outputRows: number;
  /** The time its workers spent on data, in milliseconds. */
  processingMs: number;
  workers: number;
  /** How many rows it had put out by each moment it was sampled, in epoch milliseconds. */
  samples: { at: number; rows: number }[];
  /**
   * Where it stood when it was last sampled, in the words of an execution's status: one that had not started yet
   * reads "Initializing", as the service gives both the one code.
   */
  status: PastExecutionStatus;
}

/**
 * A sample of an operator's running totals (WorkflowRuntimeStatistics). Times are in nanoseconds, and the status is
 * the operator's state as a code of an execution's status (Utils.maptoStatusCode).
 */
interface StatisticsAnswer {
  operatorId: string;
  timestamp: number;
  inputTupleCount: number;
  outputTupleCount: number;
  dataProcessingTime: number;
  numWorkers: number;
  status?: number;
}

/**
 * What each operator did in an execution: its totals as last sampled. An execution whose statistics were not
 * kept has none: the server answers it with an error, which reads here as no statistics.
 */
export function executionStatisticsQuery(workflowId: number, executionId: number) {
  return queryOptions({
    queryKey: [...executionsKey(workflowId), executionId, "statistics"],
    queryFn: async (): Promise<OperatorStatistics[]> => {
      const samples = await api<StatisticsAnswer[]>(`/executions/${workflowId}/stats/${executionId}`).catch(
        () => [] as StatisticsAnswer[]
      );
      const byOperator = new Map<string, StatisticsAnswer[]>();
      for (const sample of samples.toSorted((a, b) => a.timestamp - b.timestamp)) {
        byOperator.set(sample.operatorId, [...(byOperator.get(sample.operatorId) ?? []), sample]);
      }
      return [...byOperator].map(([operatorId, taken]) => {
        const last = taken.at(-1)!;
        return {
          operatorId,
          inputRows: last.inputTupleCount,
          outputRows: last.outputTupleCount,
          processingMs: last.dataProcessingTime / 1e6,
          workers: last.numWorkers,
          samples: taken.map(sample => ({ at: sample.timestamp, rows: sample.outputTupleCount })),
          status: statuses[last.status ?? -1] ?? "Unknown",
        };
      });
    },
    staleTime: Infinity,
  });
}

/** What an operator that runs Python ran in: a version of an environment, and the build of it the unit fetched. */
export interface OperatorEnvironment {
  /** The environment's id, while it is not deleted. */
  environmentId?: number;
  /** What the environment was called when the execution was created. */
  name: string;
  version: number;
  /** The Python the build runs, such as "3.12.11", once the build is made and while it is kept. */
  python?: string;
  /** Whether the build was made for GPUs, while it is kept. */
  gpu: boolean;
}

/** What an operator ran in, as the server answers it (ExecutionEnvironments.OperatorEnvironment). */
interface OperatorEnvironmentAnswer {
  operatorId: string;
  environmentId?: number | null;
  environmentName: string;
  version: number;
  python?: string | null;
  hardware?: string | null;
}

/**
 * What each operator of an execution that runs Python ran in, by the operator's id. Someone who may not read what the
 * execution recorded is told of none, and so is an execution the server cannot answer for.
 */
export function executionEnvironmentsQuery(workflowId: number, executionId: number) {
  return queryOptions({
    queryKey: [...executionsKey(workflowId), executionId, "environments"],
    queryFn: async (): Promise<Record<string, OperatorEnvironment>> => {
      const answers = await api<OperatorEnvironmentAnswer[]>(
        `/executions/${workflowId}/environments/${executionId}`
      ).catch(() => [] as OperatorEnvironmentAnswer[]);
      return Object.fromEntries(
        answers.map(answer => [
          answer.operatorId,
          {
            environmentId: answer.environmentId ?? undefined,
            name: answer.environmentName,
            version: answer.version,
            python: answer.python ?? undefined,
            gpu: answer.hardware === "GPU",
          },
        ])
      );
    },
    staleTime: Infinity,
  });
}

/**
 * The newest execution of a workflow that this user started and that has ended, by its id, or null when there is
 * none: the result service names it, since only whoever started an execution, or may use the unit it ran on, reads
 * what it kept.
 */
export function ownLatestExecutionQuery(workflowId: number) {
  return queryOptions({
    queryKey: ["ownLatestExecution", workflowId],
    queryFn: async (): Promise<number | null> => {
      try {
        return (await api<{ eid: number }>(`/results/workflows/${workflowId}/latest-execution`)).eid;
      } catch (error) {
        // The service's word for none.
        if (error instanceof ApiError && error.status === 404) return null;
        throw error;
      }
    },
  });
}

/** Where the Dashboard service has an execution stand, whether or not a unit still shows it. */
export function executionStateQuery(executionId: number) {
  return queryOptions({
    queryKey: ["executionState", executionId],
    queryFn: () => api<ExecutionStateAnswer>(`/executions/${executionId}/state`),
  });
}

/** One page of a result that an execution kept, and how many rows the whole result has. */
export interface KeptResultPage {
  rows: Record<string, unknown>[];
  columns: { attributeName: string; attributeType: string }[];
  totalRows: number;
}

/** A page as the result service answers it (ResultResource.ResultPage). */
interface ResultPageAnswer {
  table: Record<string, unknown>[];
  schema: { attributeName: string; attributeType: string }[];
  rowCount: number;
}

/**
 * One page of the result an output of an operator kept in an execution, by the output's index, from the result
 * service, which reads it where the execution stored it: no computing unit is asked. Pages count from 1.
 */
export async function keptResultPage(
  executionId: number,
  operatorId: string,
  port: number,
  pageIndex: number,
  pageSize: number
): Promise<KeptResultPage> {
  const page = await api<ResultPageAnswer>(
    `/results/executions/${executionId}/operators/${encodeURIComponent(operatorId)}/pages`,
    { query: { port, pageIndex, pageSize } }
  );
  return { rows: page.table, columns: page.schema, totalRows: page.rowCount };
}

/**
 * One page of version `vno` of result `rid`, a result a workflow keeps, from the result service, which lets whoever
 * may read the result read it. Pages count from 1.
 */
export async function resultVersionPage(
  rid: number,
  vno: number,
  pageIndex: number,
  pageSize: number
): Promise<KeptResultPage> {
  const page = await api<ResultPageAnswer>(`/results/kept/${rid}/versions/${vno}/pages`, {
    query: { pageIndex, pageSize },
  });
  return { rows: page.table, columns: page.schema, totalRows: page.rowCount };
}

/**
 * A result that an execution kept, as the result service lists it: which output of which operator it is, and whether
 * it is a visualization.
 */
export interface KeptResultEntry {
  operatorId: string;
  /** Which of the operator's outputs, by its index. */
  port: number;
  visualization: boolean;
}

/** A result as the result service lists it (ResultResource.PortResult). It records no count of rows. */
interface PortResultAnswer {
  operatorId: string;
  portIndex: number;
  /** How the result was written: "SINGLE_SNAPSHOT" is a visualization, a page of HTML in one cell. */
  outputMode: string | null;
}

/** The key of what an execution kept, under which each of its results is kept too. */
const keptResultsKey = (executionId: number) => ["executionResults", executionId] as const;

/**
 * The results an execution keeps: each output of an operator that has one. The service lets someone read them who
 * started the execution or may use the unit it ran on, and refuses anyone else. An execution keeps a result for
 * as long as the deployment keeps results, a day unless it is told otherwise, and until a later execution of its
 * user's keeps a result of the same operator: of the two, the newer one stays.
 */
export function keptResultsQuery(executionId: number) {
  return queryOptions({
    queryKey: keptResultsKey(executionId),
    queryFn: async (): Promise<KeptResultEntry[]> =>
      (await api<PortResultAnswer[]>(`/results/executions/${executionId}`)).map(
        ({ operatorId, portIndex, outputMode }) => ({
          operatorId,
          port: portIndex,
          visualization: outputMode === "SINGLE_SNAPSHOT",
        })
      ),
  });
}

/** A result an execution kept: a table of so many rows, or a visualization as a page of HTML. */
export type KeptResult = { kind: "table"; totalRows: number } | { kind: "visualization"; html: string };

/**
 * A kept result, as much of it as says what it is, from the pages `readPage` reads of it: how many rows a table has,
 * which a page of it tells, or a visualization's page of HTML, which is its last row, as its unit sends it.
 */
async function keptOf(
  readPage: (pageIndex: number, pageSize: number) => Promise<KeptResultPage>,
  visualization: boolean,
  /** What the result is said to be of, where the visualization has no page. */
  of: string
): Promise<KeptResult> {
  const first = await readPage(1, 1);
  if (!visualization) return { kind: "table", totalRows: first.totalRows };
  const { rows } = first.totalRows > 1 ? await readPage(first.totalRows, 1) : first;
  const html = rows.at(-1)?.["html-content"];
  if (typeof html !== "string") throw new Error(`The visualization of ${of} has no page to show.`);
  return { kind: "visualization", html };
}

/** One result an execution kept, as much of it as says what it is (`keptOf`). */
export function keptResultQuery(executionId: number, { operatorId, port, visualization }: KeptResultEntry) {
  return queryOptions({
    queryKey: [...keptResultsKey(executionId), operatorId, port],
    queryFn: () =>
      keptOf(
        (pageIndex, pageSize) => keptResultPage(executionId, operatorId, port, pageIndex, pageSize),
        visualization,
        operatorId
      ),
    // A result of an execution that has ended does not change while it is kept.
    staleTime: Infinity,
  });
}

/** Version `vno` of result `rid`, a result a workflow keeps, as much of it as says what it is (`keptOf`). */
export function resultVersionQuery(rid: number, vno: number, visualization: boolean) {
  return queryOptions({
    queryKey: ["resultVersion", rid, vno],
    queryFn: () =>
      keptOf((pageIndex, pageSize) => resultVersionPage(rid, vno, pageIndex, pageSize), visualization, `v${vno}`),
    // A version never changes.
    staleTime: Infinity,
  });
}

/** A saved result that holds for an operator, as the Dashboard service answers it (SavedOperatorResult.scala). */
interface SavedResultAnswer {
  operatorId: string;
  portIndex: number;
  executionId: number;
  endedAtMs: number | null;
  /** How the result was written: "SINGLE_SNAPSHOT" is a visualization. */
  outputMode: string;
  rowCount: number;
  /** The number of the version of a result the workflow keeps that holds it, one with the same key. */
  version: number | null;
}

/** A result that one of the user's executions keeps and that still holds for an output of a workflow as it is. */
export interface SavedResult extends KeptResultEntry {
  /** The execution that keeps it, the newest that does: the result service reads the result as that one's. */
  executionId: number;
  /** When the execution that computed it ended, in epoch milliseconds, where its record still says. */
  endedAt?: number;
  totalRows: number;
  /** The number of the version of a result the workflow keeps that holds it, one with the same key, where one does. */
  version?: number;
}

/**
 * The results of the user's own executions that still hold for a workflow as it is: for each output of an operator
 * it executes, the newest one that their next execution would read in place of computing it again. The Dashboard service decides
 * which, by the rule an execution reuses results by, so an operator that changed, or that depends on one that did or
 * on a file that did, has none. An operator that does not compile has none either.
 */
export async function savedResults(
  workflowId: number,
  workflow: WorkflowContent,
  warehouseId?: number
): Promise<SavedResult[]> {
  const answers = await api<SavedResultAnswer[]>("/executions/saved-results", {
    method: "POST",
    json: { wid: workflowId, workflow, ...(warehouseId !== undefined && { warehouseId }) },
  });
  return answers.map(({ operatorId, portIndex, executionId, endedAtMs, outputMode, rowCount, version }) => ({
    operatorId,
    port: portIndex,
    visualization: outputMode === "SINGLE_SNAPSHOT",
    executionId,
    ...(endedAtMs !== null && { endedAt: endedAtMs }),
    totalRows: rowCount,
    ...(version !== null && { version }),
  }));
}
