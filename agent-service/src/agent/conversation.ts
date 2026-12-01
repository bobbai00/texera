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

// An agent's conversation: the list of messages the model reads after its system prompt, and nothing else. A turn
// reads the list, adds the person's message to it, and adds each step of the answer as the step ends. Nothing is
// taken from the list or changed in it, so each request to the model begins with the request before it.
//
// The agent keeps none of it itself. A chat's agent is given the chat's own list, which the chat store keeps
// (chat/chat-store.ts): an agent made anew for the chat, as after a restart, goes on from the same list. An agent
// that is given none keeps one in memory for as long as it lives.

import type { ChatMessage } from "../chat/chat-store";
import { TOOL_NAME_CREATE_COMPUTING_UNIT, TOOL_NAME_USE_COMPUTING_UNIT } from "./tools/conversation-tools";

export interface Conversation {
  /** The messages so far, first to last: what the model reads. */
  messages(): Promise<ChatMessage[]>;
  /** Adds a message after the last. */
  append(message: ChatMessage): Promise<void>;
  /** The conversation builds this workflow from here on: one of a chat that started without a workflow. */
  setWorkflow?(workflowId: number): Promise<void>;
}

/**
 * The conversation of an agent that is given nowhere to keep one: in memory, for as long as the agent lives. It
 * follows the agent's steps: a message of a step that is not on the way to the step the agent is at, as of an answer
 * that was abandoned for another, is not part of it.
 */
export class OwnConversation implements Conversation {
  private kept: ChatMessage[] = [];

  /** @param path the steps on the way to the one the agent is at, by id */
  constructor(private readonly path: () => string[]) {}

  async messages(): Promise<ChatMessage[]> {
    const on = new Set(this.path());
    return this.kept.filter(message => on.has(message.step));
  }

  async append(message: ChatMessage): Promise<void> {
    this.kept.push(message);
  }

  clear(): void {
    this.kept = [];
  }
}

/**
 * The tool calls at the end of a conversation that have no result, with the step that made them: those of a step
 * that was cut off between its message and its results, as when the service stopped there. Nothing is added after
 * such a step before its calls have results.
 */
export function callsWithoutResult(
  messages: ChatMessage[]
): { step: string; turn: string; calls: { toolCallId: string; toolName: string }[] } | undefined {
  const answered = new Set<string>();
  for (let at = messages.length - 1; at >= 0; at--) {
    const { message, step, turn } = messages[at];
    if (message.role === "tool") {
      for (const part of message.content) if (part.type === "tool-result") answered.add(part.toolCallId);
      continue;
    }
    if (message.role !== "assistant" || typeof message.content === "string") return undefined;
    const calls = message.content
      .filter(part => part.type === "tool-call")
      .filter(call => !answered.has(call.toolCallId))
      .map(({ toolCallId, toolName }) => ({ toolCallId, toolName }));
    return calls.length > 0 ? { step, turn, calls } : undefined;
  }
  return undefined;
}

/**
 * Whether a conversation stops in the middle of an answer, and then the turn it stops in: its last message is a
 * person's, which nothing answers, or the results of tools the model was to read next, or a message whose calls have
 * no results. An answer that ended as it should stops on the agent's words, or on what the agent itself wrote for a
 * call that was not executed, as for a question.
 */
export function turnCutOffIn(messages: ChatMessage[]): string | undefined {
  const last = messages.at(-1);
  if (!last) return undefined;
  const { message } = last;
  if (message.role === "user") return last.turn;
  if (message.role === "tool") return last.modelOnly ? undefined : last.turn;
  return callsWithoutResult(messages) ? last.turn : undefined;
}

/**
 * The computing units chosen in a conversation, as its messages tell: the one each person's turns execute on, by
 * the person's id, and the one chosen last, by anyone. A unit is chosen by a call that says so in its result, which
 * the chat keeps to draw the unit from.
 */
export function unitsChosenIn(messages: ChatMessage[]): { byUser: Map<number, number>; last?: number } {
  const chosen: { byUser: Map<number, number>; last?: number } = { byUser: new Map() };
  let sender: number | undefined;
  for (const { message, sender: by, shown } of messages) {
    if (message.role === "user") sender = by?.uid;
    if (message.role !== "tool") continue;
    for (const part of message.content) {
      if (part.type !== "tool-result") continue;
      if (part.toolName !== TOOL_NAME_USE_COMPUTING_UNIT && part.toolName !== TOOL_NAME_CREATE_COMPUTING_UNIT) continue;
      const { unit } = (shown?.outputs?.[part.toolCallId] ?? {}) as { unit?: { id?: unknown; status?: unknown } };
      // A unit that was made but is not Running yet was not chosen by making it.
      if (typeof unit?.id !== "number" || unit.status !== "Running") continue;
      chosen.last = unit.id;
      if (sender !== undefined) chosen.byUser.set(sender, unit.id);
    }
  }
  return chosen;
}
