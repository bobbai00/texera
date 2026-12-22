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

// The tools with which the agent reads the workflow: `get_workflow`, which lists it as it is now, and
// `get_operator_result`, which gives the result an operation's latest execution kept. The listing uses plain markdown
// rather than XML-like tags to reduce format mimicry, where the model echoes the shape of what it read into its
// output instead of calling tools via the native protocol.

import { z } from "zod";
import { tool } from "ai";
import type { WorkflowState } from "../workflow-state";
import type { OperationNode, PortSchema, WorkflowContent } from "../../types/workflow";
import type { OperatorExecutionSummary } from "../../types/execution";
import type { WorkflowCompilationResponse } from "../../api/compile-api";
import { inReadingOrder, readsInto, resultsOf } from "../util/workflow-graph";
import {
  createErrorResult,
  formatOperatorOutput,
  formatRead,
  getOperatorErrorText,
  tupleColumns,
} from "./tools-utility";

export const TOOL_NAME_GET_WORKFLOW = "get_workflow";
export const TOOL_NAME_GET_OPERATOR_RESULT = "get_operator_result";

/** An operation's latest result, and whether the workflow has changed under it since. */
export interface OperatorResultRecord {
  summary: OperatorExecutionSummary;
  /** True when the operation, or an operation it reads from, changed after the execution. */
  outdated: boolean;
}

export interface WorkflowReadContext {
  workflowState: WorkflowState;
  /**
   * Compiles the workflow for the columns of its results and the errors of its operations; null when the compiling
   * service gave no answer. It throws when the service refused the workflow, with why.
   */
  compileWorkflow: () => Promise<WorkflowCompilationResponse | null>;
  /** The operation's latest result on the conversation's current path, if it has one. */
  getResult: (operationId: string) => OperatorResultRecord | undefined;
  /** The result size limit, read each time a result is returned. */
  getResultCharLimit: () => number | undefined;
}

export function createGetWorkflowTool(context: WorkflowReadContext) {
  return tool({
    description:
      "Get the workflow as it is now: the versions and external resources it reads, then each operation with its " +
      "type, name, what it reads into each port, settings, the results it makes with their columns, compilation " +
      `error and whether its latest execution has a result. The records are not listed; ${TOOL_NAME_GET_OPERATOR_RESULT} ` +
      "returns them.",
    inputSchema: z.object({}),
    execute: async () => await describeWorkflow(context),
  });
}

export function createGetOperatorResultTool(context: WorkflowReadContext) {
  return tool({
    description:
      "Get the result of an operation's latest execution, as the execution reported it: the output table's shape " +
      "and records, or the error it failed with. It takes the operation's id: an execution reports each operation " +
      "by its id, and the records of the operation's first result. It does not execute anything: it says when no " +
      "result is at hand, when the operation's result was not kept so that only its rows were counted, and when the " +
      "result is outdated because the operation or one it reads from changed since.",
    inputSchema: z.object({
      operatorId: z.string().describe("The id of the operation whose latest result to get, as get_workflow lists it."),
    }),
    execute: async (args: { operatorId: string }) => operatorResult(context, args.operatorId),
  });
}

/** What get_workflow returns: the resources the workflow reads, then its operations, each after those it reads. */
export async function describeWorkflow(context: WorkflowReadContext): Promise<string> {
  const content = context.workflowState.getWorkflowContent();
  const { operations, versions, externalResources, resultVersions } = content;
  if (operations.length + versions.length + externalResources.length + resultVersions.length === 0) {
    return "The workflow is empty.";
  }

  let compilation: WorkflowCompilationResponse | null = null;
  let compileFailure: string | undefined;
  try {
    compilation = await context.compileWorkflow();
    if (!compilation) compileFailure = "the compiling service gave no answer";
  } catch (error) {
    compileFailure = error instanceof Error ? error.message : String(error);
  }

  const listing = [
    ...resourceLines(content),
    ...(content.operations.length > 0 ? ["## Operations", ""] : []),
    ...inReadingOrder(content).flatMap(operation => [
      operationLines(content, operation, context.getResult(operation.id), compilation),
      "",
    ]),
  ]
    .join("\n")
    .trimEnd();
  return compileFailure ? `${listing}\n\nNo columns: compiling the workflow failed (${compileFailure}).` : listing;
}

/** The versions, the versions of kept results and the external resources the workflow reads, each by its id there. */
function resourceLines(content: WorkflowContent): string[] {
  const lines = [
    ...content.versions.map(version => `- Version \`${version.id}\`: rid ${version.rid} vno ${version.vno}`),
    ...content.resultVersions.map(
      version =>
        `- Version of a kept result \`${version.id}\`: result ${version.rid} vno ${version.vno}, read into a data ` +
        `port as {"result": "${version.id}"}`
    ),
    ...content.externalResources.map(
      resource =>
        `- External resource \`${resource.id}\`: rid ${resource.rid} (${resource.name}, revision ${resource.revision})`
    ),
  ];
  return lines.length > 0 ? ["## Resources", "", ...lines, ""] : [];
}

function operationLines(
  content: WorkflowContent,
  operation: OperationNode,
  record: OperatorResultRecord | undefined,
  compilation: WorkflowCompilationResponse | null
): string {
  const schemas = compilation?.resultSchemas ?? {};
  const lines = [`### Operation \`${operation.id}\` (${operation.operatorType})`];
  if (operation.name) lines.push(`Name: ${operation.name}`);
  if (operation.disabled) lines.push("Disabled: no execution executes it.");

  const reads = readsInto(content, operation.id);
  if (reads.length > 0) {
    lines.push("Reads:");
    for (const read of reads) {
      const columns = schemas[read.resource];
      lines.push(`  ${read.port} ← ${formatRead(content, read)}${columns ? ` ${formatSchema(columns)}` : ""}`);
    }
  }

  const settings = Object.entries(operation.settings).filter(
    ([, value]) => value !== undefined && value !== null && value !== ""
  );
  if (settings.length > 0) {
    lines.push("Settings:");
    for (const [key, value] of settings)
      lines.push(`  ${key}: ${typeof value === "string" ? value : JSON.stringify(value)}`);
  }

  const made = resultsOf(content, operation.id);
  if (made.length > 0) {
    lines.push("Makes:");
    for (const result of made) {
      const columns = schemas[result.id];
      lines.push(
        `  \`${result.id}\`${result.kept ? " (kept)" : ""}: ${columns ? formatSchema(columns) : "columns not known"}`
      );
    }
  }

  const error = compilation?.operatorErrors[operation.id];
  if (error) lines.push(`Compilation Error: ${error.message}`);
  lines.push(`Result: ${describeResult(record)}`);
  return lines.join("\n");
}

/** What get_operator_result returns for one operation. */
export function operatorResult(context: WorkflowReadContext, operationId: string): string {
  const content = context.workflowState.getWorkflowContent();
  if (!content.operations.some(operation => operation.id === operationId)) {
    const result = content.results.find(each => each.id === operationId);
    return createErrorResult(
      result
        ? `${operationId} is a result: give the id of the operation that makes it, ${result.operation}.`
        : `Operation ${operationId} not found`
    );
  }
  const record = context.getResult(operationId);
  // Results are kept while the service lives, and a conversation may be older than that: so not "never executed".
  if (!record) return `No result of operation ${operationId} is at hand: execute up to its result for one.`;
  if (record.outdated) {
    return (
      `Operation ${operationId}'s latest result is outdated: it or an operation it reads from changed after that ` +
      "execution. Execute it again for a current result."
    );
  }
  const error = getOperatorErrorText(record.summary);
  if (error) return `Operation ${operationId} failed when it was last executed:\n${error}`;
  if (!record.summary.resultSummary) {
    const { outputTuples } = record.summary;
    const first = resultsOf(content, operationId).at(0);
    return outputTuples === undefined
      ? `Operation ${operationId} was executed and has no output table.`
      : `Operation ${operationId} gave ${outputTuples} row${outputTuples === 1 ? "" : "s"}, and its result was not ` +
          `kept, so its records are not at hand. Execute up to ${first?.id ?? "its result"} to see them.`;
  }
  return `Latest result of operation ${operationId}:\n${formatOperatorOutput(record.summary, context.getResultCharLimit())}`;
}

/** One line on an operation's latest result: enough to know whether get_operator_result has anything. */
function describeResult(record: OperatorResultRecord | undefined): string {
  if (!record) return "none at hand";
  if (record.outdated) return "outdated, it or an operation it reads from changed after its last execution";
  const error = getOperatorErrorText(record.summary);
  if (error) return `failed: ${lastLine(error)}`;
  const summary = record.summary.resultSummary;
  if (!summary) {
    const { outputTuples } = record.summary;
    return outputTuples === undefined
      ? "executed, no output table"
      : `${outputTuples} ${outputTuples === 1 ? "row" : "rows"}, not kept`;
  }
  const rows = `${summary.totalTuplesCount} ${summary.totalTuplesCount === 1 ? "row" : "rows"}`;
  if (summary.sampleTuples.length === 0) return rows;
  const columns = tupleColumns(summary.sampleTuples[0][1]).length;
  return `${rows}, ${columns} ${columns === 1 ? "column" : "columns"}`;
}

/**
 * The last non-empty line of an error, which says the most: a failure's text starts with a fixed
 * header and section labels, and a Python traceback ends with the exception.
 */
function lastLine(error: string): string {
  const lines = error
    .split("\n")
    .map(line => line.trim())
    .filter(Boolean);
  const last = lines[lines.length - 1] ?? error;
  return last.length > 300 ? `${last.slice(0, 300)}…` : last;
}

function formatSchema(schema: PortSchema): string {
  const attrs = schema.map(a => `${a.attributeName}: ${a.attributeType}`);
  return `[${attrs.join(", ")}]`;
}
