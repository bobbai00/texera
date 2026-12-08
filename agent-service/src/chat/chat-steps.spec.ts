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

// What the people in a chat are told of it: its steps, made from its messages as they are kept.

import { describe, expect, test } from "bun:test";
import { CUT_OFF, cutOffStep } from "../agent/conversation";
import type { ChatStep } from "../types/chat";
import { chatStepOf, chatStepsOf } from "./chat";
import type { ChatMessage } from "./chat-store";

const alice = { uid: 3, name: "Alice" };
const bob = { uid: 4, name: "Bob" };

describe("a chat's steps, from its messages as they are kept", () => {
  const call = (toolCallId: string, toolName: string, input: unknown = {}) =>
    ({ type: "tool-call", toolCallId, toolName, input }) as const;
  const result = (toolCallId: string, toolName: string, output: any) =>
    ({ type: "tool-result", toolCallId, toolName, output }) as const;
  const cohort = { kind: "dataset", id: 5, name: "Cohort", ownerEmail: "alice@example.com" };
  const found = { text: "1 dataset:\n- Cohort", resources: [cohort] };
  const messages: ChatMessage[] = [
    {
      // A person's own words: the model reads them under their name, and the chat shows them as they are.
      message: { role: "user", content: "What data is there?" },
      sender: alice,
      sentAt: 10,
      step: "s1",
      turn: "t1",
      shown: { references: [cohort as any] },
    },
    {
      message: { role: "assistant", content: [{ type: "text", text: "Looking." }, call("c1", "list_resources")] },
      sentAt: 20,
      step: "s2",
      turn: "t1",
    },
    {
      message: { role: "tool", content: [result("c1", "list_resources", { type: "text", value: found.text })] },
      sentAt: 20,
      step: "s2",
      turn: "t1",
      shown: { outputs: { c1: found } },
    },
    {
      message: {
        role: "assistant",
        content: [
          call("c2", "edit_workflow"),
          call("c3", "execute_workflow"),
          call("q1", "ask_user", { question: "Which?" }),
        ],
      },
      sentAt: 30,
      step: "s3",
      turn: "t1",
    },
    {
      message: {
        role: "tool",
        content: [
          result("c2", "edit_workflow", {
            type: "text",
            value: "[ERROR] The batch is empty: give operators to write, operators to delete, or both.",
          }),
          result("c3", "execute_workflow", { type: "error-text", value: "the unit is away" }),
        ],
      },
      sentAt: 30,
      step: "s3",
      turn: "t1",
    },
    {
      message: {
        role: "tool",
        content: [result("q1", "ask_user", { type: "text", value: "The person was asked." })],
      },
      sentAt: 30,
      step: "s3",
      turn: "t1",
      modelOnly: true,
    },
    { message: { role: "user", content: "The first" }, sender: bob, sentAt: 40, step: "s4", turn: "t2" },
    { message: { role: "assistant", content: "Done." }, sentAt: 50, step: "s5", turn: "t2" },
  ];

  test("are a person's message as they wrote it, under their name, and each step of the agent's answer", () => {
    expect(chatStepsOf(messages)).toEqual([
      {
        id: "s1",
        messageId: "t1",
        role: "user",
        content: "What data is there?",
        timestamp: 10,
        isEnd: true,
        author: alice,
        references: [cohort as any],
      },
      {
        id: "s2",
        messageId: "t1",
        role: "agent",
        content: "Looking.",
        timestamp: 20,
        isEnd: false,
        toolCalls: [{ toolName: "list_resources", toolCallId: "c1", input: {} }],
        // What the tool answered besides its words, to draw the cards from.
        toolResults: [{ toolCallId: "c1", output: found, isError: false }],
      },
      {
        id: "s3",
        messageId: "t1",
        role: "agent",
        content: "",
        timestamp: 30,
        isEnd: true,
        toolCalls: [
          { toolName: "edit_workflow", toolCallId: "c2", input: {} },
          { toolName: "execute_workflow", toolCallId: "c3", input: {} },
          { toolName: "ask_user", toolCallId: "q1", input: { question: "Which?" } },
        ],
        // A tool's own refusal and a call that failed are errors; what only the model reads is no result here.
        toolResults: [
          {
            toolCallId: "c2",
            output: "[ERROR] The batch is empty: give operators to write, operators to delete, or both.",
            isError: true,
          },
          { toolCallId: "c3", output: "the unit is away", isError: true },
        ],
      },
      { id: "s4", messageId: "t2", role: "user", content: "The first", timestamp: 40, isEnd: true, author: bob },
      {
        id: "s5",
        messageId: "t2",
        role: "agent",
        content: "Done.",
        timestamp: 50,
        isEnd: true,
        toolCalls: [],
        toolResults: [],
      },
    ]);
  });

  test("show a message in parts by its words, and one that names no sender under no name", () => {
    const inParts: ChatMessage = {
      message: {
        role: "user",
        content: [
          { type: "text", text: "Look at " },
          { type: "text", text: "this" },
        ],
      },
      sentAt: 1,
      step: "s1",
      turn: "t1",
    };

    expect(chatStepOf([inParts], true)).toEqual({
      id: "s1",
      messageId: "t1",
      role: "user",
      content: "Look at this",
      timestamp: 1,
      isEnd: true,
    });
  });

  test("leave the answer under way open: its last step so far is not the answer's last", () => {
    const underWay = chatStepsOf(messages.slice(0, 5), "t1");
    expect(underWay.map(step => [step.id, step.isEnd])).toEqual([
      ["s1", true],
      ["s2", false],
      ["s3", false],
    ]);
    expect(chatStepsOf(messages, "t2").map(step => step.isEnd)).toEqual([true, false, true, true, false]);
  });

  test("are told one at a time as the agent records them", () => {
    expect(chatStepOf(messages.slice(1, 3), false)).toEqual(chatStepsOf(messages)[1]);
    expect(chatStepOf(messages.slice(7), true)).toEqual(chatStepsOf(messages)[4]);
  });

  test("are none for a chat without messages", () => {
    expect(chatStepsOf([])).toEqual([]);
  });
});

describe("a chat's steps, when its last answer was cut off", () => {
  const asked: ChatMessage = {
    message: { role: "user", content: "Build it" },
    sender: alice,
    sentAt: 10,
    step: "s1",
    turn: "t1",
  };
  const calling: ChatMessage = {
    message: {
      role: "assistant",
      content: [{ type: "tool-call", toolCallId: "c1", toolName: "get_workflow", input: {} }],
    },
    sentAt: 20,
    step: "s2",
    turn: "t1",
  };
  /** The step that ends such an answer, as it is shown before anything writes it into the chat. */
  const ending = (timestamp: number): ChatStep => ({
    id: cutOffStep("t1"),
    messageId: "t1",
    role: "agent",
    content: CUT_OFF,
    timestamp,
    isEnd: true,
    toolCalls: [],
    toolResults: [],
  });

  test("end on a step that says so, which is in no message yet: showing a chat adds nothing to it", () => {
    // Cut off after the person's message, and after a call that has no result.
    expect(chatStepsOf([asked])).toEqual([expect.objectContaining({ id: "s1", isEnd: true }), ending(10)]);
    const steps = chatStepsOf([asked, calling]);
    expect(steps.map(step => [step.id, step.isEnd])).toEqual([
      ["s1", true],
      // The step the answer stopped in is not its last: the one that says it was cut off is.
      ["s2", false],
      ["t1-cut-off", true],
    ]);
    expect(steps[2]).toEqual(ending(20));
  });

  test("show no such step while the answer is under way, nor after an answer that ended", () => {
    expect(chatStepsOf([asked, calling], "t1").map(step => step.id)).toEqual(["s1", "s2"]);
    const ended: ChatMessage = { message: { role: "assistant", content: "Done." }, sentAt: 30, step: "s3", turn: "t1" };
    expect(chatStepsOf([asked, ended]).map(step => step.id)).toEqual(["s1", "s3"]);
  });

  test("show it for an earlier answer while the next one is only starting: that one is not the one under way", () => {
    // The next message arrived, and the turn that answers it has not added anything yet.
    expect(chatStepsOf([asked, calling], "t2").map(step => [step.id, step.isEnd])).toEqual([
      ["s1", true],
      ["s2", false],
      ["t1-cut-off", true],
    ]);
  });

  test("show the same step, under the same id, once the next message has written it into the chat", () => {
    // What the agent adds before the next message (endCutOffAnswer): a result for the call, and the step that ends.
    const written: ChatMessage[] = [
      asked,
      calling,
      {
        message: {
          role: "tool",
          content: [
            {
              type: "tool-result",
              toolCallId: "c1",
              toolName: "get_workflow",
              output: { type: "error-text", value: "This call was not executed." },
            },
          ],
        },
        sentAt: 40,
        step: "s2",
        turn: "t1",
        modelOnly: true,
      },
      { message: { role: "assistant", content: CUT_OFF }, sentAt: 40, step: cutOffStep("t1"), turn: "t1" },
    ];

    const before = chatStepsOf([asked, calling]);
    const after = chatStepsOf(written);

    expect(after.map(step => step.id)).toEqual(before.map(step => step.id));
    expect(after.at(-1)).toEqual(ending(40));
    // What only the model reads, the result the call was given, shows nothing.
    expect(after[1].toolResults).toEqual([]);
  });
});
