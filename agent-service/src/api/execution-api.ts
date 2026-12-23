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

import { z } from "zod";
import {
  ConsoleMessageType,
  OperatorState,
  WorkflowExecutionState,
  WorkflowFatalErrorType,
  type ConsoleMessageSummary,
  type IndexedTuple,
  type OperatorExecutionSummary,
  type WebOutputMode,
  type WorkflowExecutionSummary,
  type WorkflowFatalError,
} from "../types/execution";
import type { WorkflowContent as SentWorkflow } from "./v1/gen";

function makeWorkflowError(type: WorkflowFatalErrorType, message: string, operatorId: string): WorkflowFatalError {
  const now = Date.now();
  return {
    type: { name: type },
    timestamp: { seconds: Math.floor(now / 1000), nanos: (now % 1000) * 1_000_000 },
    message,
    details: "",
    operatorId,
    workerId: "",
  };
}

/** The chat message a run is asked for in: the chat, and the message's place in it. Mirrors amber's `AskedIn`. */
export interface AskedIn {
  conversation: number;
  seq: number;
}

/** The agent that asks for a run. Mirrors amber's `AskingAgent`. */
export interface AskingAgent {
  name: string;
  // The person's message the agent answers by asking for the run, which the run is recorded as asked in.
  askedIn?: AskedIn;
}

/** The body of `POST /api/executions` on the Dashboard service. Mirrors amber's `CreateExecutionRequest`. */
export interface CreateExecutionRequest {
  wid: number;
  executionName: string;
  // The workflow as it stands in its room, with its settings, as the app sends it.
  workflow: SentWorkflow;
  // The id of the result to execute up to: the services execute the operation that makes it and
  // every one it reads from. Left out to execute the whole workflow.
  target?: string;
  computingUnitId: number;
  // The user's warehouse the run writes into: required while per-user warehouses are enabled,
  // refused while they are disabled.
  warehouseId?: number;
  emailNotificationEnabled: boolean;
  agent: AskingAgent;
  // Who approved the run, where the agent asked someone: one who may write in the chat it is asked in.
  approverUid?: number;
}

/**
 * The body of a create's 201 answer. Mirrors amber's `CreateExecutionResponse`: the execution the
 * Dashboard created, which its computing unit has started by the time the create answers.
 */
export interface CreateExecutionResponse {
  eid: number;
}

/**
 * The body of `POST /api/execution/{eid}/wait` on a computing unit. Mirrors amber's
 * `SyncWaitRequest`: wait for execution `eid`, which the Dashboard started on the unit, and answer
 * with what it produced. The request says who asks in its `x-user-id` header and carries no token:
 * a unit verifies none. The unit answers with the legacy sync-execution result, which
 * `adaptLegacySyncExecutionResult` reads; a wait for an execution it holds no run of is answered
 * in that shape too, as an error that says why.
 */
export interface SyncWaitRequest {
  // The operators whose results are answered.
  targetOperatorIds: string[];
  timeoutSeconds: number;
  maxOperatorResultCharLimit: number;
  maxOperatorResultCellCharLimit: number;
}

const createdExecutionSchema = z.object({
  eid: z.number().int().positive(),
});

/** Reads a create's 201 answer. Throws when it names no execution. */
export function parseCreateExecutionResponse(input: unknown): CreateExecutionResponse {
  const parsed = createdExecutionSchema.safeParse(input);
  if (!parsed.success) {
    throw new Error(`Invalid create-execution response: ${parsed.error.message}`);
  }
  return parsed.data;
}

// A WorkflowFatalError as the Dashboard writes one. Only its message is read: an operator's error
// is listed under the operator's id.
const compileErrorSchema = z.object({ message: z.string() });

// The body of a create that the Dashboard does not serve, as `adaptCreateExecutionFailure` reads it.
const createFailureSchema = z.object({
  message: z.string(),
  operatorErrors: z.record(compileErrorSchema).optional(),
});

function parseJsonOrUndefined(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/**
 * The ids of the operations `workflow` executes, each after those whose results it reads, otherwise
 * in the workflow's order.
 */
function upstreamFirst(workflow: SentWorkflow): string[] {
  const executed = workflow.operations.filter(operation => operation.disabled !== true).map(operation => operation.id);
  const makers = new Map(workflow.results.map(result => [result.id, result.operation]));
  const ordered: string[] = [];
  const visiting = new Set<string>();
  const place = (operatorId: string): void => {
    if (ordered.includes(operatorId) || visiting.has(operatorId)) {
      return;
    }
    visiting.add(operatorId);
    for (const read of workflow.reads) {
      const maker = makers.get(read.resource);
      if (read.operation === operatorId && maker !== undefined && executed.includes(maker)) place(maker);
    }
    visiting.delete(operatorId);
    ordered.push(operatorId);
  };
  executed.forEach(place);
  return ordered;
}

/**
 * The summary of a create of `workflow` that the Dashboard did not answer with an execution: any
 * status but 2xx.
 *
 * A workflow that does not compile is a compilation failure (amber's `CreateExecutionFailure`):
 * the answer holds the first error of each operator that has one, keyed by the operator's id, in
 * no order, and the Dashboard has recorded the execution as failed. The errors are listed in the
 * workflow's order, an operator before those downstream of it, so that the cause of a chain of errors
 * comes first. Any other answer is an error that names the status and what the Dashboard said:
 * the message of its `{code, message}`, or else the body as it is, such as a proxy's. A create
 * also hands the execution to its computing unit, so such an answer may be about the start: the
 * unit refused it (409), could not be reached (503), or did not say whether it started it (504).
 */
export function adaptCreateExecutionFailure(
  status: number,
  statusText: string,
  body: string,
  workflow: SentWorkflow
): WorkflowExecutionSummary {
  const failure = createFailureSchema.safeParse(parseJsonOrUndefined(body));
  const operatorErrors = failure.success ? (failure.data.operatorErrors ?? {}) : {};
  const withErrors = Object.keys(operatorErrors);
  const executed = upstreamFirst(workflow).filter(operatorId => withErrors.includes(operatorId));
  const others = withErrors.filter(operatorId => !executed.includes(operatorId)).sort();
  const compilationErrors = [...executed, ...others].map(operatorId =>
    makeWorkflowError(WorkflowFatalErrorType.COMPILATION_ERROR, operatorErrors[operatorId].message, operatorId)
  );
  if (compilationErrors.length > 0) {
    return { state: WorkflowExecutionState.COMPILATION_FAILED, operators: {}, errors: compilationErrors };
  }

  const reason = failure.success ? failure.data.message : body;
  const answer = [`${status} ${statusText}`.trim(), reason.trim()].filter(Boolean).join(" - ");
  return {
    state: WorkflowExecutionState.ERROR,
    operators: {},
    errors: [makeWorkflowError(WorkflowFatalErrorType.EXECUTION_FAILURE, `Execution request failed: ${answer}`, "")],
  };
}

/**
 * TEMPORARY BACKEND COMPATIBILITY LAYER.
 *
 * The schemas and inferred wire-format types below exist only to validate and
 * convert the backend's current execution response. They MUST NOT be reused
 * outside this file; all other code must use the canonical types from
 * `types/execution`. Remove this compatibility layer once backend execution is
 * refactored to return the canonical model.
 *
 * TypeScript types are erased at runtime, so Zod validates the untrusted JSON
 * response before it enters the canonical agent-service execution model.
 */
// Console messages are auxiliary, so an unrecognized type (a proto value added
// after this mirror, or ScalaPB's "UNRECOGNIZED") must not reject the whole
// response: the type is validated as text and unknown ones are dropped below.
const legacyConsoleMessageSchema = z.object({
  msgType: z.string(),
  title: z.string().default(""),
  message: z.string(),
});

const legacyResultModeSchema = z.enum(["table", "visualization"]);
type LegacyResultMode = z.output<typeof legacyResultModeSchema>;

const legacyResultModeToWebOutputMode = {
  table: { type: "PaginationMode" },
  visualization: { type: "SetSnapshotMode" },
} satisfies Record<LegacyResultMode, WebOutputMode>;

// Only the fields the adapter reads are validated; zod strips the rest
// (inputTuples, inputPortShapes, displayedRows, truncated, warnings), so the
// backend can change them without failing executions.
const legacyOperatorInfoSchema = z.object({
  state: z.string(),
  outputTuples: z.number(),
  resultMode: legacyResultModeSchema,
  result: z.array(z.record(z.unknown())).nullish(),
  totalRowCount: z.number().int().nonnegative().nullish(),
  consoleLogs: z.array(legacyConsoleMessageSchema).nullish(),
  error: z.string().nullish(),
});

const legacySyncExecutionResultSchema = z.object({
  success: z.boolean(),
  state: z.string(),
  operators: z.record(legacyOperatorInfoSchema),
  errors: z.array(z.string()).nullish(),
});

const internalResultKeys = new Set(["__row_index__", "__is_visualization__"]);
const operatorStates = new Set<string>(Object.values(OperatorState));
const workflowStates = new Set<string>(Object.values(WorkflowExecutionState));
const consoleMessageTypes = new Set<string>(Object.values(ConsoleMessageType));

function normalizeOperatorState(state: string): OperatorState {
  return operatorStates.has(state) ? (state as OperatorState) : OperatorState.UNKNOWN;
}

// Keep the legacy boolean at the wire boundary: canonical consumers use state alone,
// so an unclean legacy completion must become an explicit failure state.
function normalizeWorkflowState(state: string, success: boolean): WorkflowExecutionState {
  const normalized = workflowStates.has(state) ? (state as WorkflowExecutionState) : WorkflowExecutionState.UNKNOWN;
  return !success && normalized === WorkflowExecutionState.COMPLETED ? WorkflowExecutionState.FAILED : normalized;
}

function normalizeCellValue(value: unknown): unknown {
  if (value === null) return null;
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);

  const serialized = JSON.stringify(value);
  return serialized === undefined ? String(value) : serialized;
}

function legacyRowToTuple(row: Record<string, unknown>, fallbackIndex: number): IndexedTuple {
  const rowIndexValue = row["__row_index__"];
  if (rowIndexValue !== undefined && (!Number.isInteger(rowIndexValue) || (rowIndexValue as number) < 0)) {
    throw new Error(`Invalid __row_index__ for sampled row ${fallbackIndex}`);
  }
  const rowIndex = rowIndexValue === undefined ? fallbackIndex : (rowIndexValue as number);
  const entries = Object.entries(row).filter(([name]) => !internalResultKeys.has(name));

  return [
    rowIndex,
    {
      schema: {
        attributes: entries.map(([attributeName]) => ({ attributeName, attributeType: "string" })),
      },
      fields: entries.map(([, value]) => normalizeCellValue(value)),
    },
  ];
}

function adaptConsoleMessages(
  consoleLogs: ReadonlyArray<z.output<typeof legacyConsoleMessageSchema>> | null | undefined
): ReadonlyArray<ConsoleMessageSummary> | undefined {
  const messages = (consoleLogs ?? []).flatMap(message =>
    consoleMessageTypes.has(message.msgType) ? [{ ...message, msgType: message.msgType as ConsoleMessageType }] : []
  );
  return messages.length > 0 ? messages : undefined;
}

function adaptOperatorInfo(
  operatorId: string,
  operator: z.output<typeof legacyOperatorInfoSchema>
): OperatorExecutionSummary {
  const resultSummary =
    operator.result == null
      ? undefined
      : {
          resultMode: legacyResultModeToWebOutputMode[operator.resultMode],
          sampleTuples: operator.result.map(legacyRowToTuple),
          totalTuplesCount: operator.totalRowCount ?? operator.outputTuples,
        };

  const consoleMessages = adaptConsoleMessages(operator.consoleLogs);
  const errorMessages = operator.error
    ? [makeWorkflowError(WorkflowFatalErrorType.EXECUTION_FAILURE, operator.error, operatorId)]
    : [];

  return {
    state: normalizeOperatorState(operator.state),
    errorMessages,
    resultSummary,
    consoleMessages,
    outputTuples: operator.outputTuples,
  };
}

/**
 * Compatibility boundary for the current Scala sync-execution response.
 *
 * The backend is intentionally left on its legacy contract in this change. Its execution
 * result model will be redesigned and refactored separately; remove these legacy schemas
 * and this adapter once that backend work lands.
 */
export function adaptLegacySyncExecutionResult(input: unknown): WorkflowExecutionSummary {
  const parsed = legacySyncExecutionResultSchema.safeParse(input);
  if (!parsed.success) {
    throw new Error(`Invalid legacy sync-execution response: ${parsed.error.message}`);
  }

  const legacy = parsed.data;
  const operators = Object.fromEntries(
    Object.entries(legacy.operators).map(([operatorId, operator]) => [
      operatorId,
      adaptOperatorInfo(operatorId, operator),
    ])
  );

  // A unit runs a plan the Dashboard compiled, so what it reports is a failure of the run. An error
  // it reports more than once, as when several workers fail alike, is listed once.
  const errors = [...new Set(legacy.errors ?? [])].map(message =>
    makeWorkflowError(WorkflowFatalErrorType.EXECUTION_FAILURE, message, "")
  );

  return {
    state: normalizeWorkflowState(legacy.state, legacy.success),
    operators,
    errors,
  };
}
