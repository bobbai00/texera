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
import { tool } from "ai";
import { WorkflowState } from "../workflow-state";
import { autoLayoutWorkflow, placeOperator } from "../util/auto-layout";
import { WorkflowUtilService } from "../util/workflow-utils";
import type { ExternalResource } from "../../api/v1/gen";
import type { DerivedFrom, OperatorLink, PortDescription } from "../../types/workflow";
import { TOOL_NAME_GET_OPERATOR_SCHEMA, TOOL_NAME_LIST_OPERATOR_TYPES } from "./operator-tools";
import {
  createToolResult,
  createErrorResult,
  formatAddOperatorResult,
  formatDerivedFromNote,
  formatModifyOperatorResult,
  formatOperatorError,
} from "./tools-utility";
import {
  type WorkflowSystemMetadata,
  formatValidationErrors,
  formatCompactSchemaForError,
} from "../util/workflow-system-metadata";

export interface ToolContext {
  metadataStore?: WorkflowSystemMetadata;
  /**
   * Whether an operator that is added is put on the canvas by itself, the others staying where they are, as on a
   * workflow that people have open and arranged. Otherwise the whole workflow is laid out anew at each change.
   */
  placeOnlyNew?: boolean;
  settings?: {
    maxOperatorResultCharLimit?: number;
    toolTimeoutMs?: number;
    executionTimeoutMs?: number;
  };
  /**
   * Executes an operator and returns the result as the execute tool words it. When it is set,
   * adding or modifying an operator executes that operator too.
   */
  executeOperator?: (operatorId: string, options: { abortSignal?: AbortSignal }) => Promise<string>;
  /**
   * Makes a change where the workflow is kept besides the agent's own copy of it, such as its room, where the
   * people who have it open see it at once. It is asked before the changed operator is executed, with the operators
   * the change added or modified, and it throws when the change is refused there, having undone it in the copy.
   */
  commitChange?: (operatorIds: string[]) => Promise<void>;
  /**
   * The external resource `rid`, as the person the agent works for may read it: what the places an operator was
   * derived from name. It throws, in words, when there is none they may read. Without it the tools take no
   * `derivedFrom`.
   */
  externalResource?: (rid: number) => Promise<ExternalResource>;
}

export const TOOL_NAME_ADD_OPERATOR = "add_operator";
export const TOOL_NAME_MODIFY_OPERATOR = "modify_operator";
export const TOOL_NAME_DELETE_OPERATOR = "delete_operator";

/** A place an operator was derived from, as the model names it. */
interface DerivedFromArgument {
  resource: number;
  path: string;
  symbol?: string;
}

const derivedFromArgument = z.object({
  resource: z.number().int().describe("The rid of the external resource."),
  path: z.string().trim().min(1).describe("The file's path from the resource's root, such as `src/analysis.py`."),
  symbol: z.string().optional().describe("The function or class in that file whose work the operator does."),
});

/**
 * What is written on an operator for the places it was derived from: each with the name and the revision of its
 * external resource, as the person the agent works for may read it. Each resource is asked for once.
 *
 * @returns the places as they are written, or why they cannot be, in words
 */
async function derivedFromOf(
  places: DerivedFromArgument[],
  externalResource: (rid: number) => Promise<ExternalResource>
): Promise<{ derivedFrom: DerivedFrom[] } | { refused: string }> {
  const resources = new Map<number, ExternalResource>();
  for (const rid of new Set(places.map(place => place.resource))) {
    try {
      resources.set(rid, await externalResource(rid));
    } catch (error: any) {
      return {
        refused:
          `derivedFrom names the resource ${rid}, which could not be read as an external resource: ` +
          `${error?.message || String(error)} Each resource is the rid of an external resource, as adding it gave back.`,
      };
    }
  }
  return {
    derivedFrom: places.map(({ resource, path, symbol }) => {
      const { name, revision } = resources.get(resource)!;
      const named = symbol?.trim();
      return { rid: resource, name, revision, path, ...(named && { symbol: named }) };
    }),
  };
}

function formatInputArgs(args: Record<string, any>): string {
  const compact: Record<string, any> = {};
  for (const [key, value] of Object.entries(args)) {
    if (value !== undefined) compact[key] = value;
  }
  return `Input: ${JSON.stringify(compact)}`;
}

/** What a tool's description says about the execution that follows its change, if there is one. */
function executionNote(context: ToolContext | undefined): string {
  return context?.executeOperator
    ? "\n\nThe operator is then executed, and this tool's result ends with the result or the error of that execution."
    : "";
}

/**
 * The result of a change that went through, followed by the result of executing the operator it
 * changed. The execution is part of the tool call so that its result stays in the conversation:
 * the agent reports numbers from it, and a later turn that found them in no tool result would take
 * them for unverified. The change stands whatever the execution returns, so a failed or stopped
 * execution follows the change's own line and never replaces it.
 */
async function withExecutionResult(
  changeResult: string,
  operatorId: string,
  context: ToolContext | undefined,
  abortSignal: AbortSignal | undefined
): Promise<string> {
  if (!context?.executeOperator) return changeResult;
  try {
    return `${changeResult}\n${await context.executeOperator(operatorId, { abortSignal })}`;
  } catch (error: any) {
    return `${changeResult}\n${createErrorResult(`Execution did not finish: ${error?.message || String(error)}`)}`;
  }
}

/**
 * Makes a change where the workflow is kept (ToolContext.commitChange). A change that is refused there was undone,
 * and what is returned says so, in place of the tool's own word that it was made.
 */
async function refusalOf(context: ToolContext | undefined, operatorIds: string[]): Promise<string | undefined> {
  if (!context?.commitChange) return undefined;
  try {
    await context.commitChange(operatorIds);
    return undefined;
  } catch (error: any) {
    return createErrorResult(`The workflow was not changed: ${error?.message || String(error)}`);
  }
}

/**
 * Checks every port index and source operator in inputOperatorIds and returns the links to create,
 * or the first error. It doesn't change the workflow, so callers must run it before any mutation.
 */
function resolveInputLinks(
  workflowState: WorkflowState,
  operatorId: string,
  inputPorts: PortDescription[],
  inputOperatorIds: Record<string, string[]> | undefined,
  inputInfo: string
): { links: Omit<OperatorLink, "linkID">[] } | { error: string } {
  const links: Omit<OperatorLink, "linkID">[] = [];
  for (const [portIndexStr, sourceOpIds] of Object.entries(inputOperatorIds ?? {})) {
    if (!/^\d+$/.test(portIndexStr)) {
      return { error: `Invalid input port index: "${portIndexStr}". Must be a non-negative integer. ${inputInfo}` };
    }
    const targetPortIdx = parseInt(portIndexStr, 10);
    if (targetPortIdx >= inputPorts.length) {
      return {
        error: `Input port index ${targetPortIdx} out of range. Operator "${operatorId}" has ${inputPorts.length} input port(s). ${inputInfo}`,
      };
    }
    const targetPortId = inputPorts[targetPortIdx].portID;

    for (const sourceOpId of sourceOpIds) {
      if (sourceOpId === operatorId) {
        return { error: `Operator "${operatorId}" cannot be its own input source. ${inputInfo}` };
      }
      const sourceOp = workflowState.getOperator(sourceOpId);
      if (!sourceOp) {
        return {
          error: `Source operator "${sourceOpId}" not found. Make sure it exists before referencing it in inputOperatorIds. ${inputInfo}`,
        };
      }
      const sourcePortId = sourceOp.outputPorts.length > 0 ? sourceOp.outputPorts[0].portID : "output-0";
      links.push({
        source: { operatorID: sourceOpId, portID: sourcePortId },
        target: { operatorID: operatorId, portID: targetPortId },
      });
    }
  }
  return { links };
}

export function createAddOperatorTool(
  workflowState: WorkflowState,
  operatorSchemas: Map<string, any>,
  context?: ToolContext
) {
  const workflowUtil = context?.metadataStore ? new WorkflowUtilService(context.metadataStore, workflowState) : null;
  const input = z.object({
    operatorId: z
      .string()
      .describe(
        "Name of Operator. Use the format 'op' followed by an incrementing number starting from 1 (e.g., op1, op2, op3)."
      ),
    operatorType: z
      .string()
      .describe(`The operator type, as ${TOOL_NAME_LIST_OPERATOR_TYPES} names it (e.g., 'CSVFileScan', 'Aggregate')`),
    properties: z.record(z.any()).describe("Properties to set on the operator"),
    inputOperatorIds: z
      .record(z.array(z.string()))
      .optional()
      .describe(
        "Mapping from input port index to an ordered list of source operator IDs that connect to that port. " +
          'E.g. {"0": ["opA", "opB"], "1": ["opC"]} connects opA and opB to input port 0, opC to input port 1. ' +
          "Source operators that load files (e.g. CSVFileScan) should NOT have any input operators."
      ),
    summary: z.string().describe("Very brief summary of operator behavior. Within 5 words"),
  });

  return tool({
    description: `Add a new operator to the workflow. Use ${TOOL_NAME_GET_OPERATOR_SCHEMA} first to understand required properties.

Examples:
1. Add a source operator (no inputs):
   { "operatorId": "op1", "operatorType": "CSVFileScan", "properties": { "fileName": "data.csv" }, "summary": "Load CSV data" }

2. Add an operator with input connections:
   { "operatorId": "op2", "operatorType": "Filter", "properties": { "predicates": [...] }, "inputOperatorIds": { "0": ["op1"] }, "summary": "Filter rows by condition" }${executionNote(context)}`,
    inputSchema: context?.externalResource
      ? input.extend({
          derivedFrom: z
            .array(derivedFromArgument)
            .optional()
            .describe(
              "The places of an external resource's code, such as a repository's, whose work this operator does: " +
                "each by the resource's rid, the file's path in it, and the function or class. Leave it out for an " +
                "operator derived from no such code."
            ),
        })
      : input,
    execute: async (
      args: {
        operatorId: string;
        operatorType: string;
        properties?: Record<string, any>;
        inputOperatorIds?: Record<string, string[]>;
        summary: string;
        derivedFrom?: DerivedFromArgument[];
      },
      options?: { abortSignal?: AbortSignal }
    ) => {
      try {
        const inputInfo = formatInputArgs(args);

        const schemaEntry = operatorSchemas.get(args.operatorType);
        if (!schemaEntry) {
          return createErrorResult(
            `Unknown operator type: "${args.operatorType}". ${TOOL_NAME_LIST_OPERATOR_TYPES} names the types that exist. ${inputInfo}`
          );
        }

        if (context?.metadataStore && args.properties) {
          const validation = context.metadataStore.validateOperatorProperties(args.operatorType, args.properties);
          if (!validation.isValid) {
            const compactSchema = context.metadataStore.getCompactSchema(args.operatorType);
            const schemaStr = compactSchema ? ` Expected: ${formatCompactSchemaForError(compactSchema)}.` : "";
            return createErrorResult(
              `Invalid properties for "${args.operatorType}": ${formatValidationErrors(validation)}.${schemaStr} ${inputInfo}`
            );
          }
        }

        if (!workflowUtil) {
          return createErrorResult(`Metadata store not available for operator creation. ${inputInfo}`);
        }

        if (!/^op\d+$/.test(args.operatorId)) {
          return createErrorResult(
            `Invalid operatorId: "${args.operatorId}". Must follow the format "op" followed by a number (e.g., op1, op2, op3). ${inputInfo}`
          );
        }

        const existing = workflowState.getOperator(args.operatorId);
        if (existing) {
          return createErrorResult(
            `Operator with ID "${args.operatorId}" already exists. Use ${TOOL_NAME_MODIFY_OPERATOR} to update it, or choose a different ID. ${inputInfo}`
          );
        }

        let operator = workflowUtil.getNewOperatorPredicate(args.operatorType, args.summary);
        operator = {
          ...operator,
          operatorID: args.operatorId,
          operatorProperties: { ...operator.operatorProperties, ...args.properties },
        };

        const resolved = resolveInputLinks(
          workflowState,
          args.operatorId,
          operator.inputPorts,
          args.inputOperatorIds,
          inputInfo
        );
        if ("error" in resolved) return createErrorResult(resolved.error);

        // Looked up before anything changes: a place that cannot be recorded leaves the workflow as it was.
        const lineage =
          args.derivedFrom?.length && context?.externalResource
            ? await derivedFromOf(args.derivedFrom, context.externalResource)
            : undefined;
        if (lineage && "refused" in lineage) {
          return createErrorResult(`The operator was not added: ${lineage.refused} ${inputInfo}`);
        }
        if (lineage) operator = { ...operator, derivedFrom: lineage.derivedFrom };

        workflowState.addOperator(operator);

        const createdLinkPairs: { source: string; target: string }[] = [];
        for (const link of resolved.links) {
          workflowState.addLink({ linkID: workflowState.generateLinkId(), ...link });
          createdLinkPairs.push({ source: link.source.operatorID, target: args.operatorId });
        }

        // On a workflow people have open, only the new operator is placed: theirs stay where they put them.
        if (context?.placeOnlyNew) placeOperator(workflowState, operator.operatorID);
        else autoLayoutWorkflow(workflowState);

        const finalOperator = workflowState.getOperator(operator.operatorID) || operator;
        const numInputPorts = finalOperator.inputPorts.length;
        const numOutputPorts = finalOperator.outputPorts.length;

        let resultMsg = formatAddOperatorResult(
          operator.operatorID,
          numInputPorts,
          numOutputPorts,
          createdLinkPairs.length > 0 ? createdLinkPairs : undefined
        );
        if (lineage) resultMsg += `\n${formatDerivedFromNote(lineage.derivedFrom)}`;

        return (
          (await refusalOf(context, [operator.operatorID])) ??
          (await withExecutionResult(createToolResult(resultMsg), operator.operatorID, context, options?.abortSignal))
        );
      } catch (error: any) {
        return createErrorResult(error.message || String(error));
      }
    },
  });
}

export function createModifyOperatorTool(workflowState: WorkflowState, context?: ToolContext) {
  const input = z.object({
    operatorId: z.string().describe("ID of the operator to modify"),
    properties: z.record(z.any()).optional().describe("Properties to update (merged with existing)"),
    inputOperatorIds: z
      .record(z.array(z.string()))
      .optional()
      .describe(
        "Mapping from input port index to an ordered list of source operator IDs. " +
          "If provided, all existing incoming links are deleted and replaced with these. " +
          'E.g. {"0": ["opA", "opB"], "1": ["opC"]} connects opA and opB to input port 0, opC to input port 1.'
      ),
    summary: z.string().describe("Very brief summary of operator behavior after your modification. Within 5 words"),
  });

  return tool({
    description: `Modify an existing operator's properties, input links, or both.

Examples:
1. Modify properties only:
   { "operatorId": "agg", "properties": { "groupByKeys": ["city"] }, "summary": "Group by city" }

2. Modify input links only (replaces all existing incoming links):
   { "operatorId": "join_op", "inputOperatorIds": { "0": ["users"], "1": ["orders"] }, "summary": "Re-link join inputs" }

3. Modify both properties and links:
   { "operatorId": "filter", "properties": { "predicates": [...] }, "inputOperatorIds": { "0": ["cleaned"] }, "summary": "Update filter and re-link" }${executionNote(context)}`,
    inputSchema: context?.externalResource
      ? input.extend({
          derivedFrom: z
            .array(derivedFromArgument)
            .optional()
            .describe(
              "The places of an external resource's code whose work the operator does, as add_operator takes them. " +
                "Given, it replaces the operator's places, and an empty list clears them. Left out, the operator " +
                "keeps the places it has."
            ),
        })
      : input,
    execute: async (
      args: {
        operatorId: string;
        properties?: Record<string, any>;
        inputOperatorIds?: Record<string, string[]>;
        summary?: string;
        derivedFrom?: DerivedFromArgument[];
      },
      options?: { abortSignal?: AbortSignal }
    ) => {
      try {
        const inputInfo = formatInputArgs(args);

        const operator = workflowState.getOperator(args.operatorId);
        if (!operator) return createErrorResult(`Operator ${args.operatorId} not found. ${inputInfo}`);

        if (args.properties && context?.metadataStore) {
          const mergedProperties = { ...operator.operatorProperties, ...args.properties };
          const validation = context.metadataStore.validateOperatorProperties(operator.operatorType, mergedProperties);
          if (!validation.isValid) {
            const compactSchema = context.metadataStore.getCompactSchema(operator.operatorType);
            const schemaStr = compactSchema ? ` Expected: ${formatCompactSchemaForError(compactSchema)}.` : "";
            return createErrorResult(
              `Invalid properties for "${operator.operatorType}": ${formatValidationErrors(validation)}.${schemaStr} ${inputInfo}`
            );
          }
        }

        const resolved = resolveInputLinks(
          workflowState,
          args.operatorId,
          operator.inputPorts,
          args.inputOperatorIds,
          inputInfo
        );
        if ("error" in resolved) return createErrorResult(resolved.error);

        // Looked up before anything changes: a place that cannot be recorded leaves the operator as it was.
        const lineage =
          args.derivedFrom && context?.externalResource
            ? await derivedFromOf(args.derivedFrom, context.externalResource)
            : undefined;
        if (lineage && "refused" in lineage) {
          return createErrorResult(`The operator was not changed: ${lineage.refused} ${inputInfo}`);
        }

        const createdLinkPairs: { source: string; target: string }[] = [];
        const deletedLinkPairs: { source: string; target: string }[] = [];

        if (args.properties) {
          workflowState.updateOperatorProperties(args.operatorId, args.properties);
        }

        if (args.summary) {
          workflowState.updateOperatorDisplayName(args.operatorId, args.summary);
        }

        if (lineage) {
          workflowState.updateOperatorDerivedFrom(args.operatorId, lineage.derivedFrom);
        }

        if (args.inputOperatorIds) {
          const currentLinks = workflowState
            .getLinksConnectedToOperator(args.operatorId)
            .filter(link => link.target.operatorID === args.operatorId);
          for (const link of currentLinks) {
            deletedLinkPairs.push({ source: link.source.operatorID, target: link.target.operatorID });
            workflowState.deleteLink(link.linkID);
          }

          for (const link of resolved.links) {
            workflowState.addLink({ linkID: workflowState.generateLinkId(), ...link });
            createdLinkPairs.push({ source: link.source.operatorID, target: args.operatorId });
          }

          if (!context?.placeOnlyNew) autoLayoutWorkflow(workflowState);
        }

        let resultMsg = formatModifyOperatorResult(
          args.operatorId,
          createdLinkPairs.length > 0 ? createdLinkPairs : undefined,
          deletedLinkPairs.length > 0 ? deletedLinkPairs : undefined
        );
        if (lineage) resultMsg += `\n${formatDerivedFromNote(lineage.derivedFrom)}`;

        return (
          (await refusalOf(context, [args.operatorId])) ??
          (await withExecutionResult(createToolResult(resultMsg), args.operatorId, context, options?.abortSignal))
        );
      } catch (error: any) {
        return createErrorResult(formatOperatorError(args.operatorId, error.message || String(error)));
      }
    },
  });
}

export function createDeleteOperatorTool(workflowState: WorkflowState, context?: ToolContext) {
  return tool({
    description: "Delete an operator from the workflow. This also deletes all connected links.",
    inputSchema: z.object({
      operatorId: z.string().describe("ID of the operator to delete"),
    }),
    execute: async (args: { operatorId: string }) => {
      try {
        const deleted = workflowState.deleteOperator(args.operatorId);
        if (!deleted) {
          return createErrorResult(`Operator ${args.operatorId} not found`);
        }
        return (await refusalOf(context, [])) ?? createToolResult(`Deleted operator: ${args.operatorId}`);
      } catch (error: any) {
        return createErrorResult(error.message || String(error));
      }
    },
  });
}
