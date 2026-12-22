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

// The execution of a workflow by the agent: `execute_workflow`, and the one execution that follows a batch of
// `edit_workflow`. An execution sends the workflow as it stands in its room, up to one result or whole: up to a
// result, it executes the operation that makes the result and every operation that one reads from. The results the
// workflow keeps are stored, and the one an execution is for; another's rows are counted only. Of an operation, the
// unit stores its first result alone. So an execution's answer gives each operation's rows, and the columns and
// records of the result it was for; of a workflow executed whole, those of its last operations that it keeps.

import { z } from "zod";
import { tool } from "ai";
import {
  createErrorResult,
  formatOperatorRecords,
  formatOperatorShape,
  getOperatorErrorText,
  wordsForModel,
  type RichToolResult,
} from "./tools-utility";
import type { WorkflowState } from "../workflow-state";
import type { WorkflowContent } from "../../types/workflow";
import {
  OperatorState,
  WorkflowFatalErrorType,
  WorkflowExecutionState,
  type OperatorExecutionSummary,
  type WorkflowFatalError,
} from "../../types/execution";
import { WorkflowSystemMetadata } from "../util/workflow-system-metadata";
import { validateOperation } from "../util/operation-validation";
import { executedOperations, isExecuted, makerOf, readersOf, resultsOf, upstreamOf } from "../util/workflow-graph";
import { DEFAULT_AGENT_SETTINGS } from "../../types/agent";
import type { Approved } from "../approvals";
import {
  executeWorkflowHttp,
  getWorkflowMutex,
  makeExecutionFailure,
  type ExecutionConfig,
} from "./workflow-execution-http";

export type { ExecutionConfig } from "./workflow-execution-http";

export const TOOL_NAME_EXECUTE_WORKFLOW = "execute_workflow";

/** What an execution gave, in the words the agent reads, with the execution's id where one was created. */
export interface ExecutionOutcome {
  text: string;
  executionId?: number;
}

/** What an execution is asked for. */
export interface ExecutionRequest {
  /** The id of the result to execute up to. The whole workflow, when none is named. */
  target?: string;
  /** Operations that were written and that the execution does not reach, for the answer to say. */
  leftOut?: string[];
  /** The uid of whoever approved the execution, where someone was asked. */
  approverUid?: number;
}

function formatExecutionError(
  operatorErrors?: ReadonlyArray<{ operatorId: string; error: string }>,
  generalErrors: ReadonlyArray<WorkflowFatalError> = []
): string {
  const lines: string[] = ["Execution failed due to the following error:"];

  const isCompilationError = (error: WorkflowFatalError) =>
    error.type.name === WorkflowFatalErrorType.COMPILATION_ERROR;
  const compilationErrors = generalErrors.filter(isCompilationError);
  const otherErrors = generalErrors.filter(error => !isCompilationError(error));

  if (compilationErrors.length > 0) {
    lines.push("Compilation error:");
    for (const error of compilationErrors) {
      // A compilation error found on an operation names it, as an execution error does.
      lines.push(error.operatorId ? `  ${error.operatorId}: ${error.message}` : `  ${error.message}`);
    }
  }

  if (operatorErrors && operatorErrors.length > 0) {
    lines.push("Execution error:");
    for (const { operatorId, error } of operatorErrors) {
      lines.push(`  ${operatorId}: ${error}`);
    }
  }

  if (otherErrors.length > 0) {
    lines.push("Error:");
    for (const error of otherErrors) {
      lines.push(`  ${error.message}`);
    }
  }

  return lines.join("\n");
}

/**
 * What an execution is asked for after a batch wrote some operations: up to the first result of the batch's last
 * operation. That is the last written of the operations an execution can go up to, those it executes that make a
 * result, that no other of them reads from, directly or through others. None where the batch wrote no such operation.
 */
export function requestAfterEdit(content: WorkflowContent, written: string[]): ExecutionRequest | undefined {
  const reachable = written.filter(operationId => {
    const operation = content.operations.find(each => each.id === operationId);
    return operation !== undefined && isExecuted(operation) && resultsOf(content, operationId).length > 0;
  });
  // Only an operation the execution can go up to makes another one not the last, and only through operations it
  // executes: a disabled one reads nothing then.
  const readByBatch = new Set(
    reachable.flatMap(operationId =>
      [...upstreamOf(content, operationId, isExecuted)].filter(upstream => upstream !== operationId)
    )
  );
  const chosen = reachable.filter(operationId => !readByBatch.has(operationId)).at(-1);
  if (chosen === undefined) return undefined;
  const target = resultsOf(content, chosen)[0].id;
  const reached = new Set(executedOperations(content, target));
  const leftOut = written.filter(operationId => !reached.has(operationId));
  return { target, ...(leftOut.length > 0 && { leftOut }) };
}

/**
 * Why the records an execution shows are not of the result it was for, where that is not its operation's first: the
 * unit stores an operation's first result alone. Nothing where it is, and for a workflow executed whole.
 */
function otherResultNote(content: WorkflowContent, target: string | undefined): string | undefined {
  if (target === undefined) return undefined;
  const maker = makerOf(content, target)!;
  const first = resultsOf(content, maker).at(0);
  if (!first || first.id === target) return undefined;
  return (
    `${target} is not the first result of ${maker}, and an execution gives the records of an operation's first ` +
    `result alone: the records below are of ${first.id}.`
  );
}

/** An operation as an execution's answer names it: by its id, with its name. */
function labelOf(content: WorkflowContent, operationId: string): string {
  const name = content.operations.find(each => each.id === operationId)?.name;
  return name ? `${operationId} (${name})` : operationId;
}

/**
 * Why the workflow is not executed up to `target`, or whole: it has no such result, the operation that makes it is
 * disabled, or an operation the execution executes is not filled in as its type needs. Nothing where it is executed.
 */
function whyNotExecuted(workflow: WorkflowContent, target: string | undefined): string | undefined {
  if (target !== undefined && !workflow.results.some(result => result.id === target)) {
    return `Not executed: the workflow has no result ${target}.`;
  }
  const asked = executedOperations(workflow, target);
  if (asked.length === 0) {
    return target === undefined
      ? "Cannot execute: the workflow has no operation that is executed."
      : `Not executed: ${makerOf(workflow, target)}, which makes ${target}, is disabled.`;
  }
  // Only what the execution executes stops it here.
  const metadataStore = WorkflowSystemMetadata.getInstance();
  const problems = asked.flatMap(operationId => {
    const validation = validateOperation(
      workflow,
      workflow.operations.find(each => each.id === operationId)!,
      metadataStore
    );
    return validation.isValid
      ? []
      : [
          `Operation ${labelOf(workflow, operationId)}:`,
          ...Object.entries(validation.messages).map(([field, message]) => `  - ${field}: ${message}`),
        ];
  });
  return problems.length > 0 ? problems.join("\n") : undefined;
}

/**
 * Executes the workflow for what a request names, and words what the execution gave: the rows of each operation it
 * executed, and the columns and records of the result it was for, or of the last operations of a workflow executed
 * whole that it keeps; or why it was not executed, or how it failed.
 *
 * @param options.onResult told what each operation the execution was for gave, or the failure it has no result for
 */
export async function executeAndFormat(
  workflowState: WorkflowState,
  config: ExecutionConfig,
  request: ExecutionRequest = {},
  options: {
    abortSignal?: AbortSignal;
    onResult?: (operationId: string, operatorInfo: OperatorExecutionSummary) => void;
  } = {}
): Promise<ExecutionOutcome> {
  // Serialize executions per workflow to avoid ConcurrentModificationException on the backend.
  const release = await getWorkflowMutex(config.workflowId).acquire();

  try {
    const workflow = workflowState.getWorkflowContent();
    const { target } = request;
    const why = whyNotExecuted(workflow, target);
    if (why !== undefined) return { text: createErrorResult(why) };
    const asked = executedOperations(workflow, target);
    // The records shown: of the operation that makes the result asked for, or of the operations whose results no
    // operation executed reads. Only a stored result has records: one the execution was for, or that is kept.
    const shown =
      target === undefined
        ? asked.filter(operationId => !readersOf(workflow, operationId).some(reader => asked.includes(reader)))
        : [makerOf(workflow, target)!];

    const { summary: result, executionId } = await executeWorkflowHttp(
      config,
      { workflow, target, operationIds: asked, approverUid: request.approverUid },
      { abortSignal: options.abortSignal }
    );
    // A written operation the execution does not reach: one that is disabled, or that the result does not come from.
    const upTo = target === undefined ? "" : ` up to ${target}`;
    const leftOut = (request.leftOut ?? []).map(operationId => {
      const operation = workflow.operations.find(each => each.id === operationId);
      const why =
        operation !== undefined && !isExecuted(operation)
          ? "it is disabled."
          : `the execution${upTo} does not reach it. Execute up to its result to see it.`;
      return `Operation ${labelOf(workflow, operationId)} was not executed: ${why}`;
    });

    if (result.state !== WorkflowExecutionState.COMPLETED) {
      const operatorErrors =
        result.state === WorkflowExecutionState.FAILED
          ? Object.entries(result.operators)
              .map(([opId, op]) => ({ operatorId: opId, error: getOperatorErrorText(op) }))
              .filter(({ error }) => error)
          : undefined;

      // A unit says why it killed an execution it gave up on, such as a timeout. It gives no reason for one that
      // was stopped, or that another execution of the workflow took the place of.
      const generalErrors =
        result.state === WorkflowExecutionState.KILLED && result.errors.length === 0
          ? [makeExecutionFailure("The execution was stopped, or replaced by another execution of the workflow.", "")]
          : result.errors;

      const errorText = formatExecutionError(operatorErrors, generalErrors);
      // An operation that completed before the execution failed gave its result. Every other operation the
      // execution was for has none that holds, and is recorded as failed, with why.
      const gave = new Set(
        Object.entries(result.operators)
          .filter(([, info]) => info.state === OperatorState.COMPLETED && !getOperatorErrorText(info))
          .map(([operationId]) => operationId)
      );
      for (const operationId of gave) options.onResult?.(operationId, result.operators[operationId]);
      for (const operationId of asked.filter(each => !gave.has(each))) {
        options.onResult?.(operationId, {
          state: OperatorState.FAILED,
          errorMessages: [makeExecutionFailure(errorText, operationId)],
        });
      }
      return { text: createErrorResult([errorText, ...leftOut].join("\n")), executionId };
    }

    const failed = asked.flatMap(operationId => {
      const info = result.operators[operationId];
      if (!info) return [{ operatorId: operationId, error: `No result found for operation: ${operationId}` }];
      const error = getOperatorErrorText(info);
      return error ? [{ operatorId: operationId, error }] : [];
    });
    // Every operation the unit answered for is recorded: what it gave, or its error.
    for (const [operationId, info] of Object.entries(result.operators)) {
      if (info) options.onResult?.(operationId, info);
    }
    if (failed.length > 0) {
      const missingResult = failed.filter(({ operatorId }) => !result.operators[operatorId]);
      const text = formatExecutionError(
        failed.filter(each => !missingResult.includes(each)),
        missingResult.map(({ error }) => makeExecutionFailure(error, ""))
      );
      return { text: createErrorResult([text, ...leftOut].join("\n")), executionId };
    }

    // Safety-net: TSV serialization may add padding beyond backend's raw-record budget.
    const charLimit = config.maxOperatorResultCharLimit ?? DEFAULT_AGENT_SETTINGS.maxOperatorResultCharLimit;
    // A line for each operation, with its rows, columns and warnings, then the records of the ones shown: what a
    // line says is not said again above the records.
    const executed =
      target === undefined
        ? `the whole workflow, ${asked.length} operation${asked.length === 1 ? "" : "s"}`
        : `${asked.length} operation${asked.length === 1 ? "" : "s"}, up to ${target}`;
    const note = otherResultNote(workflow, target);
    const text = [
      `Executed ${executed}:`,
      ...asked.map(operationId => formatOperatorShape(labelOf(workflow, operationId), result.operators[operationId])),
      ...leftOut,
      ...(note ? ["", note] : []),
      ...shown.flatMap(operationId => {
        const records = formatOperatorRecords(result.operators[operationId], charLimit);
        return records ? ["", `Records of ${operationId}:`, records] : [];
      }),
    ].join("\n");
    return { text, executionId };
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") {
      throw error;
    }
    return { text: createErrorResult(`Execution failed: ${error instanceof Error ? error.message : String(error)}`) };
  } finally {
    release();
  }
}

/** An execution's outcome as a tool answers with it: its words, with the execution where one was created. */
export function executionResult({ text, executionId }: ExecutionOutcome): RichToolResult | string {
  return executionId === undefined ? text : { text, execution: { id: executionId } };
}

/**
 * The result an execution is asked to go up to, by what the model named: a result's id, or an operation's id for its
 * first result. None, with why, where it names neither.
 */
function targetOf(content: WorkflowContent, named: string): { target: string } | { mistake: string } {
  if (content.results.some(result => result.id === named)) return { target: named };
  if (!content.operations.some(operation => operation.id === named)) {
    return { mistake: `Not executed: the workflow has no result and no operation ${named}.` };
  }
  const first = resultsOf(content, named).at(0);
  return first ? { target: first.id } : { mistake: `Not executed: ${named} makes no result to execute up to.` };
}

/** What the tool that executes the workflow is told besides the workflow and where it executes. */
export interface ExecuteToolOptions {
  /** Told what each operation an execution was for gave, or the failure it has no result for. */
  onResult?: (operationId: string, operatorInfo: OperatorExecutionSummary) => void;
  /**
   * Asks the person whether the workflow may be executed, where they approve what the agent does: what is asked, and
   * a line for each operation it executes. Without it every execution goes ahead, approved by no one.
   *
   * @returns who approved it, or nothing where it is declined
   */
  approve?: (question: string, details: string[]) => Promise<Approved | undefined>;
}

export function createExecuteWorkflowTool(
  workflowState: WorkflowState,
  getConfig: () => ExecutionConfig,
  { onResult, approve }: ExecuteToolOptions = {}
) {
  return tool({
    description:
      "Execute the workflow as it is, without changing it: the whole workflow, or up to one result, with every " +
      "operation it is made from. The answer gives the rows of each operation it executed, and the columns and " +
      "records of the result you named; a result that is neither named nor kept is only counted, and an execution " +
      "gives the records of an operation's first result alone. Or the error. Use it to execute what a change of " +
      "yours did not: a batch you wrote is executed by the call that wrote it.",
    inputSchema: z.object({
      result: z
        .string()
        .optional()
        .describe(
          "The result to execute up to, by its id as get_workflow lists it, or an operation's id for its first " +
            "result. Leave it out to execute the whole workflow."
        ),
    }),
    toModelOutput: wordsForModel,
    execute: async (
      args: { result?: string },
      options: { abortSignal?: AbortSignal }
    ): Promise<RichToolResult | string> => {
      const content = workflowState.getWorkflowContent();
      let target: string | undefined;
      if (args.result !== undefined) {
        const found = targetOf(content, args.result);
        if ("mistake" in found) return createErrorResult(found.mistake);
        target = found.target;
      }
      let approved: Approved | undefined = {};
      // Nothing is asked about an execution that is not made: its answer says why.
      if (approve && whyNotExecuted(content, target) === undefined) {
        const question = target === undefined ? "Execute the whole workflow?" : `Execute the workflow up to ${target}?`;
        approved = await approve(
          question,
          executedOperations(content, target).map(operationId => labelOf(content, operationId))
        );
        if (!approved) {
          return createErrorResult(
            "Nothing was executed: the person declined this execution. Ask them what they would like instead."
          );
        }
      }
      return executionResult(
        await executeAndFormat(
          workflowState,
          getConfig(),
          { target, ...(approved.by !== undefined && { approverUid: approved.by }) },
          { abortSignal: options?.abortSignal, onResult }
        )
      );
    },
  });
}
