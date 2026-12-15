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

// What the service asks of Texera's backend, each time as the user it is working for. For a room: a workflow's
// working copy as it is saved, and saving it, which are the Dashboard Service's /workflow endpoints
// (WorkflowResource.scala). For an execution (execution-api.ts): creating one, which starts it, and reading how it
// stands and what its operators did, which are the Dashboard Service's /executions endpoints (ExecutionResource.scala,
// WorkflowExecutionsResource.scala), the user's warehouses (WarehouseResource.scala), and reading what the execution
// kept, which is the result service's (ResultResource.scala).

import type { CreateExecutionRequest, ExecutionStateAnswer } from "@/lib/execution/protocol";
import { parseContent, type WorkflowContent } from "@/lib/workflow/model";

/** An execution as the backend lists it under its workflow (WorkflowExecutionEntry), with what the service reads. */
export interface ExecutionEntry {
  eId: number;
  /** The computing unit it is executed on. */
  cuId: number | null;
  /** The name of the user who started it. */
  userName: string;
  /** Where it stands, as a code of WorkflowExecutionStatus.scala (see ExecutionStateAnswer). */
  status: number;
  /** Why it is in its state, where there is a reason to give. */
  reason: string | null;
  /** When it started, in epoch milliseconds. */
  startingTime: number;
  /** When it ended, or, while it is under way, when it took its state. */
  completionTime: number | null;
}

/** A sample of an operator's running totals in an execution (WorkflowRuntimeStatistics), with what the service reads. */
export interface StatisticsSample {
  operatorId: string;
  /** When it was taken, in epoch milliseconds. */
  timestamp: number;
  inputTupleCount: number;
  outputTupleCount: number;
  /** The operator's state, as a code of an execution's status. */
  status?: number;
}

/** A result an execution keeps, as the result service lists it (ResultResource.PortResult). */
export interface KeptResult {
  operatorId: string;
  portIndex: number;
  /** How the result was written: "SINGLE_SNAPSHOT" is a visualization, a page of HTML in one cell. */
  outputMode: string | null;
}

/** A page of a result an execution keeps (ResultResource.ResultPage). */
export interface ResultPage {
  table: Record<string, unknown>[];
  schema: { attributeName: string; attributeType: string }[];
  /** How many rows the whole result has. */
  rowCount: number;
}

/** Whether the deployment keeps an execution's results in a warehouse of its user's, and the user's warehouses. */
export interface Warehouses {
  enabled: boolean;
  /** The user's warehouses, the oldest first. */
  warehouses: { whid: number; name: string }[];
}

/**
 * The execution the backend created. One of a workflow that does not compile is created too, recorded as failed, and
 * never started: it comes with what is wrong with each operator that has something wrong, by the operator's id.
 */
export interface CreatedExecution {
  eid: number;
  operatorErrors?: Record<string, string>;
}

export interface Backend {
  /**
   * The workflow's working copy as it is saved, which a room holds, and whether this user may only look at it. It
   * rejects for a user who may not open the workflow, for one the backend gives only the public copy of a public
   * workflow, which is everyone it is not shared with, and for a token the backend does not accept.
   */
  open(workflowId: number, token: string): Promise<{ content: WorkflowContent; readonly: boolean }>;
  /** Saves a workflow's content, in the name of the user whose token it is. */
  save(workflowId: number, content: WorkflowContent, token: string): Promise<void>;
  /** The warehouses of the user whose token it is. */
  warehouses(token: string): Promise<Warehouses>;
  /** Creates an execution, which its computing unit starts, for the user whose token it is. */
  execute(request: CreateExecutionRequest, token: string): Promise<CreatedExecution>;
  /** A workflow's executions, whoever started them. Someone who may not read the workflow is told of none. */
  executions(workflowId: number, token: string): Promise<ExecutionEntry[]>;
  /** Where an execution stands. No computing unit is asked: an execution whose unit is gone has an answer too. */
  executionState(executionId: number, token: string): Promise<ExecutionStateAnswer>;
  /** What each operator did in an execution, as it was sampled while it went, in no order. */
  statistics(workflowId: number, executionId: number, token: string): Promise<StatisticsSample[]>;
  /** The results an execution keeps, for someone who started it or may use the unit it was executed on. */
  results(executionId: number, token: string): Promise<KeptResult[]>;
  /** One page of the result an operator kept in an execution. Pages count from 1. */
  resultPage(executionId: number, operatorId: string, page: number, rows: number, token: string): Promise<ResultPage>;
}

/** The backend did not do what it was asked: it refused the user (4xx), or it failed (5xx). */
export class BackendError extends Error {
  readonly status: number;
  /** What the backend answered with, where that was JSON. */
  readonly answer?: unknown;

  constructor(status: number, message: string, answer?: unknown) {
    super(message);
    this.status = status;
    this.answer = answer;
  }

  /** Why, in the backend's own words, where it gave any. */
  get said(): string | undefined {
    const { message } = (this.answer ?? {}) as { message?: unknown };
    return typeof message === "string" && message.trim() !== "" ? message : undefined;
  }

  /** Whether asking again cannot change the answer: the backend refused this user, as for a deleted workflow. */
  get final(): boolean {
    return this.status >= 400 && this.status < 500;
  }
}

/** A workflow as the backend sends it (WorkflowWithPrivilege). Its content is JSON in a string. */
interface WorkflowAnswer {
  name: string;
  description: string | null;
  content: string | null;
  readonly: boolean;
  /** The answer is the workflow's public copy, for someone it is not shared with, and not what its editors work on. */
  publicCopy: boolean;
}

/** Texera's backend, reached through its gateway at `url`. */
export function texeraBackend(url: string): Backend {
  async function call(path: string, token: string, json?: unknown): Promise<Response> {
    const response = await fetch(new URL(`/api${path}`, url), {
      method: json === undefined ? "GET" : "POST",
      headers: { Authorization: `Bearer ${token}`, ...(json !== undefined && { "Content-Type": "application/json" }) },
      body: json === undefined ? undefined : JSON.stringify(json),
    });
    if (!response.ok) {
      const answer: unknown = await response.json().catch(() => undefined);
      throw new BackendError(response.status, `The backend answered ${response.status} to ${path}.`, answer);
    }
    return response;
  }
  const read = async <T>(path: string, token: string) => (await (await call(path, token)).json()) as T;
  const workflow = async (workflowId: number, token: string) =>
    (await (await call(`/workflow/${workflowId}`, token)).json()) as WorkflowAnswer;

  return {
    async open(workflowId, token) {
      const { content, readonly, publicCopy } = await workflow(workflowId, token);
      // The backend lets anyone look at a public workflow, as its public copy. The room is the working copy.
      if (publicCopy) throw new BackendError(403, `Workflow ${workflowId} is not shared with this user.`);
      return { content: parseContent(content), readonly };
    },
    async save(workflowId, content, token) {
      // The endpoint saves the name and the description along with the content. The service knows only the
      // content, so it reads the other two first: someone may have renamed the workflow since the room opened.
      const { name, description } = await workflow(workflowId, token);
      await call("/workflow/persist", token, { wid: workflowId, name, description, content: JSON.stringify(content) });
    },
    warehouses: token => read("/warehouse/status", token),
    async execute(request, token) {
      try {
        return (await (await call("/executions", token, request)).json()) as { eid: number };
      } catch (error) {
        const failed = error instanceof BackendError ? notCompiled(error.answer) : undefined;
        if (!failed) throw error;
        return failed;
      }
    },
    executions: (workflowId, token) => read(`/executions/${workflowId}`, token),
    executionState: (executionId, token) => read(`/executions/${executionId}/state`, token),
    statistics: (workflowId, executionId, token) => read(`/executions/${workflowId}/stats/${executionId}`, token),
    results: (executionId, token) => read(`/results/executions/${executionId}`, token),
    resultPage: (executionId, operatorId, page, rows, token) =>
      read(
        `/results/executions/${executionId}/operators/${encodeURIComponent(operatorId)}/pages` +
          `?pageIndex=${page}&pageSize=${rows}`,
        token
      ),
  };
}

/**
 * The execution in the backend's answer to a workflow that does not compile (CreateExecutionFailure.scala): its id,
 * and the first error of each operator that has one. Undefined for any other answer.
 */
function notCompiled(answer: unknown): CreatedExecution | undefined {
  const { eid, operatorErrors } = (answer ?? {}) as { eid?: unknown; operatorErrors?: unknown };
  if (typeof eid !== "number" || typeof operatorErrors !== "object" || operatorErrors === null) return undefined;
  return {
    eid,
    operatorErrors: Object.fromEntries(
      Object.entries(operatorErrors as Record<string, { message?: unknown }>).map(([operatorId, { message }]) => [
        operatorId,
        typeof message === "string" ? message : "",
      ])
    ),
  };
}
