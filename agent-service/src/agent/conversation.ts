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

import type { ModelMessage } from "ai";
import type { ChatMessage } from "../chat/chat-store";
import { TOOL_NAME_CREATE_COMPUTING_UNIT, TOOL_NAME_USE_COMPUTING_UNIT } from "./tools/conversation-tools";
import { messageFrom, picked } from "./util/context-utils";

export interface Conversation {
  /**
   * The rid of the conversation, where it is one of the catalog's, as a chat is: what a request that is made for
   * the conversation names, so that what it makes is recorded as made in the chat.
   */
  readonly rid?: number;
  /** The messages so far, first to last. */
  messages(): Promise<ChatMessage[]>;
  /**
   * Adds messages after the last, all of them or none: a step's messages are added together. It fails with
   * ConversationMovedOn when someone else added to the conversation meanwhile.
   *
   * @returns the messages as they are kept: where they are kept says who sent a person's
   */
  append(messages: ChatMessage[]): Promise<ChatMessage[]>;
  /** The conversation builds this workflow from here on: one of a chat that started without a workflow. */
  setWorkflow?(workflowId: number): Promise<void>;
  /** Records that the conversation read a dataset or a model, by its id. */
  recordRead?(resourceId: number): Promise<void>;
}

/**
 * Someone else added to the conversation while the agent was answering. Nothing more of the answer is added, so
 * that two writers never interleave: the answer fails with this, and what it had added so far stays where it is.
 */
export class ConversationMovedOn extends Error {
  constructor() {
    super(
      "Someone else wrote in this chat while the agent was answering, so the answer stops here. " +
        "Read what was added, and send your message again."
    );
  }
}

/** What ends an answer that was cut off, as when the service stopped under it. */
export const CUT_OFF = "This answer was cut off before it ended. Send another message to continue.";

/** The step that ends a turn that was cut off: the same wherever it is said, shown or kept. */
export const cutOffStep = (turn: string): string => `${turn}-cut-off`;

/**
 * A kept message as the model reads it. A person's message is read under the name of whoever sent it, with what
 * they picked to go with it, so that the model can tell who is speaking in a chat several people write in. Every
 * other message is read as it is kept.
 */
export function asRead({ message, sender, shown }: ChatMessage): ModelMessage {
  if (message.role !== "user" || !sender) return message;
  if (typeof message.content === "string") {
    return { ...message, content: messageFrom(sender.name, message.content, shown?.references) };
  }
  // A message in parts keeps its parts, between its sender's name and what they picked.
  const references = picked(shown?.references);
  return {
    ...message,
    content: [
      { type: "text", text: `${messageFrom(sender.name, "").trimEnd()}` },
      ...message.content,
      ...(references ? [{ type: "text" as const, text: references }] : []),
    ],
  };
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

  async append(messages: ChatMessage[]): Promise<ChatMessage[]> {
    this.kept.push(...messages);
    return messages;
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
