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

// The computing units (ComputingUnitManagingResource.scala), the executions the Dashboard service creates and has
// a unit start (ExecutionResource.scala), and the engine's socket on a unit (WorkflowWebsocketResource.scala). As
// on the real engine, everyone connected to a workflow is sent the same events, whoever starts connecting later is
// told where the execution stands, and a new execution replaces the one before it. What an execution computes, and
// so what does not compile, comes from the stand-in engine in ./engine.ts.

import { ws } from "msw";
import { http, HttpResponse } from "msw/http";
import type {
  CreateExecutionFailure,
  CreateExecutionRequest,
  ExecutionEvent,
  ExecutionRequest,
  ExecutionState,
  ExecutionStateAnswer,
} from "@/lib/execution/protocol";
import { executablePart } from "@/lib/workflow/graph";
import type { WorkflowContent } from "@/lib/workflow/model";
import { admin } from "../fixtures";
import { errorResponse, type MockResource, nextRid, privilegeOf, projectOfRequest, reaches } from "./access";
import { signedInUser } from "./auth";
import { evaluate, type MockTable } from "./engine";
import { type LogicalPlan, planOf, versionPathsOf, WorkflowRefused } from "./plan";
import type { MockDb } from "./index";

/** A computing unit. Its owner, and who it is shared with, are in db.resources. */
export interface MockComputingUnit {
  cuid: number;
  name: string;
  /** In epoch milliseconds. */
  creationTime: number;
  /** As the unit's pod reports it: "Running", "Pending", "Failed", "Terminating" or "Unknown". */
  status: string;
  type: "kubernetes" | "local";
  /** What it was made with, as the service keeps it: "NaN" for each, for a local unit. */
  resource: { cpuLimit: string; memoryLimit: string; gpuLimit: string; workerNodes?: number };
  /** Its worker nodes beside its main node, each with what it has and where its pod stands. */
  workers?: MockWorkerNode[];
}

/** A worker node of a unit of the cluster, as the service keeps it in a computing_unit_node row. */
export interface MockWorkerNode {
  cpu: string;
  memory: string;
  gpu: number;
  /** As the cluster says of its pod: "Running", "Pending", "Failed" or "Gone". */
  phase: string;
}

/** Adds a computing unit, running, owned by the admin and shared with no one unless told otherwise, and returns it. */
export function addComputingUnit(
  db: MockDb,
  seed: {
    name: string;
    status?: string;
    ownerUid?: number;
    grants?: MockResource["grants"];
    type?: MockComputingUnit["type"];
    resource?: MockComputingUnit["resource"];
    workers?: MockWorkerNode[];
    /** The project it is in, by its rid. */
    project?: number;
  }
): MockComputingUnit {
  const unit: MockComputingUnit = {
    cuid: nextRid(db),
    name: seed.name,
    creationTime: Date.UTC(2026, 10, 12, 12),
    status: seed.status ?? "Running",
    type: seed.type ?? "local",
    resource: {
      ...(seed.resource ?? { cpuLimit: "NaN", memoryLimit: "NaN", gpuLimit: "NaN" }),
      ...(seed.workers?.length ? { workerNodes: seed.workers.length } : {}),
    },
    ...(seed.workers?.length ? { workers: seed.workers } : {}),
  };
  db.computingUnits.push(unit);
  db.resources.push({
    type: "computing-unit",
    id: unit.cuid,
    ownerUid: seed.ownerUid ?? admin.uid,
    isPublic: false,
    grants: seed.grants ?? [],
    ...(seed.project !== undefined && { project: seed.project }),
  });
  return unit;
}

/** A workflow's execution on the fake engine: the one slot that a real unit has for each workflow too. */
export interface MockExecution {
  /** The id of its record, which the unit names it by. */
  eid: number;
  state: ExecutionState;
  /** What every client is told again when it connects: the events that say where the execution stands. */
  standing: ExecutionEvent[];
  outputs: Record<string, MockTable | undefined>;
  /** Ends the wait of an execution that db.executionMs holds in "Running". */
  finish: () => void;
}

/**
 * What the backend keeps of an execution (workflow_executions), as it lists it. Its status is a code of
 * WorkflowExecutionStatus.scala: 7 waiting for a person to approve it, 6 created and started by no unit yet,
 * 0 initializing, 1 running, 2 paused, 3 completed, 4 failed, 5 killed, and -1 for a state that was not read.
 */
export interface MockExecutionRecord {
  eid: number;
  wid: number;
  /** The newest version of the workflow when the execution started. */
  vid: number;
  uid: number;
  cuid: number;
  /** While it is open, the newest state its log shows, which may be an ending; once it is closed, how it ended. */
  status: number;
  /**
   * Whether the service has closed it, recording how it ended (ExecutionRecords.close): the closing job does once its
   * log shows an ending or its unit is gone, and a start that never reached a unit does at once. Until then it is
   * open. A record that is added is closed when its status is an ending, unless told otherwise.
   */
  closed: boolean;
  /** Why it is in its status, when its closing record says: "replaced by execution 5", "compile error: …". */
  reason: string | null;
  name: string;
  /** The agent that asked for it for its user, by name; null for one the user asked for themselves. */
  agent: string | null;
  /** The chat whose message the agent answered by asking for it, if it answered one. */
  cid: number | null;
  /** The result it runs up to, by its id on the workflow; null for the whole workflow. */
  target: string | null;
  /** Whether an agent asked for it and nobody approved it, so that it never started. */
  awaitsApproval: boolean;
  /** Who approved it, by name; null for one nobody was asked about, or that nobody has approved. */
  approvedBy: string | null;
  /** Starts it, once a person approves it. */
  start?: () => void;
  startingTime: number;
  lastUpdateTime: number | null;
  bookmarked: boolean;
  /** Its runtime statistics: each operator's running totals, sampled while it ran. */
  statistics: MockStatistics[];
  /** What it failed with, as its log says it: each error with the operator that failed, and where it was raised. */
  errors: { operatorId?: string; message: string; details?: string }[];
  /** What its operators said on their consoles, each message in a line. */
  console: { operatorId: string; title: string }[];
  /**
   * What each of its operators that runs Python ran in (execution_environment), as the service recorded it when it
   * created the execution.
   */
  environments: MockOperatorEnvironment[];
  /**
   * The results it kept, by operator, where the result service reads them (operator_port_executions and the tables
   * its rows name). They outlast the unit's hold on the execution.
   */
  results: Record<string, MockTable>;
  /**
   * What each result it kept is found again by: its operator as it was executed, with everything it depended on
   * (cache_key_hash in operator_port_executions, see resultKeys). A result without one is found by no lookup.
   */
  keys: Record<string, string>;
  /** How much of its results, statistics and logs the backend keeps, in bytes. */
  kept: { resultBytes: number; runTimeStatsBytes: number; logBytes: number };
}

export interface MockStatistics {
  operatorId: string;
  timestamp: number;
  inputTupleCount: number;
  outputTupleCount: number;
  dataProcessingTime: number;
  controlProcessingTime: number;
  idleTime: number;
  numWorkers: number;
  status: number;
}

/** What an operator ran in, as GET /executions/{wid}/environments/{eid} answers it (ExecutionEnvironments.scala). */
export interface MockOperatorEnvironment {
  operatorId: string;
  /** Absent once the environment is deleted. */
  environmentId?: number;
  environmentName: string;
  version: number;
  /** The build's key, its exact Python and CPU or GPU: absent once the build is deleted. */
  buildKey?: string;
  python?: string;
  hardware?: "CPU" | "GPU";
}

const statusCodes: Partial<Record<ExecutionState, number>> = {
  Initializing: 0,
  Running: 1,
  Paused: 2,
  Completed: 3,
  Failed: 4,
  Killed: 5,
};
/** The status of an execution the service created and no unit has started. */
const createdStatus = 6;
/** The status of an execution an agent asked for, which waits for a person to approve it. */
const waitingStatus = 7;
/** The statuses of an execution that has ended, whose record the service has closed. */
const endedStatuses = new Set([3, 4, 5]);
/** The states of an execution on a unit that has ended: one that has ended keeps its state, whatever is asked. */
const endedStates = new Set<ExecutionState>(["Completed", "Failed", "Killed"]);

/**
 * Why the service refuses a start before it records anything, if it does (ExecutionCreator.checkedRequest): a part
 * of the request that is missing or wrong, as the Dashboard checks it, in its words.
 */
function requestProblem({
  wid,
  computingUnitId,
  executionName,
  workflow,
}: Partial<CreateExecutionRequest>): string | undefined {
  if (!(Number(wid) >= 1)) return "The request names no workflow.";
  if (!(Number(computingUnitId) >= 1)) return "The request names no computing unit to run the workflow on.";
  if ((executionName ?? "").length > 128) return "The execution's name is longer than 128 characters.";
  if (typeof workflow !== "object" || workflow === null || Array.isArray(workflow))
    return "The request has no workflow.";
  return undefined;
}

/**
 * Why the compiling service refuses the workflow of a start, if it does (WorkflowToPlan.settingsOf, PlanToRun): its
 * settings, in the words of the editor's setting.
 */
function settingsProblem({ settings }: WorkflowContent): string | undefined {
  const batchSize = settings.dataTransferBatchSize;
  if (batchSize < 1) return `The workflow's Data Transfer Batch Size is ${batchSize}; set it to 1 or more.`;
  return undefined;
}

/**
 * Why the service refuses the warehouse a start names, if it does (ExecutionWarehouse.scala): a deployment with
 * warehouses requires one of the user's, and one without refuses any.
 */
function warehouseProblem(db: MockDb, warehouseId: number | undefined): string | undefined {
  if (!db.warehouses)
    return warehouseId === undefined ? undefined : "Per-user warehouses are disabled in this deployment.";
  if (warehouseId === undefined) return "A warehouse must be selected for this execution.";
  if (!db.warehouses.some(warehouse => warehouse.whid === warehouseId))
    return `You have no warehouse with id ${warehouseId}.`;
  return undefined;
}

/** The answer to a start whose workflow does not compile, with each operator's error. */
function notCompiled(eid: number, errors: Record<string, string>): CreateExecutionFailure {
  const ids = Object.keys(errors);
  // The compiler's words (WorkflowCompilationFailed.scala): a count, then a line for each operator.
  const count = ids.length === 1 ? "1 operator has an error." : `${ids.length} operators have errors.`;
  const at = Date.now();
  return {
    code: 400,
    message: [`The workflow does not compile: ${count}`, ...ids.map(id => `${id}: ${errors[id]}`)].join("\n"),
    eid,
    operatorErrors: Object.fromEntries(
      ids.map(id => [
        id,
        {
          type: { name: "COMPILATION_ERROR" },
          timestamp: { seconds: Math.floor(at / 1000), nanos: (at % 1000) * 1_000_000 },
          message: errors[id],
          details: "",
          operatorId: id,
          workerId: "",
        },
      ])
    ),
  };
}

/** Adds an execution to a workflow's history, as if it had been executed, and returns it. */
export function addExecutionRecord(
  db: MockDb,
  seed: Partial<MockExecutionRecord> & { wid: number }
): MockExecutionRecord {
  const record: MockExecutionRecord = {
    eid: Math.max(0, ...db.executionRecords.map(other => other.eid)) + 1,
    vid: 1,
    uid: admin.uid,
    cuid: 1,
    status: 3,
    closed: endedStatuses.has(seed.status ?? 3),
    reason: null,
    name: "Untitled Execution",
    agent: null,
    cid: null,
    target: null,
    awaitsApproval: seed.status === waitingStatus,
    approvedBy: null,
    startingTime: Date.UTC(2026, 10, 18, 10, 0),
    lastUpdateTime: Date.UTC(2026, 10, 18, 10, 0, 12),
    bookmarked: false,
    statistics: [],
    errors: [],
    console: [],
    environments: [],
    results: {},
    keys: {},
    kept: { resultBytes: 0, runTimeStatsBytes: 0, logBytes: 0 },
    ...seed,
  };
  db.executionRecords.push(record);
  return record;
}

/**
 * Has the unit let go of a workflow's execution, as a real one does half a minute after the last socket on the
 * workflow has closed: a socket that opens next is told of no execution. What the backend recorded of it stays.
 */
export function forgetExecution(db: MockDb, wid: number): void {
  delete db.executions[wid];
}

/**
 * What the service's closing job does every half minute: it closes each execution whose log shows an ending, which
 * from then on is one that has finished.
 */
export function closeEndedExecutions(db: MockDb): void {
  for (const record of db.executionRecords) if (endedStatuses.has(record.status)) record.closed = true;
}

/**
 * The key of each operator's result in the plan of a workflow, as the backend keys a saved result
 * (CacheKeyUtil.scala): it tells the operator as it is, with everything it depends on, and nothing else. Two
 * workflows give an operator the same key exactly when executing them gives it the same result.
 */
export function resultKeys(workflow: WorkflowContent, paths: Record<string, string> = {}): Record<string, string> {
  return planKeys(planOf(workflow, undefined, paths));
}

function planKeys(plan: LogicalPlan): Record<string, string> {
  const operators = new Map(plan.operators.map(operator => [operator.operatorID as string, operator]));
  const keyOf = (id: string, below: string[]): string => {
    const inputs = plan.links
      .filter(link => link.toOpId === id && !below.includes(link.fromOpId))
      .map(link => `${link.toPortId.id}<${link.fromPortId.id}:${keyOf(link.fromOpId, [...below, id])}`)
      .sort();
    return JSON.stringify([operators.get(id), inputs]);
  };
  return Object.fromEntries([...operators.keys()].map(id => [id, keyOf(id, [])]));
}

/** Whether a table is a visualization: a page of HTML in the one cell of its last row. */
const isVisualization = ({ columns }: MockTable) => columns.length === 1 && columns[0].attributeName === "html-content";

/** Whether Kubernetes reads the text as an amount of memory, such as "64Mi" or "2G". */
const isQuantity = (text: string) => /^\d+(\.\d+)?(Ki|Mi|Gi|Ti|k|M|G|T)?$/.test(text);

/** The most rows the result service gives in one page (ResultResource.MaxPageSize). */
const largestPage = 1000;

interface Client {
  send: (data: string) => void;
}

export function executionHandlers(db: MockDb) {
  const engine = ws.link(/\/wsapi\/workflow-websocket/);
  const workflowResource = (wid: number) =>
    db.resources.find(resource => resource.type === "workflow" && resource.id === wid) ?? {
      type: "workflow" as const,
      id: wid,
      ownerUid: -1,
      isPublic: false,
      grants: [],
    };
  const unitResource = (cuid: number): MockResource | undefined =>
    db.resources.find(resource => resource.type === "computing-unit" && resource.id === cuid);
  /** Whether a user may read a workflow, and so its executions (WorkflowAccess.hasReadAccess). */
  const mayRead = (wid: number, uid: number) => {
    const workflow = workflowResource(wid);
    return workflow.isPublic || privilegeOf(db, workflow, uid) !== "NONE";
  };
  /**
   * The execution whose results a request asks the result service for, if its user may read them: whoever started
   * it, and whoever may use the unit it ran on (ResultResource.requireReadable). Access to the workflow is not
   * enough. Anyone else is refused, as for an execution there is not, so that ids cannot be probed.
   */
  const readableRecord = (request: Request, eid: number): MockExecutionRecord | Response => {
    const user = signedInUser(db, request);
    if (user instanceof Response) return user;
    const record = db.executionRecords.find(each => each.eid === eid);
    const unit = record && unitResource(record.cuid);
    return record && (record.uid === user.uid || (unit !== undefined && privilegeOf(db, unit, user.uid) !== "NONE"))
      ? record
      : errorResponse(403, `you cannot read the results of execution ${eid}`);
  };
  /**
   * The execution a request asks the Dashboard what it recorded of, if its user may read it (ExecutionRecords.mayRead):
   * whoever created it, and whoever owns or was granted its workflow. Anyone else is refused, as for an execution there
   * is not.
   */
  const recordedFor = (request: Request, eid: string): MockExecutionRecord | Response => {
    const user = signedInUser(db, request);
    if (user instanceof Response) return user;
    const record = db.executionRecords.find(each => each.eid === Number(eid));
    return record && (record.uid === user.uid || privilegeOf(db, workflowResource(record.wid), user.uid) !== "NONE")
      ? record
      : errorResponse(403, `You may not read execution ${eid}.`);
  };
  /** Ends an execution that waits for approval, as nobody will approve it any more (closeUnapproved). */
  const closeUnapproved = (record: MockExecutionRecord, reason: string) =>
    Object.assign(record, { status: statusCodes.Killed, closed: true, reason, lastUpdateTime: Date.now() });
  // Who is connected to each workflow. Sockets are not records: they end with their test, not with a reset.
  const clients = new Map<number, Set<Client>>();

  function broadcast(wid: number, event: ExecutionEvent, standing = true) {
    if (standing) db.executions[wid]?.standing.push(event);
    for (const client of clients.get(wid) ?? []) client.send(JSON.stringify(event));
  }

  /** Writes into an execution's record that it is in `state`, for `reason` when one says why, as its log does. */
  function writeRecord(execution: MockExecution, state: ExecutionState, reason: string | null = null) {
    const kept = db.executionRecords.find(each => each.eid === execution.eid);
    if (kept && state in statusCodes)
      Object.assign(kept, { status: statusCodes[state], reason, lastUpdateTime: Date.now() });
  }

  function setState(wid: number, state: ExecutionState, reason: string | null = null) {
    const execution = db.executions[wid];
    execution.state = state;
    writeRecord(execution, state, reason);
    broadcast(wid, { type: "WorkflowStateEvent", state, executionId: execution.eid });
  }

  /** Executes a plan that compiled, as the unit it was handed to does, in place of the workflow's execution before. */
  async function execute(
    wid: number,
    plan: LogicalPlan,
    outputs: Record<string, MockTable | undefined>,
    record: MockExecutionRecord
  ) {
    const replaced = db.executions[wid] as MockExecution | undefined;
    if (replaced) {
      // One that has not ended is killed, which only its record says (WorkflowService.supersedeCurrentRun): the
      // open connections see the new execution take its place.
      if (!endedStates.has(replaced.state)) {
        replaced.state = "Killed";
        writeRecord(replaced, "Killed", `replaced by execution ${record.eid}`);
      }
      replaced.finish();
    }
    const execution: MockExecution = {
      eid: record.eid,
      state: "Initializing",
      standing: [],
      outputs,
      finish: () => {},
    };
    db.executions[wid] = execution;
    const ids = plan.operators.map(operator => operator.operatorID as string);
    const statistics = (state: string, done: boolean) => ({
      type: "OperatorStatisticsUpdateEvent" as const,
      operatorStatistics: Object.fromEntries(
        ids.map(id => {
          const inputs = plan.links
            .filter(link => link.toOpId === id)
            .map(link => outputs[link.fromOpId]?.rows.length ?? 0);
          const rows = (count: number) => (done ? count : 0);
          return [
            id,
            {
              operatorState: state,
              aggregatedInputRowCount: rows(inputs.reduce((sum, count) => sum + count, 0)),
              aggregatedOutputRowCount: rows(outputs[id]?.rows.length ?? 0),
              numWorkers: 1,
              reusedFromCache: false,
            },
          ];
        })
      ),
    });

    setState(wid, "Initializing");
    setState(wid, "Running");
    broadcast(wid, statistics("Running", false));
    if (db.executionMs > 0) {
      await new Promise<void>(resolve => {
        execution.finish = resolve;
        setTimeout(resolve, db.executionMs);
      });
    }
    // Killed, or replaced by a newer execution, while it ran: nothing more is said about it.
    if (db.executions[wid] !== execution || execution.state === "Killed") return;

    execution.standing = execution.standing.filter(event => event.type !== "OperatorStatisticsUpdateEvent");
    broadcast(wid, statistics("Completed", true));
    record.statistics = ids.map(id => ({
      operatorId: id,
      timestamp: Date.now(),
      inputTupleCount: plan.links
        .filter(link => link.toOpId === id)
        .reduce((sum, link) => sum + (outputs[link.fromOpId]?.rows.length ?? 0), 0),
      outputTupleCount: outputs[id]?.rows.length ?? 0,
      dataProcessingTime: 2_000_000,
      controlProcessingTime: 500_000,
      idleTime: 0,
      numWorkers: 1,
      status: 3,
    }));
    // The engine keeps the output of the operators marked for viewing, and of those nothing reads from.
    const kept = ids.filter(id => plan.opsToViewResult.includes(id) || !plan.links.some(link => link.fromOpId === id));
    record.results = {};
    record.keys = {};
    const keys = planKeys(plan);
    for (const id of kept) {
      const table = outputs[id];
      if (table) {
        record.results[id] = table;
        record.keys[id] = keys[id];
      }
    }
    // The mock computes an operator's first output alone, so each update is of an operator's output 0.
    broadcast(wid, {
      type: "WebResultUpdateEvent",
      updates: Object.fromEntries(
        Object.entries(record.results).map(([id, table]) => [
          id,
          {
            0: isVisualization(table)
              ? { mode: { type: "SetSnapshotMode" as const }, table: table.rows }
              : { mode: { type: "PaginationMode" as const }, totalNumTuples: table.rows.length },
          },
        ])
      ),
    });
    setState(wid, "Completed");
  }

  return [
    // GET /computing-unit?project= -> the units the user owns or that are shared with them, each with its status, or
    // only those in one project.
    http.get("/api/computing-unit", ({ request }) => {
      const user = signedInUser(db, request);
      if (user instanceof Response) return user;
      const project = new URL(request.url).searchParams.get("project");
      return HttpResponse.json(
        db.computingUnits.flatMap(unit => {
          const resource = db.resources.find(
            candidate => candidate.type === "computing-unit" && candidate.id === unit.cuid
          )!;
          const privilege = privilegeOf(db, resource, user.uid);
          if (privilege === "NONE" || (project !== null && resource.project !== Number(project))) return [];
          const owner = db.users.find(candidate => candidate.uid === resource.ownerUid)!;
          const { cuid, name, creationTime, status, type, resource: limits } = unit;
          return [
            {
              computingUnit: {
                cuid,
                uid: owner.uid,
                name,
                creationTime,
                type,
                uri: "",
                resource: JSON.stringify(limits),
              },
              status,
              statusReason: null,
              isOwner: owner.uid === user.uid,
              accessPrivilege: privilege,
              ownerAvatar: "",
              ownerName: owner.name,
            },
          ];
        })
      );
    }),

    // GET /computing-unit/types -> the kinds of unit this deployment makes.
    http.get("/api/computing-unit/types", () => HttpResponse.json({ typeOptions: db.unitTypes })),

    // GET /computing-unit/limits -> what a unit of the cluster may have, and how many worker nodes beside its main.
    http.get("/api/computing-unit/limits", () =>
      HttpResponse.json({
        cpuLimitOptions: ["1", "2", "4"],
        memoryLimitOptions: ["1Gi", "2Gi", "4Gi"],
        gpuLimitOptions: ["0", "1"],
        maxWorkerNodes: 4,
      })
    ),

    // GET /computing-unit/{cuid}/nodes -> its main node, then its worker nodes, each with where its pod stands, if
    // the user may use the unit; 404 if not.
    http.get<{ cuid: string }>("/api/computing-unit/:cuid/nodes", ({ request, params }) => {
      const user = signedInUser(db, request);
      if (user instanceof Response) return user;
      const cuid = Number(params.cuid);
      const unit = db.computingUnits.find(each => each.cuid === cuid);
      const resource = db.resources.find(each => each.type === "computing-unit" && each.id === cuid);
      if (!unit || !resource || !privilegeOf(db, resource, user.uid))
        return errorResponse(404, `Computing unit ${cuid} is not found.`);
      const local = unit.type === "local";
      const started = unit.creationTime;
      const main = {
        node: {
          nid: cuid * 10,
          role: "MASTER",
          cpu: unit.resource.cpuLimit,
          memory: unit.resource.memoryLimit,
          gpu: Number(unit.resource.gpuLimit) || 0,
          podName: local ? null : `computing-unit-${cuid}`,
          started,
          released: null,
        },
        phase: local ? "Running" : unit.status === "Running" ? "Running" : "Pending",
      };
      const workers = (unit.workers ?? []).map((worker, index) => ({
        node: {
          nid: cuid * 10 + index + 1,
          role: "WORKER",
          cpu: worker.cpu,
          memory: worker.memory,
          gpu: worker.gpu,
          podName: `computing-unit-${cuid}-worker-${index + 1}`,
          started,
          released: null,
        },
        phase: worker.phase,
      }));
      return HttpResponse.json([main, ...workers]);
    }),

    // POST /computing-unit/create {name, unitType, cpuLimit, ...} -> the new unit. The service refuses a type it
    // does not make, a name that is empty, and a limit it does not offer, all with 403.
    http.post("/api/computing-unit/create", async ({ request }) => {
      const user = signedInUser(db, request);
      if (user instanceof Response) return user;
      const body = (await request.json()) as {
        name: string;
        unitType: MockComputingUnit["type"];
        cpuLimit: string;
        memoryLimit: string;
        gpuLimit: string;
        jvmMemorySize: string;
        shmSize: string;
        workers?: {
          cpuLimit: string;
          memoryLimit: string;
          gpuLimit: string;
          jvmMemorySize: string;
          count?: number;
        }[];
      };
      if (!db.unitTypes.includes(body.unitType))
        return errorResponse(403, `Unit type ${body.unitType} is not supported.`);
      if (!body.name.trim()) return errorResponse(403, "Name of the computing unit cannot be empty.");
      // A unit of the cluster needs the memory of its engine and its shared memory. The service fails on one
      // that is no quantity, such as the "NaN" it takes for a unit that runs elsewhere.
      if (body.unitType === "kubernetes" && ![body.jvmMemorySize, body.shmSize].every(isQuantity))
        return errorResponse(500, "There was an error processing your request. It has been logged (ID fake).");
      // Worker nodes are only for a unit of the cluster, each row of them with an engine's memory, up to 4 in all.
      const workers = (body.workers ?? []).flatMap(row =>
        Array.from({ length: row.count ?? 1 }, () => ({
          cpu: row.cpuLimit,
          memory: row.memoryLimit,
          gpu: Number(row.gpuLimit) || 0,
          phase: "Pending",
        }))
      );
      if (body.unitType === "local" && workers.length > 0)
        return errorResponse(403, "A local computing unit is the one machine at its URI: it has no worker nodes.");
      if (workers.length > 4)
        return errorResponse(403, `A computing unit may have up to 4 worker nodes; ${workers.length} were asked for.`);
      if ((body.workers ?? []).some(row => !isQuantity(row.jvmMemorySize)))
        return errorResponse(500, "There was an error processing your request. It has been logged (ID fake).");
      // It goes into the project the Texera-Project header names, if it names one.
      const project = projectOfRequest(db, request, user.uid, "computing-unit");
      if (project instanceof Response) return project;
      const unit = addComputingUnit(db, {
        project,
        name: body.name,
        ownerUid: user.uid,
        status: body.unitType === "kubernetes" ? "Pending" : "Running",
        type: body.unitType,
        resource: { cpuLimit: body.cpuLimit, memoryLimit: body.memoryLimit, gpuLimit: body.gpuLimit },
        workers,
      });
      return HttpResponse.json({ computingUnit: { cuid: unit.cuid, name: unit.name }, status: unit.status });
    }),

    // DELETE /computing-unit/{cuid}/terminate: ends the unit, if the user owns it; anyone else gets 400.
    http.delete<{ cuid: string }>("/api/computing-unit/:cuid/terminate", ({ request, params }) => {
      const user = signedInUser(db, request);
      if (user instanceof Response) return user;
      const cuid = Number(params.cuid);
      const resource = db.resources.find(each => each.type === "computing-unit" && each.id === cuid);
      if (!resource || (resource.ownerUid !== user.uid && user.role !== "ADMIN")) {
        return errorResponse(400, "Only the owner may terminate it.");
      }
      db.computingUnits = db.computingUnits.filter(unit => unit.cuid !== cuid);
      return new HttpResponse(null, { status: 200 });
    }),

    // GET /warehouse/status -> whether the deployment has warehouses, and the user's.
    http.get("/api/warehouse/status", ({ request }) => {
      const user = signedInUser(db, request);
      if (user instanceof Response) return user;
      return HttpResponse.json({ enabled: db.warehouses !== undefined, warehouses: db.warehouses ?? [] });
    }),

    // POST /executions {wid, workflow, target?, computingUnitId, warehouseId?, ...} -> 201 {eid}: the service records
    // the execution, has its workflow compiled up to the target, and hands the plan to the unit, which starts it
    // before the answer (ExecutionCreator.create). Before any record, in this order: a request missing a part is a
    // 400; a workflow the user may not read, or a unit they may not run workflows on, a 403, and a unit that is
    // terminated a 409; a warehouse they may not name, a 400. A workflow with settings no plan can be made under, or
    // that does not compile, is a 400 too, and its execution is recorded as failed. One that an agent asks for and
    // that a person has to approve waits for that, in the place of what the agent asked for before.
    http.post("/api/executions", async ({ request }) => {
      const user = signedInUser(db, request);
      if (user instanceof Response) return user;
      const asked = (await request.json()) as Partial<CreateExecutionRequest> | null;
      const problem = requestProblem(asked ?? {});
      if (problem) return errorResponse(400, problem);
      const { wid, workflow, target, computingUnitId, warehouseId, agent } = asked as CreateExecutionRequest;
      if (!mayRead(wid, user.uid)) return errorResponse(403, `You may not read workflow ${wid}.`);
      // A unit that does not exist is one the user may not run workflows on. A terminated one is still theirs.
      const unit = unitResource(computingUnitId);
      if (!unit || privilegeOf(db, unit, user.uid) !== "WRITE")
        return errorResponse(403, `You may not run workflows on computing unit ${computingUnitId}.`);
      if (!db.computingUnits.some(each => each.cuid === computingUnitId))
        return errorResponse(409, `Computing unit ${computingUnitId} is terminated.`);
      const refused = warehouseProblem(db, warehouseId);
      if (refused) return errorResponse(400, refused);
      // A create looks at the user's executions of the workflow before it, and closes each that has ended: the
      // results of those are the ones it may reuse (ExecutionCreator's look).
      for (const earlier of db.executionRecords) {
        if (earlier.wid === wid && earlier.uid === user.uid && endedStatuses.has(earlier.status)) earlier.closed = true;
      }
      // The backend records each execution with the newest version of the workflow when it is created.
      const record = addExecutionRecord(db, {
        wid,
        vid: db.workflows.find(workflow => workflow.wid === wid)?.saves.length ?? 1,
        uid: user.uid,
        cuid: computingUnitId,
        agent: agent?.name ?? null,
        cid: agent?.askedIn?.conversation ?? null,
        target: target ?? null,
        status: createdStatus,
        startingTime: Date.now(),
        lastUpdateTime: null,
      });
      const refusedSettings = settingsProblem(workflow);
      if (refusedSettings) {
        Object.assign(record, {
          status: statusCodes.Failed,
          closed: true,
          reason: refusedSettings,
          lastUpdateTime: Date.now(),
        });
        return errorResponse(400, refusedSettings);
      }
      let plan: LogicalPlan;
      try {
        plan = planOf(workflow, target, versionPathsOf(db, workflow));
      } catch (error) {
        if (!(error instanceof WorkflowRefused)) throw error;
        Object.assign(record, {
          status: statusCodes.Failed,
          closed: true,
          reason: error.message,
          lastUpdateTime: Date.now(),
        });
        return errorResponse(400, error.message);
      }
      const { outputs, errors } = evaluate(plan, db.files);
      if (Object.keys(errors).length > 0) {
        // Closed as failed with one operator's error, the first by id, as the same one is each time.
        const first = Object.keys(errors).sort()[0];
        Object.assign(record, {
          status: statusCodes.Failed,
          closed: true,
          reason: `compile error: ${errors[first]}`,
          lastUpdateTime: Date.now(),
        });
        return HttpResponse.json(notCompiled(record.eid, errors), { status: 400 });
      }
      const start = () => void execute(wid, plan, outputs, record);
      if (agent?.awaitsApproval) {
        for (const earlier of db.executionRecords) {
          const waits = earlier.status === waitingStatus && earlier.agent === agent.name;
          if (waits && earlier.wid === wid && earlier.uid === user.uid)
            closeUnapproved(earlier, `replaced by execution ${record.eid}`);
        }
        Object.assign(record, { status: waitingStatus, awaitsApproval: true, start });
      } else start();
      return HttpResponse.json({ eid: record.eid }, { status: 201 });
    }),

    // POST /executions/{eid}/approval {approved} -> 200 {eid}: a person approves an execution that waits for it, which
    // starts it, or declines it, which ends it (ExecutionApprovals). It is theirs to answer whom it was asked for and
    // who may change the workflow; for anyone else, and for an execution there is not, 403. One that does not wait is
    // a 409.
    http.post<{ eid: string }>("/api/executions/:eid/approval", async ({ request, params }) => {
      const user = signedInUser(db, request);
      if (user instanceof Response) return user;
      const record = db.executionRecords.find(each => each.eid === Number(params.eid));
      if (!record || (record.uid !== user.uid && privilegeOf(db, workflowResource(record.wid), user.uid) !== "WRITE"))
        return errorResponse(403, `You may not approve or decline execution ${params.eid}.`);
      if (record.status !== waitingStatus)
        return errorResponse(409, `Execution ${params.eid} does not wait for approval.`);
      const { approved } = (await request.json()) as { approved: boolean };
      if (approved) {
        Object.assign(record, {
          status: createdStatus,
          awaitsApproval: false,
          approvedBy: user.name,
          startingTime: Date.now(),
        });
        record.start?.();
      } else closeUnapproved(record, `declined by ${user.name}`);
      return HttpResponse.json({ eid: record.eid });
    }),

    // POST /executions/saved-results {wid, workflow, warehouseId?} -> the results of the user's own executions of
    // the workflow that still hold for it as it is: for each operator, the newest result a closed
    // execution keeps under the operator's key, with the execution that keeps it and when that one ended
    // (SavedResultLookup.find). An operator that does not compile, and each one that depends on it, has none, and
    // neither has anyone but the user who executed. It reads, and changes nothing.
    http.post("/api/executions/saved-results", async ({ request }) => {
      const user = signedInUser(db, request);
      if (user instanceof Response) return user;
      const asked = (await request.json()) as { wid?: number; workflow?: WorkflowContent } | null;
      if (!(Number(asked?.wid) >= 1)) return errorResponse(400, "The request names no workflow.");
      const { wid, workflow } = asked as { wid: number; workflow?: WorkflowContent };
      if (typeof workflow !== "object" || workflow === null || Array.isArray(workflow))
        return errorResponse(400, "The request has no workflow.");
      if (!mayRead(wid, user.uid)) return errorResponse(403, `You do not have access to workflow ${wid}.`);
      const paths = versionPathsOf(db, workflow);
      let keys: Record<string, string>;
      try {
        keys = resultKeys(
          executablePart(workflow, evaluate(planOf(workflow, undefined, paths), db.files).errors),
          paths
        );
      } catch (error) {
        if (!(error instanceof WorkflowRefused)) throw error;
        return errorResponse(400, error.message);
      }
      const own = db.executionRecords
        .filter(each => each.wid === wid && each.uid === user.uid && each.closed)
        .sort((a, b) => b.eid - a.eid);
      return HttpResponse.json(
        Object.keys(keys)
          .sort()
          .flatMap(operatorId => {
            const record = own.find(each => operatorId in each.results && each.keys[operatorId] === keys[operatorId]);
            if (!record) return [];
            const table = record.results[operatorId];
            return [
              {
                operatorId,
                portIndex: 0,
                executionId: record.eid,
                endedAtMs: record.lastUpdateTime,
                outputMode: isVisualization(table) ? "SINGLE_SNAPSHOT" : "SET_SNAPSHOT",
                rowCount: table.rows.length,
                // The mock keeps no results as resources, so no version holds one.
                version: null,
              },
            ];
          })
      );
    }),

    // GET /executions/{wid} -> the workflow's executions, newest first, to whoever may see it; nobody else is told
    // of any (WorkflowExecutionsResource.retrieveExecutionsOfWorkflow). Each has a time, never none: when it ended,
    // or while it is open, when it took its state or was created.
    http.get<{ wid: string }>("/api/executions/:wid", ({ request, params }) => {
      const user = signedInUser(db, request);
      if (user instanceof Response) return user;
      const wid = Number(params.wid);
      if (!mayRead(wid, user.uid)) return HttpResponse.json([]);
      return HttpResponse.json(
        db.executionRecords
          .filter(record => record.wid === wid)
          .toSorted((a, b) => b.eid - a.eid)
          .map(record => ({
            eId: record.eid,
            vId: record.vid,
            cuId: record.cuid,
            whId: null,
            uId: record.uid,
            userName: db.users.find(each => each.uid === record.uid)?.name ?? "",
            avatar: null,
            agent: record.agent,
            cId: record.cid,
            target: record.target,
            approvedBy: record.approvedBy,
            status: record.status,
            reason: record.reason,
            startingTime: record.startingTime,
            completionTime: record.lastUpdateTime ?? record.startingTime,
            bookmarked: record.bookmarked,
            name: record.name,
            logLocation: null,
          }))
      );
    }),

    // GET /executions/{wid}/latest -> the workflow's latest execution, with the unit it was executed on. Someone who
    // may not read the workflow is answered 401 (validateUserCanAccessWorkflow), which signs the app out.
    http.get<{ wid: string }>("/api/executions/:wid/latest", ({ request, params }) => {
      const user = signedInUser(db, request);
      if (user instanceof Response) return user;
      const wid = Number(params.wid);
      if (!mayRead(wid, user.uid)) return errorResponse(401, "HTTP 401 Unauthorized");
      const record = db.executionRecords.findLast(each => each.wid === wid);
      if (!record) return errorResponse(403, "Executions doesn't exist");
      return HttpResponse.json({ eId: record.eid, vId: record.vid, cuId: record.cuid, status: record.status });
    }),

    // GET /executions/{eid}/state -> where the service has the execution stand, whether or not its unit shows it
    // (ExecutionRecordReader.state). One is open, whatever its log shows, until the service closes it.
    http.get<{ eid: string }>("/api/executions/:eid/state", ({ request, params }) => {
      const record = recordedFor(request, params.eid);
      if (record instanceof Response) return record;
      const answer: ExecutionStateAnswer = {
        eid: record.eid,
        status: record.status,
        open: !record.closed,
        reason: record.reason,
        timeMs: record.lastUpdateTime ?? record.startingTime,
      };
      return HttpResponse.json(answer);
    }),

    // GET /executions/{eid}/log -> {eid, entries, closing}: the states the execution's log says it took, each with the
    // errors it came with (ExecutionRecordReader.log). The mock's has the one entry that the execution failed with.
    http.get<{ eid: string }>("/api/executions/:eid/log", ({ request, params }) => {
      const record = recordedFor(request, params.eid);
      if (record instanceof Response) return record;
      const { eid, errors, lastUpdateTime, startingTime } = record;
      const failed = { seq: 1, timeMs: lastUpdateTime ?? startingTime, kind: "state", state: "FAILED", errors };
      return HttpResponse.json({ eid, entries: errors.length > 0 ? [failed] : [], closing: null });
    }),

    // GET /executions/{eid}/console?limit= -> {eid, messages, lastSeq, more}: what the execution's operators said, in
    // the order they said it (ExecutionRecordReader.console).
    http.get<{ eid: string }>("/api/executions/:eid/console", ({ request, params }) => {
      const record = recordedFor(request, params.eid);
      if (record instanceof Response) return record;
      const messages = record.console.map((message, index) => ({ seq: index + 1, ...message }));
      return HttpResponse.json({ eid: record.eid, messages, lastSeq: messages.length, more: false });
    }),

    // GET /executions/{wid}/stats/{eid} -> the execution's runtime statistics. One that has none is a 500, as
    // on the server, which then finds no document to read.
    http.get<{ wid: string; eid: string }>("/api/executions/:wid/stats/:eid", ({ request, params }) => {
      const user = signedInUser(db, request);
      if (user instanceof Response) return user;
      if (privilegeOf(db, workflowResource(Number(params.wid)), user.uid) === "NONE") return errorResponse(401, "");
      const record = db.executionRecords.find(each => each.eid === Number(params.eid));
      if (!record || record.statistics.length === 0)
        return errorResponse(500, "There was an error processing your request.");
      return HttpResponse.json(record.statistics);
    }),

    // GET /executions/{wid}/environments/{eid} -> what each operator of the execution that runs Python ran in, for
    // whoever started it or reaches the workflow (ExecutionRecords.mayRead); anyone else who may see the workflow is
    // told of none.
    http.get<{ wid: string; eid: string }>("/api/executions/:wid/environments/:eid", ({ request, params }) => {
      const user = signedInUser(db, request);
      if (user instanceof Response) return user;
      const workflow = workflowResource(Number(params.wid));
      if (privilegeOf(db, workflow, user.uid) === "NONE") return errorResponse(401, "");
      const record = db.executionRecords.find(
        each => each.eid === Number(params.eid) && each.wid === Number(params.wid)
      );
      if (!record) return errorResponse(404, `Workflow ${params.wid} has no execution ${params.eid}.`);
      const mayRead = record.uid === user.uid || reaches(db, workflow, user.uid);
      return HttpResponse.json(mayRead ? record.environments : []);
    }),

    // GET /results/workflows/{wid}/latest-execution -> {eid}: the newest execution of the workflow that the user
    // started and the service has closed, however it ended, or 404 (ResultResource.getLatestExecution). One that
    // nobody approved never started.
    http.get<{ wid: string }>("/api/results/workflows/:wid/latest-execution", ({ request, params }) => {
      const user = signedInUser(db, request);
      if (user instanceof Response) return user;
      const wid = Number(params.wid);
      const own = db.executionRecords.filter(
        each => each.wid === wid && each.uid === user.uid && each.closed && !each.awaitsApproval
      );
      if (own.length === 0) return errorResponse(404, `you have no finished execution of workflow ${wid}`);
      return HttpResponse.json({ eid: Math.max(...own.map(each => each.eid)) });
    }),

    // GET /results/workflows/{wid}/kept -> the results the workflow keeps that the user may read, each with its
    // versions, newest first (ResultResource.getKeptResults). The mock keeps no results as resources: it answers none
    // to whoever may read the workflow.
    http.get<{ wid: string }>("/api/results/workflows/:wid/kept", ({ request, params }) => {
      const user = signedInUser(db, request);
      if (user instanceof Response) return user;
      const wid = Number(params.wid);
      if (!mayRead(wid, user.uid)) return errorResponse(403, `You do not have access to workflow ${wid}.`);
      return HttpResponse.json([]);
    }),

    // GET /results/executions/{eid} -> the results the execution keeps, each with how it was written and no count of
    // its rows, which is not recorded (ResultResource.getResults in result-service/).
    http.get<{ eid: string }>("/api/results/executions/:eid", ({ request, params }) => {
      const record = readableRecord(request, Number(params.eid));
      if (record instanceof Response) return record;
      return HttpResponse.json(
        Object.keys(record.results)
          .sort()
          .map(operatorId => ({
            operatorId,
            portIndex: 0,
            outputMode: isVisualization(record.results[operatorId]) ? "SINGLE_SNAPSHOT" : "SET_SNAPSHOT",
            rowCount: null,
          }))
      );
    }),

    // GET /results/executions/{eid}/operators/{operatorId}/pages?port&pageIndex&pageSize -> {table, schema, rowCount}:
    // one page of a result, pages counting from 1, with how many rows the whole result has (ResultResource.getPage). A
    // page out of bounds is a 400, and an output that kept no result a 404: the mock keeps an operator's output 0.
    http.get<{ eid: string; operatorId: string }>(
      "/api/results/executions/:eid/operators/:operatorId/pages",
      ({ request, params }) => {
        const record = readableRecord(request, Number(params.eid));
        if (record instanceof Response) return record;
        const asked = new URL(request.url).searchParams;
        const port = Number(asked.get("port") ?? 0);
        const pageIndex = Number(asked.get("pageIndex") ?? 1);
        const pageSize = Number(asked.get("pageSize") ?? 10);
        if (!(pageIndex >= 1) || !(pageSize >= 1) || pageSize > largestPage)
          return errorResponse(400, "the page or column range is out of bounds");
        const table = port === 0 ? (record.results[params.operatorId] as MockTable | undefined) : undefined;
        if (!table) return errorResponse(404, `no result for operator ${params.operatorId}, port ${port}`);
        return HttpResponse.json({
          table: table.rows.slice((pageIndex - 1) * pageSize, pageIndex * pageSize),
          schema: table.columns,
          rowCount: table.rows.length,
        });
      }
    ),

    // POST /executions/update_execution_name {wid, eId, executionName}, by someone who may change the workflow.
    http.post("/api/executions/update_execution_name", async ({ request }) => {
      const user = signedInUser(db, request);
      if (user instanceof Response) return user;
      const { wid, eId, executionName } = (await request.json()) as { wid: number; eId: number; executionName: string };
      if (privilegeOf(db, workflowResource(wid), user.uid) !== "WRITE")
        return errorResponse(403, "No sufficient access privilege.");
      const record = db.executionRecords.find(each => each.eid === eId);
      if (record) record.name = executionName;
      return new HttpResponse(null, { status: 204 });
    }),

    // PUT /executions/set_execution_bookmarks {wid, eIds, isBookmarked}. isBookmarked is what the executions were:
    // true takes their bookmark away (WorkflowExecutionsResource.setExecutionAreBookmarked).
    http.put("/api/executions/set_execution_bookmarks", async ({ request }) => {
      const user = signedInUser(db, request);
      if (user instanceof Response) return user;
      const { wid, eIds, isBookmarked } = (await request.json()) as {
        wid: number;
        eIds: number[];
        isBookmarked: boolean;
      };
      if (privilegeOf(db, workflowResource(wid), user.uid) !== "WRITE")
        return errorResponse(403, "No sufficient access privilege.");
      for (const record of db.executionRecords) if (eIds.includes(record.eid)) record.bookmarked = !isBookmarked;
      return new HttpResponse(null, { status: 204 });
    }),

    // PUT /executions/delete_executions {wid, eIds}, by someone who may change the workflow.
    http.put("/api/executions/delete_executions", async ({ request }) => {
      const user = signedInUser(db, request);
      if (user instanceof Response) return user;
      const { wid, eIds } = (await request.json()) as { wid: number; eIds: number[] };
      if (privilegeOf(db, workflowResource(wid), user.uid) !== "WRITE")
        return errorResponse(403, "No sufficient access privilege.");
      db.executionRecords = db.executionRecords.filter(record => !eIds.includes(record.eid));
      return new HttpResponse(null, { status: 204 });
    }),

    engine.addEventListener("connection", ({ client }) => {
      const wid = Number(client.url.searchParams.get("wid"));
      const cuid = Number(client.url.searchParams.get("cuid"));
      const token = client.url.searchParams.get("access-token") ?? "";
      const user = signedInUser(db, new Request(client.url, { headers: { Authorization: `Bearer ${token}` } }));
      const unit = unitResource(cuid);
      // What the gateway tells the unit its user may do on it (ServletAwareConfigurator).
      const access = user instanceof Response || !unit ? "NONE" : privilegeOf(db, unit, user.uid);
      if (access === "NONE") {
        // The gateway lets through no one whose token it cannot read or who may not use the unit
        // (AccessControlResource.checkComputingUnitAccess), and the unit closes a socket that comes without its
        // word (WorkflowWebsocketResource.myOnOpen): the socket closes before it opens, and is told nothing.
        client.close(1008, "A computing unit is reached through the gateway.");
        return;
      }
      const connected = clients.get(wid) ?? new Set<Client>();
      clients.set(wid, connected.add(client));
      // Every connection starts with the state of no execution; where a running execution stands follows it, once
      // the unit has read it, and the cluster's status ends what a new connection is told
      // (WorkflowWebsocketResource.myOnOpen).
      client.send(JSON.stringify({ type: "WorkflowStateEvent", state: "Uninitialized" }));
      let open = true;
      const tellWhatItHolds = () => {
        if (!open) return;
        for (const event of db.executions[wid]?.standing ?? []) client.send(JSON.stringify(event));
        client.send(JSON.stringify({ type: "ClusterStatusUpdateEvent", numWorkers: 1 }));
      };
      if (db.unitReadsMs > 0) setTimeout(tellWhatItHolds, db.unitReadsMs);
      else tellWhatItHolds();
      // A refusal goes to whoever asked, and to no one else: the execution is as it was.
      const refuse = (message: string, request?: string, executionId?: number) => {
        const refusal: ExecutionEvent = { type: "RequestRefusedEvent", request, executionId, message };
        client.send(JSON.stringify(refusal));
      };

      client.addEventListener("close", () => {
        open = false;
        connected.delete(client);
      });
      client.addEventListener("message", event => {
        let frame: { type?: unknown } | null;
        try {
          frame = JSON.parse(event.data as string) as { type?: unknown } | null;
        } catch {
          frame = null;
        }
        const request = (frame ?? {}) as ExecutionRequest;
        const execution = db.executions[wid] as MockExecution | undefined;
        switch (request.type) {
          case "HeartBeatRequest":
            client.send(JSON.stringify({ type: "HeartBeatResponse" }));
            return;
          case "WorkflowPauseRequest":
          case "WorkflowResumeRequest":
          case "WorkflowKillRequest": {
            // A command is its sender's to make only with WRITE on the unit, and is for the execution it names,
            // which must be the one the unit holds. One that has ended stays as it ended, whatever is asked.
            const { type, executionId } = request;
            if (access !== "WRITE") {
              refuse("You do not have write access to the computing unit.", type, executionId);
            } else if (execution?.eid !== executionId) {
              refuse(`Execution ${executionId} is not running here.`, type, executionId);
            } else if (endedStates.has(execution.state)) {
              return;
            } else if (type === "WorkflowKillRequest") {
              setState(wid, "Killed", "killed by the user");
              execution.finish();
            } else if (type === "WorkflowPauseRequest" && execution.state === "Running") {
              setState(wid, "Paused");
            } else if (type === "WorkflowResumeRequest" && execution.state === "Paused") {
              setState(wid, "Running");
            }
            return;
          }
          case "ResultPaginationRequest": {
            const { requestID, operatorID, portIndex, pageIndex, pageSize } = request;
            // An operator's first output is the only one the mock computes: another has no rows.
            const table = (portIndex === 0 ? execution?.outputs[operatorID] : undefined) ?? { columns: [], rows: [] };
            const answer: ExecutionEvent = {
              type: "PaginatedResultEvent",
              requestID,
              operatorID,
              pageIndex,
              table: table.rows.slice((pageIndex - 1) * pageSize, pageIndex * pageSize),
              schema: table.columns,
            };
            // A page goes to whoever asked for it, not to everyone.
            client.send(JSON.stringify(answer));
            return;
          }
          default: {
            // A frame that reads as no request the unit takes, such as a start, which only the service makes. It is
            // named by the type it gives only when that reads as the name of a type (typeNamedBy).
            const kind =
              typeof frame?.type === "string" && /^[A-Za-z][A-Za-z0-9]{0,63}$/.test(frame.type)
                ? frame.type
                : undefined;
            refuse(kind ? `The request could not be read as a ${kind}.` : "The request could not be read.", kind);
          }
        }
      });
    }),
  ];
}
