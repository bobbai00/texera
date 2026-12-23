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

// How the agent has a workflow executed: the Dashboard service creates the execution of the workflow as it stands,
// up to a result or whole, and has the computing unit start it; the unit is then asked to wait for it and answers
// with what each operation gave. Executions of one workflow are made one after another.

import { createAuthHeaders, createUnitHeaders } from "../../api/auth-api";
import { getBackendConfig } from "../../api/backend-api";
import { chatAgentName } from "../../chat/chat";
import { env } from "../../config/env";
import {
  adaptCreateExecutionFailure,
  adaptLegacySyncExecutionResult,
  parseCreateExecutionResponse,
  type AskedIn,
  type CreateExecutionRequest,
  type SyncWaitRequest,
} from "../../api/execution-api";
import type { WorkflowContent } from "../../types/workflow";
import {
  WorkflowFatalErrorType,
  WorkflowExecutionState,
  type WorkflowExecutionSummary,
  type WorkflowFatalError,
} from "../../types/execution";
import { DEFAULT_AGENT_SETTINGS } from "../../types/agent";
import { createLogger } from "../../logger";

const log = createLogger("ExecutionTools");

export interface ExecutionConfig {
  userToken: string;
  workflowId: number;
  computingUnitId?: number;
  // The warehouse the user picked in the UI; forwarded alongside computingUnitId so
  // the run writes into their own warehouse rather than shared storage (#7751).
  warehouseId?: number;
  // The person's message the agent answers, in a chat: the execution is recorded as asked for in it.
  askedIn?: AskedIn;
  maxOperatorResultCharLimit?: number;
  maxOperatorResultCellCharLimit?: number;
  executionTimeoutMs?: number;
}

/**
 * FIFO async lock used to serialize workflow executions per workflow id.
 *
 * `acquire()` resolves with a release function once prior holders have
 * released. Callers must invoke the release in a `finally` to avoid
 * deadlocking subsequent waiters.
 */
class AsyncMutex {
  private queue: Promise<void> = Promise.resolve();

  async acquire(): Promise<() => void> {
    let release: () => void;
    const currentQueue = this.queue;

    this.queue = new Promise<void>(resolve => {
      release = resolve;
    });

    await currentQueue;

    return release!;
  }
}

const workflowMutexes = new Map<number, AsyncMutex>();

export function getWorkflowMutex(workflowId: number): AsyncMutex {
  let mutex = workflowMutexes.get(workflowId);
  if (!mutex) {
    mutex = new AsyncMutex();
    workflowMutexes.set(workflowId, mutex);
  }
  return mutex;
}

export function makeExecutionFailure(message: string, operatorId: string): WorkflowFatalError {
  const now = Date.now();
  return {
    type: { name: WorkflowFatalErrorType.EXECUTION_FAILURE },
    timestamp: { seconds: Math.floor(now / 1000), nanos: (now % 1000) * 1_000_000 },
    message,
    details: "",
    operatorId,
    workerId: "",
  };
}

/**
 * What is executed: the workflow as it stands, the result it is executed up to, and the operations that executes; and
 * who approved it.
 */
export interface ExecutedWorkflow {
  workflow: WorkflowContent;
  /** The id of the result to execute up to; none for the whole workflow. */
  target?: string;
  /** The operations the execution executes, whose results the unit answers with. */
  operationIds: string[];
  /** The uid of whoever approved the execution, where someone was asked. */
  approverUid?: number;
}

/**
 * Runs the workflow as the user, in two calls: the Dashboard service creates the execution and has
 * its computing unit start it, and the unit is then asked to wait for that execution, by its id,
 * and answers with its results. The Dashboard is asked with the user's token, which it verifies.
 * The unit verifies no token: it is told the user's id, the one the token names.
 *
 * The unit is asked only once the Dashboard has answered with the execution: not when it refuses
 * the create, not when the workflow does not compile, not when the unit does not start the
 * execution, and not when the tool call was stopped meanwhile.
 */
export async function executeWorkflowHttp(
  config: ExecutionConfig,
  { workflow, target, operationIds, approverUid }: ExecutedWorkflow,
  options: { abortSignal?: AbortSignal } = {}
): Promise<{ summary: WorkflowExecutionSummary; executionId?: number }> {
  const backendConfig = getBackendConfig();

  const computingUnitId = config.computingUnitId ?? 0;

  // In k8s each computing unit is a separate pod, so the endpoint varies per cuid.
  const executionEndpoint = env.EXECUTION_ENDPOINT_TEMPLATE
    ? env.EXECUTION_ENDPOINT_TEMPLATE.replace("{cuid}", String(computingUnitId))
    : backendConfig.executionEndpoint;

  const timeoutSeconds = config.executionTimeoutMs
    ? Math.ceil(config.executionTimeoutMs / 1000)
    : Math.ceil(DEFAULT_AGENT_SETTINGS.executionTimeoutMs / 1000);

  const post = (
    url: string,
    headers: Record<string, string>,
    body: CreateExecutionRequest | SyncWaitRequest
  ): Promise<Response> =>
    fetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal: options.abortSignal,
    });

  let created: number | undefined;
  try {
    const createUrl = `${backendConfig.apiEndpoint}/api/executions`;
    const createRequest: CreateExecutionRequest = {
      wid: config.workflowId,
      executionName: "agent-execution",
      workflow,
      computingUnitId,
      warehouseId: config.warehouseId,
      emailNotificationEnabled: false,
      ...(target !== undefined && { target }),
      agent: { name: chatAgentName, ...(config.askedIn && { askedIn: config.askedIn }) },
      ...(approverUid !== undefined && { approverUid }),
    };

    log.debug({ url: createUrl, computingUnitId, target }, "creating execution");
    const createResponse = await post(createUrl, createAuthHeaders(config.userToken), createRequest);

    if (!createResponse.ok) {
      const failure = adaptCreateExecutionFailure(
        createResponse.status,
        createResponse.statusText,
        await createResponse.text(),
        workflow
      );
      log.info({ status: createResponse.status, state: failure.state }, "execution not created or not started");
      return { summary: failure };
    }

    const execution = parseCreateExecutionResponse(await createResponse.json());
    created = execution.eid;

    // The unit has started the execution by the time the create answers, so a stop that arrived
    // meanwhile does not undo the start: it ends the tool call here, and the unit is not asked to
    // wait for an execution nobody reads the results of.
    options.abortSignal?.throwIfAborted();

    // The wait carries the same stop signal as the create: a stop ends the wait, and leaves the
    // execution to its unit.
    const waitUrl = `${executionEndpoint}/api/execution/${execution.eid}/wait`;
    const waitRequest: SyncWaitRequest = {
      targetOperatorIds: operationIds,
      timeoutSeconds,
      maxOperatorResultCharLimit:
        config.maxOperatorResultCharLimit ?? DEFAULT_AGENT_SETTINGS.maxOperatorResultCharLimit,
      maxOperatorResultCellCharLimit:
        config.maxOperatorResultCellCharLimit ?? DEFAULT_AGENT_SETTINGS.maxOperatorResultCellCharLimit,
    };

    log.debug(
      {
        url: waitUrl,
        maxOperatorResultCharLimit: waitRequest.maxOperatorResultCharLimit,
        maxOperatorResultCellCharLimit: waitRequest.maxOperatorResultCellCharLimit,
      },
      "waiting for execution"
    );
    const waitResponse = await post(waitUrl, createUnitHeaders(config.userToken), waitRequest);

    if (!waitResponse.ok) {
      const errorText = await waitResponse.text();
      throw new Error(
        `Waiting for execution ${execution.eid} failed: ${waitResponse.status} ${waitResponse.statusText} - ${errorText}`
      );
    }

    return { summary: adaptLegacySyncExecutionResult(await waitResponse.json()), executionId: execution.eid };
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") {
      throw error;
    }
    log.error({ err: error }, "execution failed");
    return {
      summary: {
        state: WorkflowExecutionState.ERROR,
        operators: {},
        errors: [makeExecutionFailure(error instanceof Error ? error.message : "Unknown error", "")],
      },
      // An execution that was created is the one that failed, whatever failed after its create.
      executionId: created,
    };
  }
}
