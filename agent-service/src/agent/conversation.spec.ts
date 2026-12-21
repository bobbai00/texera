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

import { describe, expect, test } from "bun:test";
import type { ModelMessage } from "ai";
import type { ChatMessage } from "../chat/chat-store";
import { asRead, callsWithoutResult, OwnConversation, turnCutOffIn, unitsChosenIn } from "./conversation";

/** A kept message of a step and a turn, with what else a test gives it. */
const kept = (message: ModelMessage, step: string, turn: string, more: Partial<ChatMessage> = {}): ChatMessage => ({
  message,
  sentAt: 0,
  step,
  turn,
  ...more,
});
const said = (name: string, uid: number, content: string, step: string, turn: string) =>
  kept({ role: "user", content }, step, turn, { sender: { uid, name } });
const calling = (step: string, turn: string, ...calls: [id: string, toolName: string][]) =>
  kept(
    {
      role: "assistant",
      content: calls.map(([toolCallId, toolName]) => ({ type: "tool-call", toolCallId, toolName, input: {} })),
    },
    step,
    turn
  );
const answering = (step: string, turn: string, toolCallId: string, toolName: string, more: Partial<ChatMessage> = {}) =>
  kept(
    {
      role: "tool",
      content: [{ type: "tool-result", toolCallId, toolName, output: { type: "text", value: "done" } }],
    },
    step,
    turn,
    more
  );
const answer = (content: string, step: string, turn: string) => kept({ role: "assistant", content }, step, turn);

describe("OwnConversation", () => {
  test("is the messages of the steps on the way to the step the agent is at, in the order they were added", async () => {
    let path = ["s1", "s2"];
    const conversation = new OwnConversation(() => path);
    const first = [said("Alice", 3, "one", "s1", "t1")];
    // What is added is answered as it is kept.
    expect(await conversation.append(first)).toEqual(first);
    await conversation.append([answer("first answer", "s2", "t1")]);
    // An answer that was abandoned for another: its step is not on the way to where the agent is now.
    await conversation.append([answer("second answer", "s3", "t1")]);

    expect((await conversation.messages()).map(each => each.step)).toEqual(["s1", "s2"]);
    path = ["s1", "s3"];
    expect((await conversation.messages()).map(each => each.step)).toEqual(["s1", "s3"]);

    conversation.clear();
    expect(await conversation.messages()).toEqual([]);
  });
});

describe("asRead", () => {
  const diabetes = { kind: "dataset" as const, id: 7, name: "Diabetes", ownerEmail: "alice@texera.io" };

  test("has the model read a person's words under the name of whoever sent them, with what they picked", () => {
    const message = said("Alice", 3, "how many rows?", "s1", "t1");

    // The words are kept as the person wrote them, and read under the name of their sender.
    expect(message.message.content).toBe("how many rows?");
    expect(asRead(message)).toEqual({ role: "user", content: "Alice: how many rows?" });

    const withPicked = asRead({ ...message, shown: { references: [diabetes] } });
    expect(withPicked.content).toBe(
      "Alice: how many rows?\n\nPicked to go with this message:\n- dataset Diabetes (rid 7, owner: alice@texera.io)"
    );
  });

  test("names the newest version of what a person picked by its vno, and by no path", () => {
    const versioned = { ...diabetes, version: "v3", vno: 3 };
    const read = asRead({ ...said("Alice", 3, "use this", "s1", "t1"), shown: { references: [versioned] } });

    expect(read.content).toBe(
      "Alice: use this\n\nPicked to go with this message:\n" +
        '- dataset Diabetes (rid 7, owner: alice@texera.io), newest version: vno 3 "v3"'
    );
    expect(read.content).not.toContain("/dataset/");
  });

  test("keeps the parts of a message in parts, between its sender's name and what they picked", () => {
    const inParts = kept({ role: "user", content: [{ type: "text", text: "look at this" }] }, "s1", "t1", {
      sender: { uid: 3, name: "Alice" },
      shown: { references: [diabetes] },
    });

    expect(asRead(inParts).content).toEqual([
      { type: "text", text: "Alice:" },
      { type: "text", text: "look at this" },
      { type: "text", text: "Picked to go with this message:\n- dataset Diabetes (rid 7, owner: alice@texera.io)" },
    ]);
  });

  test("has the model read a message about an operation as about that operation of the chat's workflow", () => {
    const densities = {
      kind: "operator" as const,
      workflowId: 8,
      operatorId: "op6",
      name: "Calculate densities",
      operatorType: "PythonUDFV2",
    };
    const about =
      'This message is about the operation "Calculate densities" (id op6, type PythonUDFV2) of this chat\'s workflow.';
    const message = said("Bob", 4, "Also give the density of both sides together.", "s1", "t1");

    expect(asRead({ ...message, shown: { references: [densities] } }).content).toBe(
      `Bob: Also give the density of both sides together.\n\n${about}`
    );
    const inParts = kept({ role: "user", content: [{ type: "text", text: "And both sides?" }] }, "s1", "t1", {
      sender: { uid: 4, name: "Bob" },
      shown: { references: [densities] },
    });
    expect(asRead(inParts).content).toEqual([
      { type: "text", text: "Bob:" },
      { type: "text", text: "And both sides?" },
      { type: "text", text: about },
    ]);
  });

  test("has every other message read as it is kept", () => {
    const called = calling("s2", "t1", ["c1", "get_workflow"]);
    const result = answering("s2", "t1", "c1", "get_workflow", { shown: { outputs: { c1: { text: "done" } } } });
    // A message of no one, as of an agent that talks with one person, is read as it is.
    const plain = kept({ role: "user", content: "hello" }, "s1", "t1");

    expect(asRead(called)).toBe(called.message);
    expect(asRead(result)).toBe(result.message);
    expect(asRead(plain)).toBe(plain.message);
  });
});

describe("callsWithoutResult", () => {
  test("finds the calls of the last step that have no result", () => {
    const messages = [
      said("Alice", 3, "go", "s1", "t1"),
      calling("s2", "t1", ["c1", "get_workflow"]),
      answering("s2", "t1", "c1", "get_workflow"),
      calling("s3", "t1", ["c2", "edit_workflow"], ["c3", "execute_workflow"]),
      answering("s3", "t1", "c2", "edit_workflow"),
    ];

    expect(callsWithoutResult(messages)).toEqual({
      step: "s3",
      turn: "t1",
      calls: [{ toolCallId: "c3", toolName: "execute_workflow" }],
    });
    expect(callsWithoutResult(messages.slice(0, 4))?.calls.map(call => call.toolCallId)).toEqual(["c2", "c3"]);
  });

  test("finds none where every call has a result, or the conversation ends on words", () => {
    const whole = [
      said("Alice", 3, "go", "s1", "t1"),
      calling("s2", "t1", ["c1", "get_workflow"]),
      answering("s2", "t1", "c1", "get_workflow"),
    ];

    expect(callsWithoutResult([])).toBeUndefined();
    expect(callsWithoutResult(whole)).toBeUndefined();
    expect(callsWithoutResult([...whole, answer("done", "s3", "t1")])).toBeUndefined();
    expect(callsWithoutResult(whole.slice(0, 1))).toBeUndefined();
  });
});

describe("turnCutOffIn", () => {
  const asked = said("Alice", 3, "go", "s1", "t1");
  const called = calling("s2", "t1", ["c1", "get_workflow"]);
  const read = answering("s2", "t1", "c1", "get_workflow");

  test("is the turn of a conversation that stops in the middle of an answer", () => {
    // On a message nothing answers, on a call without its result, and on a result the model was to read next.
    expect(turnCutOffIn([asked])).toBe("t1");
    expect(turnCutOffIn([asked, called])).toBe("t1");
    expect(turnCutOffIn([asked, called, read])).toBe("t1");
  });

  test("is none for a conversation whose last answer ended, or that has no message", () => {
    expect(turnCutOffIn([])).toBeUndefined();
    // On the agent's words, and on what the agent wrote itself for a call that was not executed, as a question.
    expect(turnCutOffIn([asked, called, read, answer("done", "s3", "t1")])).toBeUndefined();
    expect(
      turnCutOffIn([
        asked,
        calling("s2", "t1", ["q1", "ask_user"]),
        answering("s2", "t1", "q1", "ask_user", { modelOnly: true }),
      ])
    ).toBeUndefined();
  });
});

describe("unitsChosenIn", () => {
  const unit = (id: number, status = "Running") => ({ text: "chosen", unit: { id, name: `Unit ${id}`, status } });

  test("is the unit each person's turns execute on, and the one chosen last, as the kept results tell", () => {
    const chosen = unitsChosenIn([
      said("Alice", 3, "use mine", "s1", "t1"),
      calling("s2", "t1", ["c1", "use_computing_unit"]),
      answering("s2", "t1", "c1", "use_computing_unit", { shown: { outputs: { c1: unit(4) } } }),
      said("Bob", 4, "make me one", "s3", "t2"),
      calling("s4", "t2", ["c2", "create_computing_unit"]),
      answering("s4", "t2", "c2", "create_computing_unit", { shown: { outputs: { c2: unit(9) } } }),
      said("Alice", 3, "the other one", "s5", "t3"),
      calling("s6", "t3", ["c3", "use_computing_unit"]),
      answering("s6", "t3", "c3", "use_computing_unit", { shown: { outputs: { c3: unit(5) } } }),
    ]);

    expect([...chosen.byUser]).toEqual([
      [3, 5],
      [4, 9],
    ]);
    expect(chosen.last).toBe(5);
  });

  test("takes no unit as chosen that was refused, that is not Running yet, or that another tool names", () => {
    const chosen = unitsChosenIn([
      said("Alice", 3, "use it", "s1", "t1"),
      // Refused: the result is words alone.
      calling("s2", "t1", ["c1", "use_computing_unit"]),
      answering("s2", "t1", "c1", "use_computing_unit"),
      // Made, and still starting.
      calling("s3", "t1", ["c2", "create_computing_unit"]),
      answering("s3", "t1", "c2", "create_computing_unit", { shown: { outputs: { c2: unit(12, "Pending") } } }),
      // Listed, not chosen.
      calling("s4", "t1", ["c3", "list_computing_units"]),
      answering("s4", "t1", "c3", "list_computing_units", {
        shown: { outputs: { c3: { text: "1", unit: unit(4).unit } } },
      }),
    ]);

    expect([...chosen.byUser]).toEqual([]);
    expect(chosen.last).toBeUndefined();
  });
});
