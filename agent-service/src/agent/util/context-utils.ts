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

// Output uses plain markdown rather than XML-like tags to reduce format
// mimicry, where the model echoes the context shape into its output instead
// of calling tools via the native protocol.

import type { ModelMessage } from "ai";
import type { WorkflowState } from "../workflow-state";
import type { OperatorPredicate, OperatorPortSchemaMap, PortSchema } from "../../types/workflow";
import type { ReActStep } from "../../types/agent";
import type { WorkflowCompilationResponse, WorkflowFatalError } from "../../api/compile-api";
import { extractOperatorInputPortSchemaMap } from "./workflow-utils";
import { createLogger } from "../../logger";
import { RESOURCE_TOOL_NAMES } from "../tools/resource-tools";
import { CONVERSATION_TOOL_NAMES, TOOL_NAME_ASK_USER } from "../tools/conversation-tools";
import { toolResultText } from "../tools/tools-utility";

const log = createLogger("ContextAssembler");

/**
 * The tools whose results are what the agent learned: it reads them whole again, not only their first line. The
 * tools an agent has from outside, such as a search of the literature, are added as they are found.
 */
export const informingTools = new Set<string>([...RESOURCE_TOOL_NAMES, ...CONVERSATION_TOOL_NAMES]);
/** How much of such a result is kept: of the task under way, and of a task that is done. */
const INFORMING_OUTPUT_LIMIT = { ongoing: 8000, completed: 1500 };

/**
 * @param situation what holds now besides the dataflow, each in a sentence, such as the computing unit that
 *                  executions run on: told last, under its own heading
 */
export function assembleContext(
  visibleSteps: ReActStep[],
  workflowState: WorkflowState,
  operatorExecutionResults: Map<string, string>,
  useRedact: boolean = false,
  compilationResult?: WorkflowCompilationResponse | null,
  situation: string[] = []
): ModelMessage[] {
  const messageIds: string[] = [];
  const stepsByMessage = new Map<string, ReActStep[]>();
  for (const step of visibleSteps) {
    let group = stepsByMessage.get(step.messageId);
    if (!group) {
      group = [];
      stepsByMessage.set(step.messageId, group);
      messageIds.push(step.messageId);
    }
    group.push(step);
  }

  const sections: string[] = [];
  let completedCount = 0;
  let hasOngoing = false;

  for (const msgId of messageIds) {
    const steps = stepsByMessage.get(msgId)!;
    // A task is completed only when an *agent* step has isEnd=true; user steps
    // always have isEnd=true because they are single-step messages.
    const isCompleted = steps.some(s => s.role === "agent" && s.isEnd);

    if (isCompleted) {
      if (completedCount === 0) {
        sections.push("# Completed Tasks");
      }
      sections.push("");
      sections.push(serializeTask(steps, "completed"));
      completedCount++;
    } else {
      hasOngoing = true;
      sections.push("");
      sections.push("# Ongoing Task");
      sections.push(serializeTask(steps, "ongoing"));
      sections.push("");
      sections.push(
        "Above is user's request and the steps you already took. You as an assistant please keep working on solving user's request based on the progress of current workflow."
      );
    }
  }

  const dagSection = serializeDag(workflowState, operatorExecutionResults, useRedact, compilationResult);
  if (dagSection) {
    sections.push("");
    sections.push("# Current Dataflow");
    sections.push(dagSection);
  }

  if (situation.length > 0) {
    sections.push("");
    sections.push("# Now");
    sections.push(...situation.map(each => `- ${each}`));
  }

  const content = sections.join("\n");

  log.debug(
    {
      completed: completedCount,
      ongoing: hasOngoing ? 1 : 0,
      operatorResults: operatorExecutionResults.size,
      useRedact,
    },
    "built context"
  );

  return [{ role: "user", content }];
}

function serializeTask(steps: ReActStep[], status: "completed" | "ongoing"): string {
  const lines: string[] = [];
  lines.push(`## Task (${status})`);
  lines.push("");

  const userStep = steps.find(s => s.role === "user");
  const assistantSteps = steps.filter(s => s.role === "agent");

  if (userStep) {
    // In a chat several people write in, each request says whose it is.
    lines.push(userStep.author ? `### User request (from ${userStep.author.name})` : "### User request");
    lines.push("");
    lines.push(userStep.content);
    if (userStep.references && userStep.references.length > 0) {
      lines.push("");
      lines.push("Picked to go with this message:");
      for (const reference of userStep.references) {
        lines.push(
          `- ${reference.kind} ${reference.name} (owner: ${reference.ownerEmail})` +
            (reference.path ? `, newest version: ${reference.path}` : "")
        );
      }
    }
    lines.push("");
  }

  for (const step of assistantSteps) {
    lines.push(`### Turn ${step.stepId}`);
    if (step.content) {
      lines.push(`Thought: ${step.content}`);
    }
    if (step.toolCalls && step.toolCalls.length > 0) {
      const toolResultsByCallId = new Map(step.toolResults?.map(result => [result.toolCallId, result]));
      for (const tc of step.toolCalls) {
        const tr = toolResultsByCallId.get(tc.toolCallId);
        if (tc.toolName === TOOL_NAME_ASK_USER) {
          // A question is not run: it ended the answer, and what the person picked is the next request.
          lines.push(`- ${tc.toolName} (asked; the person's answer is the next request)`);
          lines.push(...serializeQuestion(tc.input));
          continue;
        }
        const statusAttr = !tr || tr.isError ? "failed" : "succeeded";
        lines.push(`- ${tc.toolName} (${statusAttr})`);
        lines.push(
          ...serializeToolCallDetails(
            tc.input,
            tr,
            informingTools.has(tc.toolName) ? INFORMING_OUTPUT_LIMIT[status] : undefined
          )
        );
      }
    }
    lines.push("");
  }

  return lines.join("\n").trimEnd();
}

/** The question the agent asked a person, with the choices it gave. */
function serializeQuestion(input: any): string[] {
  const lines: string[] = [];
  if (typeof input?.question === "string") lines.push(`  - Question: ${input.question}`);
  const labels = Array.isArray(input?.options) ? input.options.map((option: any) => option?.label).filter(Boolean) : [];
  if (labels.length > 0) lines.push(`  - Choices: ${labels.join(" | ")}`);
  return lines;
}

/**
 * The `Summary` / `Output` / `Error` lines under a past tool call, in the layout the system prompt
 * describes. Output keeps only its first line: an operator's data is already in the dataflow
 * section, and the first line is the tool's one-line result. An error is kept whole, since it is
 * what the model needs to avoid repeating the call.
 */
function serializeToolCallDetails(
  input: any,
  result: { output: any; isError?: boolean } | undefined,
  wholeUpTo?: number
): string[] {
  const lines: string[] = [];
  if (typeof input?.summary === "string" && input.summary) {
    lines.push(`  - Summary: ${input.summary}`);
  }
  // What a tool that finds or reads something was asked is how its result is read: which kind, which file.
  if (wholeUpTo !== undefined && input && Object.keys(input).length > 0) {
    lines.push(`  - Input: ${JSON.stringify(input)}`);
  }
  if (!result) return lines;
  const text = toolResultText(result.output);
  if (text === "") return lines;
  if (result.isError) {
    lines.push("  - Error:");
    lines.push(...text.split("\n").map(line => `    ${line}`));
  } else if (wholeUpTo !== undefined) {
    // The result of a tool that finds or reads something is what the agent learned: it is kept, up to a length.
    const kept = text.length > wholeUpTo ? `${text.slice(0, wholeUpTo)}\n… (cut here: ask again for more)` : text;
    lines.push("  - Output:");
    lines.push(...kept.split("\n").map(line => `    ${line}`));
  } else {
    lines.push(`  - Output: ${text.split("\n")[0]}`);
  }
  return lines;
}

function serializeDag(
  workflowState: WorkflowState,
  operatorExecutionResults: Map<string, string>,
  useRedact: boolean,
  compilationResult?: WorkflowCompilationResponse | null
): string | null {
  const allOperators = workflowState.getAllOperators();
  if (allOperators.length === 0) return null;

  const lines: string[] = [];

  const allLinks = workflowState.getAllLinks();
  const opIds = new Set(allOperators.map(op => op.operatorID));
  const inDegree = new Map<string, number>();
  const children = new Map<string, string[]>();
  for (const id of opIds) {
    inDegree.set(id, 0);
    children.set(id, []);
  }
  for (const link of allLinks) {
    children.get(link.source.operatorID)?.push(link.target.operatorID);
    inDegree.set(link.target.operatorID, (inDegree.get(link.target.operatorID) ?? 0) + 1);
  }
  const queue: string[] = [...opIds].filter(id => (inDegree.get(id) ?? 0) === 0);
  const topoOrder = new Map<string, number>();
  let rank = 0;
  while (queue.length > 0) {
    const node = queue.shift()!;
    topoOrder.set(node, rank++);
    for (const child of children.get(node) ?? []) {
      const newDeg = (inDegree.get(child) ?? 1) - 1;
      inDegree.set(child, newDeg);
      if (newDeg === 0) queue.push(child);
    }
  }

  const sortedOps = [...allOperators].sort(
    (a, b) => (topoOrder.get(a.operatorID) ?? 0) - (topoOrder.get(b.operatorID) ?? 0)
  );

  const outputSchemas = compilationResult?.operatorOutputSchemas ?? {};
  const compilationErrors = compilationResult?.operatorErrors ?? {};

  lines.push("## Operators");
  lines.push("");

  for (const op of sortedOps) {
    const inputSchemaMap = extractOperatorInputPortSchemaMap(op.operatorID, op, outputSchemas, allLinks);
    const outputSchemaMap = outputSchemas[op.operatorID];
    const compilationError = compilationErrors[op.operatorID];
    lines.push(
      serializeOperator(
        op,
        operatorExecutionResults.get(op.operatorID),
        useRedact,
        inputSchemaMap,
        outputSchemaMap,
        compilationError
      )
    );
    lines.push("");
  }

  if (allLinks.length > 0) {
    const sortedLinks = [...allLinks].sort((a, b) => {
      const srcA = topoOrder.get(a.source.operatorID) ?? 0;
      const srcB = topoOrder.get(b.source.operatorID) ?? 0;
      if (srcA !== srcB) return srcA - srcB;
      return (topoOrder.get(a.target.operatorID) ?? 0) - (topoOrder.get(b.target.operatorID) ?? 0);
    });

    lines.push("## Links");
    for (const link of sortedLinks) {
      lines.push(`- ${link.source.operatorID} → ${link.target.operatorID}`);
    }
  }

  return lines.join("\n").trimEnd();
}

function serializeOperator(
  op: OperatorPredicate,
  execResult: string | undefined,
  useRedact: boolean,
  inputSchemaMap?: OperatorPortSchemaMap,
  outputSchemaMap?: OperatorPortSchemaMap,
  compilationError?: WorkflowFatalError
): string {
  const hasError = execResult !== undefined && execResult.includes("[ERROR]");
  const status = execResult ? (hasError ? "failed" : "executed") : "not-executed";

  const summary = op.customDisplayName || op.operatorID;
  const showProperties = !useRedact || hasError;

  const lines: string[] = [];
  lines.push(`### Operator \`${op.operatorID}\` (${op.operatorType}, ${status})`);
  lines.push(`Summary: ${summary}`);

  if (inputSchemaMap) {
    for (const [portId, schema] of Object.entries(inputSchemaMap)) {
      if (schema) {
        lines.push(`Input Schema (port ${parsePortIndex(portId)}): ${formatSchema(schema)}`);
      }
    }
  }

  if (showProperties) {
    const props = op.operatorProperties;
    if (props && Object.keys(props).length > 0) {
      lines.push("Properties:");
      for (const [key, value] of Object.entries(props)) {
        if (value !== undefined && value !== null && value !== "") {
          const valueStr = typeof value === "string" ? value : JSON.stringify(value);
          lines.push(`  ${key}: ${valueStr}`);
        }
      }
    }
  }

  if (outputSchemaMap) {
    const firstSchema = Object.values(outputSchemaMap).find(s => s !== undefined);
    if (firstSchema) {
      lines.push(`Output Schema: ${formatSchema(firstSchema)}`);
    }
  }

  if (compilationError) {
    lines.push(`Compilation Error: ${compilationError.message}`);
  }

  if (execResult) {
    lines.push("Result:");
    const indented = execResult
      .split("\n")
      .map(l => "  " + l)
      .join("\n");
    lines.push(indented);
  }

  return lines.join("\n");
}

function formatSchema(schema: PortSchema): string {
  const attrs = schema.map(a => `${a.attributeName}: ${a.attributeType}`);
  return `[${attrs.join(", ")}]`;
}

function parsePortIndex(portId: string): string {
  const idx = portId.indexOf("_");
  return idx >= 0 ? portId.substring(0, idx) : portId;
}
