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

import { afterEach, describe, expect, test } from "bun:test";
import { chatStepOf, chatStepsOf } from "./chat";
import { chatStore, InMemoryChatStore, NoSuchChat, useChatStore, type ChatMessage, type ChatStore } from "./chat-store";

const alice = { uid: 3, name: "Alice" };
const bob = { uid: 4, name: "Bob" };
const message = (content: string, more: Partial<ChatMessage> = {}): ChatMessage => ({
  message: { role: "user", content },
  sentAt: 1_700_000_000_000,
  step: "s1",
  turn: "t1",
  ...more,
});

describe("the store the chats are kept in", () => {
  const original = chatStore("anyone's token");
  afterEach(() => useChatStore(original));

  test("is one that keeps them in memory, the same for everyone, unless another is given", async () => {
    expect(original).toBeInstanceOf(InMemoryChatStore);
    expect(chatStore("someone else's token")).toBe(original);

    const another: ChatStore = new InMemoryChatStore();
    useChatStore(another);

    expect(chatStore("anyone's token")).toBe(another);
  });

  test("is asked in the name of a user: a store elsewhere is made for whoever asks, from their token", async () => {
    const asked: string[] = [];
    const stores = new Map<string, ChatStore>();
    useChatStore(token => {
      asked.push(token);
      if (!stores.has(token)) stores.set(token, new InMemoryChatStore());
      return stores.get(token)!;
    });

    const hers = chatStore("alice-token");
    await hers.create({ title: "Hers", modelType: "m", createdBy: alice });

    expect(asked).toEqual(["alice-token"]);
    expect(chatStore("alice-token")).toBe(hers);
    expect(await chatStore("bob-token").listByUser(3)).toEqual([]);
  });
});

describe("InMemoryChatStore", () => {
  test("starts a chat with what it is given, an id of its own and the time, and no messages", async () => {
    const store = new InMemoryChatStore();

    const chat = await store.create({ title: "New chat", modelType: "claude", createdBy: alice, workflowId: 7 });
    const other = await store.create({ title: "New chat", modelType: "claude", createdBy: alice });

    expect(chat).toMatchObject({ title: "New chat", modelType: "claude", createdBy: alice, workflowId: 7 });
    expect(chat.id).toMatch(/^chat-1-[0-9a-f]{8}$/);
    expect(other.id).not.toBe(chat.id);
    expect(other.workflowId).toBeUndefined();
    expect(Math.abs(chat.createdAt - Date.now())).toBeLessThan(5_000);
    expect(await store.load(chat.id)).toEqual({ chat, messages: [] });
  });

  test("lists a user's chats and a workflow's, oldest first", async () => {
    const store = new InMemoryChatStore();
    const hers = await store.create({ title: "One", modelType: "m", createdBy: alice });
    const his = await store.create({ title: "Two", modelType: "m", createdBy: bob, workflowId: 7 });
    const hersToo = await store.create({ title: "Three", modelType: "m", createdBy: alice, workflowId: 7 });

    expect((await store.listByUser(3)).map(chat => chat.id)).toEqual([hers.id, hersToo.id]);
    expect((await store.listByUser(4)).map(chat => chat.id)).toEqual([his.id]);
    expect((await store.listByWorkflow(7)).map(chat => chat.id)).toEqual([his.id, hersToo.id]);
    expect(await store.listByUser(9)).toEqual([]);
    expect(await store.listByWorkflow(8)).toEqual([]);
  });

  test("keeps each message after the last, with who sent it and when", async () => {
    const store = new InMemoryChatStore();
    const { id } = await store.create({ title: "One", modelType: "m", createdBy: alice });
    const first = message("Alice: Hello", { sender: alice, shown: { text: "Hello" } });
    const second = message("Bob: And me?", { sender: bob, sentAt: 1_700_000_000_500, step: "s2", turn: "t2" });

    await store.append(id, first);
    await store.append(id, second);

    expect((await store.load(id))!.messages).toEqual([first, second]);
  });

  test("names the workflow a chat builds, and gives a chat another name", async () => {
    const store = new InMemoryChatStore();
    const chat = await store.create({ title: "New chat", modelType: "m", createdBy: alice });
    await store.append(chat.id, message("Alice: Build it"));

    expect(await store.setWorkflow(chat.id, 7)).toEqual({ ...chat, workflowId: 7 });
    expect(await store.rename(chat.id, "Build it")).toEqual({ ...chat, workflowId: 7, title: "Build it" });

    // The chat is the workflow's from then on, and still its creator's, with its messages as they were.
    expect((await store.listByWorkflow(7)).map(each => each.title)).toEqual(["Build it"]);
    expect((await store.listByUser(3)).map(each => each.workflowId)).toEqual([7]);
    expect((await store.load(chat.id))!.messages).toHaveLength(1);
  });

  test("ends a chat with its messages, and says so of a chat that is not there", async () => {
    const store = new InMemoryChatStore();
    const chat = await store.create({ title: "One", modelType: "m", createdBy: alice });
    await store.append(chat.id, message("Alice: Hello"));

    await store.delete(chat.id);
    await store.delete(chat.id);

    expect(await store.load(chat.id)).toBeUndefined();
    expect(await store.listByUser(3)).toEqual([]);
    expect(store.append(chat.id, message("Alice: Again"))).rejects.toBeInstanceOf(NoSuchChat);
    expect(store.rename("nope", "x")).rejects.toThrow("There is no chat nope.");
    expect(store.setWorkflow("nope", 7)).rejects.toBeInstanceOf(NoSuchChat);
  });

  test("takes and gives copies, of what JSON holds: nothing it keeps is shared with whoever uses it", async () => {
    const store = new InMemoryChatStore();
    const chat = await store.create({ title: "One", modelType: "m", createdBy: alice });
    const given = message("Alice: Hello", { shown: { text: "Hello", references: [] } });
    await store.append(chat.id, given);

    // Changing what was given, or what was read, changes nothing that is kept.
    given.shown!.text = "changed after it was kept";
    const read = (await store.load(chat.id))!;
    read.messages[0].message.content = "changed after it was read";
    read.chat.title = "changed";
    chat.title = "changed too";

    const again = (await store.load(chat.id))!;
    expect(again.chat.title).toBe("One");
    expect(again.messages[0]).toMatchObject({
      message: { role: "user", content: "Alice: Hello" },
      shown: { text: "Hello" },
    });
    // What is undefined is not kept as such, as in a store elsewhere.
    await store.append(chat.id, message("x", { sender: undefined }));
    expect("sender" in (await store.load(chat.id))!.messages[1]).toBe(false);
  });
});

describe("a chat's steps, from its messages as they are kept", () => {
  const call = (toolCallId: string, toolName: string, input: unknown = {}) =>
    ({ type: "tool-call", toolCallId, toolName, input }) as const;
  const result = (toolCallId: string, toolName: string, output: any) =>
    ({ type: "tool-result", toolCallId, toolName, output }) as const;
  const cohort = { kind: "dataset", id: 5, name: "Cohort", ownerEmail: "alice@example.com" };
  const found = { text: "1 dataset:\n- Cohort", resources: [cohort] };
  const messages: ChatMessage[] = [
    {
      message: {
        role: "user",
        content: "Alice: What data is there?\n\nPicked to go with this message:\n- dataset Cohort",
      },
      sender: alice,
      sentAt: 10,
      step: "s1",
      turn: "t1",
      shown: { text: "What data is there?", references: [cohort as any] },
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
          call("c2", "delete_operator"),
          call("c3", "execute_operator"),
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
          result("c2", "delete_operator", { type: "text", value: "[ERROR] Operator ghost not found" }),
          result("c3", "execute_operator", { type: "error-text", value: "the unit is away" }),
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
    { message: { role: "user", content: "Bob: The first" }, sender: bob, sentAt: 40, step: "s4", turn: "t2" },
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
          { toolName: "delete_operator", toolCallId: "c2", input: {} },
          { toolName: "execute_operator", toolCallId: "c3", input: {} },
          { toolName: "ask_user", toolCallId: "q1", input: { question: "Which?" } },
        ],
        // A tool's own refusal and a call that failed are errors; what only the model reads is no result here.
        toolResults: [
          { toolCallId: "c2", output: "[ERROR] Operator ghost not found", isError: true },
          { toolCallId: "c3", output: "the unit is away", isError: true },
        ],
      },
      // A message that was kept as it was written is shown as it is read.
      { id: "s4", messageId: "t2", role: "user", content: "Bob: The first", timestamp: 40, isEnd: true, author: bob },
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

  test("leave the answer under way open: its last step so far is not the answer's last", () => {
    const underWay = chatStepsOf(messages.slice(0, 5), "t1");
    expect(underWay.map(step => [step.id, step.isEnd])).toEqual([
      ["s1", true],
      ["s2", false],
      ["s3", false],
    ]);
    // An answer that is not under way is over, however it stopped.
    expect(chatStepsOf(messages.slice(0, 5)).at(-1)!.isEnd).toBe(true);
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
