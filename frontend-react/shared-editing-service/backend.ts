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
// (WorkflowResource.scala). For a workflow's graph (graph-api.ts): the operator types, compiling the workflow, the
// results that still hold for it (SavedResultLookup.scala), and the versions, with their files, and the external
// resources that an edit names, from the Resource Catalog Service and the File Service. For an execution
// (execution-api.ts): creating one, which starts it, and reading how it stands, what its operators did and what they
// said, which are the Dashboard Service's /executions endpoints (ExecutionResource.scala,
// WorkflowExecutionsResource.scala), the user's warehouses (WarehouseResource.scala), and reading what the execution
// kept, which is the result service's (ResultResource.scala).

import type { CreateExecutionRequest, ExecutionStateAnswer } from "@/lib/execution/protocol";
import type { CompilationAnswer } from "@/lib/workflow/compilation";
import { parseContent, type WorkflowContent } from "@/lib/workflow/model";
import type { OperatorMetadata, OperatorSchema } from "@/lib/workflow/operator-schema";

/** An execution as the backend lists it under its workflow (WorkflowExecutionEntry), with what the service reads. */
export interface ExecutionEntry {
  eId: number;
  /** The computing unit it is executed on. */
  cuId: number | null;
  /** The name of the user who started it. */
  userName: string;
  /** The agent that asked for it for the user, by name. */
  agent: string | null;
  /** The result it executes up to, by its id on the workflow; none for one of the whole workflow. */
  target: string | null;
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

/** An error an execution ended with, as its log says it: the log leaves out the operator where no operator failed. */
export interface LoggedError {
  /** The error in a line, such as "ValueError: 3". */
  message: string;
  /** Where it was raised: of Python code the whole traceback, which ends with the message. */
  details?: string;
  operatorId?: string;
}

/** What an operator said on its console while it was executed. */
export interface ConsoleMessage {
  operatorId: string;
  /** What it says in a line. Something the engine warns of starts with "WARNING: ". */
  title: string;
}

/** A result that one of the user's executions keeps and that still holds for a workflow (SavedOperatorResult.scala). */
export interface SavedResult {
  operatorId: string;
  portIndex: number;
  executionId: number;
  /** How the result was written: "SINGLE_SNAPSHOT" is a visualization. */
  outputMode: string;
  rowCount: number;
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
  /** The operator types that a workflow can have, by type. They are nobody's own: no token is needed. */
  operatorTypes(): Promise<ReadonlyMap<string, OperatorSchema>>;
  /** What the compiling service says of a workflow. */
  compile(workflow: WorkflowContent, token: string): Promise<CompilationAnswer>;
  /** The results of the user's own executions that still hold for a workflow, of those kept in a warehouse of theirs. */
  savedResults(
    workflowId: number,
    workflow: WorkflowContent,
    warehouseId: number | undefined,
    token: string
  ): Promise<SavedResult[]>;
  /**
   * The files of version `vno` of a dataset or a model, by their paths in it, in their order. It rejects, saying why,
   * where there is no such version that the user may read.
   */
  files(rid: number, vno: number, token: string): Promise<string[]>;
  /** An external resource. It rejects, saying why, where the user may not read it. */
  externalResource(rid: number, token: string): Promise<{ name: string; revision: string }>;
  /** The number of the newest version of a workflow, if it has one. */
  newestVersion(workflowId: number, token: string): Promise<number | undefined>;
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
  /** What an execution failed with. */
  errors(executionId: number, token: string): Promise<LoggedError[]>;
  /** What the operators of an execution said on their consoles, the first of it. */
  console(executionId: number, token: string): Promise<ConsoleMessage[]>;
  /** The results an execution keeps, for someone who started it or may use the unit it was executed on. */
  results(executionId: number, token: string): Promise<KeptResult[]>;
  /** One page of a result an execution keeps. Pages count from 1. */
  resultPage(
    executionId: number,
    result: Pick<KeptResult, "operatorId" | "portIndex">,
    page: number,
    rows: number,
    token: string
  ): Promise<ResultPage>;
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

/** A version of a dataset or of a model as the File Service lists it, with its id there. */
interface VersionAnswer {
  vno: number;
  dvid?: number;
  mvid?: number;
}

/** A file or a folder of a version, as the File Service lists it. */
interface FileNode {
  name: string;
  type: "file" | "directory";
  children?: FileNode[];
}

/** The path of each file among files and folders, those in a folder with its path before theirs. */
const pathsOf = (nodes: FileNode[]): string[] =>
  nodes.flatMap(({ name, type, children }) =>
    type === "directory" ? pathsOf(children ?? []).map(path => `${name}/${path}`) : [name]
  );

/** How long the operator types are kept once they were asked for: they change only as the deployment does. */
const typesStayMs = 10 * 60_000;
/** How many of an execution's console messages are read. */
const mostMessages = 1000;

/** Texera's backend, reached through its gateway at `url`. */
export function texeraBackend(url: string): Backend {
  let types: { schemas: Promise<ReadonlyMap<string, OperatorSchema>>; until: number } | undefined;

  async function call(path: string, token?: string, json?: unknown): Promise<Response> {
    const response = await fetch(new URL(`/api${path}`, url), {
      method: json === undefined ? "GET" : "POST",
      headers: {
        ...(token !== undefined && { Authorization: `Bearer ${token}` }),
        ...(json !== undefined && { "Content-Type": "application/json" }),
      },
      body: json === undefined ? undefined : JSON.stringify(json),
    });
    if (!response.ok) {
      const answer: unknown = await response.json().catch(() => undefined);
      throw new BackendError(response.status, `The backend answered ${response.status} to ${path}.`, answer);
    }
    return response;
  }
  const read = async <T>(path: string, token?: string, json?: unknown) =>
    (await (await call(path, token, json)).json()) as T;
  const workflow = (workflowId: number, token: string) => read<WorkflowAnswer>(`/workflow/${workflowId}`, token);

  return {
    operatorTypes() {
      if (types === undefined || types.until < Date.now()) {
        const schemas = read<OperatorMetadata>("/resources/operator-metadata").then(
          ({ operators }) => new Map(operators.map(schema => [schema.operatorType, schema]))
        );
        types = { schemas, until: Date.now() + typesStayMs };
        // Types that could not be read are asked for again.
        schemas.catch(() => (types = undefined));
      }
      return types.schemas;
    },
    compile: (content, token) => read("/compile", token, content),
    savedResults: (workflowId, content, warehouseId, token) =>
      read("/executions/saved-results", token, {
        wid: workflowId,
        workflow: content,
        ...(warehouseId !== undefined && { warehouseId }),
      }),
    async files(rid, vno, token) {
      const { kind } = await read<{ kind: string }>(`/v1/resources/${rid}`, token);
      if (kind !== "dataset" && kind !== "model") throw new BackendError(404, "It is not a dataset or a model.");
      const versions = await read<VersionAnswer[]>(`/${kind}/${rid}/version/list`, token);
      const version = versions.find(each => each.vno === vno);
      if (!version) {
        const numbers = versions.map(each => each.vno).toSorted((one, other) => one - other);
        throw new BackendError(404, `Its versions are ${numbers.join(", ") || "none yet"}.`);
      }
      const { fileNodes } = await read<{ fileNodes: FileNode[] }>(
        `/${kind}/${rid}/version/${version.dvid ?? version.mvid}/rootFileNodes`,
        token
      );
      return pathsOf(fileNodes).toSorted();
    },
    externalResource: (rid, token) => read(`/v1/external-resources/${rid}`, token),
    async newestVersion(workflowId, token) {
      const { items } = await read<{ items: { vno: number }[] }>(`/v1/workflows/${workflowId}/versions`, token);
      return items.at(0)?.vno;
    },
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
        return await read<CreatedExecution>("/executions", token, request);
      } catch (error) {
        const failed = error instanceof BackendError ? notCompiled(error.answer) : undefined;
        if (!failed) throw error;
        return failed;
      }
    },
    executions: (workflowId, token) => read(`/executions/${workflowId}`, token),
    executionState: (executionId, token) => read(`/executions/${executionId}/state`, token),
    statistics: (workflowId, executionId, token) => read(`/executions/${workflowId}/stats/${executionId}`, token),
    async errors(executionId, token) {
      const { entries } = await read<{ entries: { errors?: LoggedError[] }[] }>(
        `/executions/${executionId}/log`,
        token
      );
      return entries.flatMap(entry => entry.errors ?? []);
    },
    async console(executionId, token) {
      const { messages } = await read<{ messages: ConsoleMessage[] }>(
        `/executions/${executionId}/console?limit=${mostMessages}`,
        token
      );
      return messages;
    },
    results: (executionId, token) => read(`/results/executions/${executionId}`, token),
    resultPage: (executionId, { operatorId, portIndex }, page, rows, token) =>
      read(
        `/results/executions/${executionId}/operators/${encodeURIComponent(operatorId)}/pages` +
          `?port=${portIndex}&pageIndex=${page}&pageSize=${rows}`,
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
