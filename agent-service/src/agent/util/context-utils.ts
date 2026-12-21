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

// The few messages of a conversation that the agent writes itself. Everything else the model reads is the AI SDK's
// own: the system prompt, what people said, what the model answered, and what its tools returned.

import type { ModelMessage } from "ai";
import type { OperatorReference, Reference, ResourceReference } from "../../types/chat";
import { ASKED, TOOL_NAME_ASK_USER } from "../tools/loop-tools";

/**
 * A result for each of a step's tool calls that has none, or nothing when every call has one. The SDK executes a
 * step's calls only when the response ended normally, not when it was cut off at the output limit or by a content
 * filter, and it refuses a conversation in which a call has no result. Kept as it is, such a step would fail every
 * later turn. A question is the one call that is never executed: its result says that the person was asked, and any
 * other call's that it was not executed, and why.
 *
 * @param why why the calls were not executed, as a sentence
 */
export function unexecutedToolCallsMessage(
  toolCalls: Array<{ toolCallId: string; toolName: string }>,
  resultsByCallId: { has(toolCallId: string): boolean },
  why: string
): ModelMessage | null {
  const unexecuted = toolCalls.filter(call => !resultsByCallId.has(call.toolCallId));
  if (unexecuted.length === 0) return null;
  return {
    role: "tool",
    content: unexecuted.map(call => ({
      type: "tool-result",
      toolCallId: call.toolCallId,
      toolName: call.toolName,
      output:
        call.toolName === TOOL_NAME_ASK_USER
          ? { type: "text", value: ASKED }
          : { type: "error-text", value: `This call was not executed: ${why}` },
    })),
  };
}

/** Why a call was not executed, when the response that made it did not end normally. */
export function endedWith(finishReason: string): string {
  return `the response that made it ended with finish reason "${finishReason}".`;
}

/** A name on one line, whatever it holds, so that it reads as one name. */
const oneLine = (name: string): string => name.replace(/\s+/g, " ").trim();

/**
 * A person's message as the model reads it in a chat that several people write in: under the name of whoever wrote
 * it, and with what they picked to go with it. The name is on one line, so that it reads as one name and not as the
 * start of someone else's message.
 */
export function messageFrom(name: string, content: string, references: Reference[] = []): string {
  const said = `${oneLine(name)}: ${content}`;
  const withIt = picked(references);
  return withIt ? `${said}\n\n${withIt}` : said;
}

/**
 * What a person picked to go with a message, as the model reads it: the operations of the chat's workflow that the
 * message is about, each by its name and id, then the datasets and models. Nothing when they picked nothing.
 */
export function picked(references: Reference[] = []): string | undefined {
  const operators = references.filter((reference): reference is OperatorReference => reference.kind === "operator");
  const resources = references.filter((reference): reference is ResourceReference => reference.kind !== "operator");
  const operator = ({ name, operatorId, operatorType }: OperatorReference) =>
    `"${oneLine(name)}" (id ${operatorId}, type ${operatorType})`;
  const parts: string[] = [];
  if (operators.length === 1) {
    parts.push(`This message is about the operation ${operator(operators[0])} of this chat's workflow.`);
  } else if (operators.length > 1) {
    parts.push(
      [
        "This message is about these operations of this chat's workflow:",
        ...operators.map(each => `- ${operator(each)}`),
      ].join("\n")
    );
  }
  if (resources.length > 0) {
    parts.push(
      [
        "Picked to go with this message:",
        ...resources.map(
          reference =>
            `- ${reference.kind} ${reference.name} (rid ${reference.id}, owner: ${reference.ownerEmail})` +
            (reference.vno !== undefined
              ? `, newest version: vno ${reference.vno}${reference.version ? ` "${reference.version}"` : ""}`
              : "")
        ),
      ].join("\n")
    );
  }
  return parts.length > 0 ? parts.join("\n\n") : undefined;
}
