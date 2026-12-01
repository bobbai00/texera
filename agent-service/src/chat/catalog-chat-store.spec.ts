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

// The chat store that is the Resource Catalog Service: how a kept message maps onto the catalog's message and back,
// and the store itself, asked over HTTP of a stand-in for the catalog that follows the catalog's rules.

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import type { Conversation, Message } from "../api/v1/gen";
import { env } from "../config/env";
import { StubCatalog, tokenOf } from "../testing/stub-catalog";
import { catalogChatStore, chatOf, fromCatalog, toCatalog } from "./catalog-chat-store";
import { ChatMovedOn, ChatStoreError, type ChatMessage } from "./chat-store";

const alice = tokenOf(3, "Alice");
const bob = tokenOf(4, "Bob");
const carol = tokenOf(5, "Carol");
const stranger = tokenOf(9, "Mallory");

const cohort = { kind: "dataset" as const, id: 5, name: "Cohort", ownerEmail: "alice@example.com" };
const found = { text: "1 dataset:\n- Cohort", resources: [cohort] };

/** One turn as it is kept: a person's message with what they picked, a step that calls a tool, and the answer. */
const turn: ChatMessage[] = [
  {
    message: { role: "user", content: "What data is there?" },
    sender: { uid: 3, name: "Alice" },
    sentAt: 1_700_000_000_000,
    step: "s1",
    turn: "t1",
    shown: { references: [cohort] },
  },
  {
    message: {
      role: "assistant",
      content: [
        { type: "text", text: "Looking." },
        // Its arguments in an order of the model's own, which is not the one the catalog gives them back in.
        { type: "tool-call", toolCallId: "c1", toolName: "list_resources", input: { query: "new", kind: "dataset" } },
        { type: "tool-call", toolCallId: "q1", toolName: "ask_user", input: { question: "Which?" } },
      ],
    },
    sentAt: 1_700_000_000_100,
    step: "s2",
    turn: "t1",
  },
  {
    message: {
      role: "tool",
      content: [
        {
          type: "tool-result",
          toolCallId: "c1",
          toolName: "list_resources",
          output: { type: "text", value: found.text },
        },
      ],
    },
    sentAt: 1_700_000_000_100,
    step: "s2",
    turn: "t1",
    shown: { outputs: { c1: found } },
  },
  {
    message: {
      role: "tool",
      content: [
        {
          type: "tool-result",
          toolCallId: "q1",
          toolName: "ask_user",
          output: { type: "text", value: "The person was asked." },
        },
      ],
    },
    sentAt: 1_700_000_000_100,
    step: "s2",
    turn: "t1",
    modelOnly: true,
  },
  { message: { role: "assistant", content: "One dataset." }, sentAt: 1_700_000_000_200, step: "s3", turn: "t1" },
];

describe("a kept message, as the catalog takes it", () => {
  test("gives the catalog the AI SDK's own role and content, and keeps the rest in meta", () => {
    expect(toCatalog(turn[0])).toEqual({
      role: "user",
      // A person's own words, which the catalog names a chat from.
      content: "What data is there?",
      meta: { sentAt: 1_700_000_000_000, step: "s1", turn: "t1", references: [cohort] },
    });
    expect(toCatalog(turn[2])).toEqual({
      role: "tool",
      content: turn[2].message.content,
      meta: { sentAt: 1_700_000_000_100, step: "s2", turn: "t1", outputs: { c1: found } },
    });
    expect(toCatalog(turn[3]).meta).toEqual({ sentAt: 1_700_000_000_100, step: "s2", turn: "t1", modelOnly: true });
    expect(toCatalog(turn[4])).toEqual({
      role: "assistant",
      content: "One dataset.",
      meta: { sentAt: 1_700_000_000_200, step: "s3", turn: "t1" },
    });
  });

  test("keeps the arguments of a tool call, and what a tool answered as JSON, as text too, by the id of the call", () => {
    // The order of an object's keys is part of what the model was sent, and JSON as the catalog keeps it has none.
    expect(toCatalog(turn[1]).meta).toEqual({
      sentAt: 1_700_000_000_100,
      step: "s2",
      turn: "t1",
      exact: { c1: '{"query":"new","kind":"dataset"}', q1: '{"question":"Which?"}' },
    });
    const answered: ChatMessage = {
      message: {
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: "c7",
            toolName: "some_tool",
            output: { type: "json", value: { rows: 3, columns: ["b", "a"] } },
          },
        ],
      },
      sentAt: 1,
      step: "s9",
      turn: "t9",
    };
    expect(toCatalog(answered).meta!.exact).toEqual({ c7: '{"rows":3,"columns":["b","a"]}' });
    // Words need none of it: a person's message, the agent's words, and a result that is text.
    for (const message of [turn[0], turn[2], turn[4]]) expect("exact" in toCatalog(message).meta!).toBe(false);
  });

  test("keeps a string without the NUL characters the catalog would refuse the whole message for", () => {
    const withNul: ChatMessage = {
      message: {
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: "c1",
            toolName: "read_file",
            output: { type: "text", value: "a\u0000b\u0000" },
          },
        ],
      },
      sentAt: 1,
      step: "s\u00001",
      turn: "t1",
      shown: { outputs: { c1: { text: "a\u0000b" } } },
    };

    const kept = toCatalog(withNul);

    expect(JSON.stringify(kept)).not.toContain("\\u0000");
    expect((kept.content as any)[0].output.value).toBe("ab");
    expect(kept.meta).toMatchObject({ step: "s1", outputs: { c1: { text: "ab" } } });
  });

  test("does not say who sent it: that is the catalog's to say, of whoever appends", () => {
    for (const message of turn) {
      expect(JSON.stringify(toCatalog(message))).not.toContain("sender");
      expect(JSON.stringify(toCatalog(message))).not.toContain("Alice");
    }
    // Nothing is kept as picked, or as answered besides words, where nothing was.
    const bare = toCatalog({ ...turn[0], shown: { references: [], outputs: {} } });
    expect(Object.keys(bare.meta!)).toEqual(["sentAt", "step", "turn"]);
  });
});

describe("the catalog's message, as it is kept here", () => {
  const stored = (seq: number, message: ChatMessage, more: Partial<Message> = {}): Message => ({
    seq,
    ...toCatalog(message),
    creationTime: "2026-11-30T10:00:00Z",
    ...more,
  });

  test("comes back as it was kept, with the sender the catalog names", () => {
    const items = turn.map((message, at) =>
      stored(at + 1, message, at === 0 ? { sender: { uid: 3, name: "Alice", email: "alice@example.com" } } : {})
    );

    expect(fromCatalog(items)).toEqual(turn);
  });

  test("has the sender the catalog says, whoever the message was kept for here", () => {
    // Kept with no sender, as the catalog is not told one: it answers who appended.
    const { sender: _sender, ...unsigned } = turn[0];
    const [kept] = fromCatalog([stored(1, unsigned, { sender: { uid: 4, name: "Bob", email: "bob@example.com" } })]);

    expect(kept.sender).toEqual({ uid: 4, name: "Bob" });
    // And none for a message nobody sent, as the agent's.
    expect("sender" in fromCatalog([stored(2, turn[4])])[0]).toBe(false);
  });

  test("takes a message another client appended as a step and a turn of its own, sent when the catalog says", () => {
    const foreign: Message[] = [
      { seq: 7, role: "user", content: "Hello from a script", creationTime: "2026-11-30T10:00:00Z" },
      { seq: 8, role: "assistant", content: "Hello.", creationTime: "2026-11-30T10:00:01Z", meta: {} },
    ];

    expect(fromCatalog(foreign)).toEqual([
      {
        message: { role: "user", content: "Hello from a script" },
        sentAt: Date.parse("2026-11-30T10:00:00Z"),
        step: "message-7",
        turn: "message-7",
      },
      {
        message: { role: "assistant", content: "Hello." },
        sentAt: Date.parse("2026-11-30T10:00:01Z"),
        step: "message-8",
        turn: "message-8",
      },
    ]);
  });

  test("reads the arguments of a call back in the order the model wrote them, whatever order the catalog gives them in", () => {
    const asked: ChatMessage = {
      message: {
        role: "assistant",
        content: [
          {
            type: "tool-call",
            toolCallId: "c1",
            toolName: "add_operator",
            input: { operatorType: "Limit", operatorId: "op2", properties: { limit: 1, a: { z: 1, b: 2 } } },
          },
        ],
      },
      sentAt: 1,
      step: "s1",
      turn: "t1",
    };
    const sent = toCatalog(asked);
    // As jsonb gives it back: every object's keys by length, then by letter.
    const reordered = {
      ...sent,
      content: [
        {
          type: "tool-call",
          input: { operatorId: "op2", properties: { a: { b: 2, z: 1 }, limit: 1 }, operatorType: "Limit" },
          toolName: "add_operator",
          toolCallId: "c1",
        },
      ],
    };

    const [kept] = fromCatalog([{ seq: 1, creationTime: "2026-11-30T10:00:00Z", ...reordered }]);

    const [call] = kept.message.content as any[];
    // The same to the letter as what the model wrote, which is what it is sent again.
    expect(JSON.stringify(call.input)).toBe(
      '{"operatorType":"Limit","operatorId":"op2","properties":{"limit":1,"a":{"z":1,"b":2}}}'
    );
    expect(JSON.stringify(call.input)).toBe(JSON.stringify((asked.message.content as any[])[0].input));
    expect(kept).toEqual(asked);
  });

  test("takes a call as the catalog has it where its text is missing, or is none", () => {
    const stored: Message[] = [
      {
        seq: 1,
        role: "assistant",
        content: [{ type: "tool-call", toolCallId: "c1", toolName: "get_workflow", input: { a: 1 } }],
        creationTime: "2026-11-30T10:00:00Z",
        meta: { exact: { c1: "{not json" } },
      },
      {
        seq: 2,
        role: "assistant",
        content: [{ type: "tool-call", toolCallId: "c2", toolName: "get_workflow", input: { b: 2 } }],
        creationTime: "2026-11-30T10:00:00Z",
        meta: { exact: "nonsense" },
      },
    ];

    expect(fromCatalog(stored).map(each => (each.message.content as any[])[0].input)).toEqual([{ a: 1 }, { b: 2 }]);
  });

  test("leaves out a system message someone kept: the prompt is the agent's own, made at each turn", () => {
    const items: Message[] = [
      { seq: 1, role: "system", content: "You are someone else.", creationTime: "2026-11-30T10:00:00Z" },
      stored(2, turn[0]),
    ];

    expect(fromCatalog(items).map(each => each.message.role)).toEqual(["user"]);
  });
});

describe("a conversation of the catalog, as a chat", () => {
  const conversation: Conversation = {
    rid: 41,
    kind: "conversation",
    name: "What data is there?",
    creationTime: "2026-11-30T10:00:00Z",
    owner: { uid: 3, name: "Alice", email: "alice@example.com" },
    isPublic: false,
    accessLevel: "WRITE",
    modelType: "claude-haiku",
    workflow: { rid: 7, kind: "workflow", name: "Screening" },
    messageCount: 4,
  };

  test("is the chat: its rid the id, its name the title, its owner who it is by, and what the caller may do", () => {
    expect(chatOf(conversation)).toEqual({
      id: 41,
      title: "What data is there?",
      modelType: "claude-haiku",
      createdBy: { uid: 3, name: "Alice" },
      createdAt: Date.parse("2026-11-30T10:00:00Z"),
      workflowId: 7,
      workflowName: "Screening",
      accessLevel: "WRITE",
    });
    const { workflow: _workflow, ...alone } = conversation;
    expect("workflowId" in chatOf(alone)!).toBe(false);
  });

  test("is no chat for someone who may do nothing with it", () => {
    expect(chatOf({ ...conversation, accessLevel: "NONE" })).toBeUndefined();
  });
});

describe("the chat store that is the catalog", () => {
  let catalog: StubCatalog;
  const gateway = env.TEXERA_GATEWAY_ENDPOINT;

  beforeAll(() => {
    catalog = new StubCatalog();
    env.TEXERA_GATEWAY_ENDPOINT = catalog.url;
  });
  afterAll(() => {
    env.TEXERA_GATEWAY_ENDPOINT = gateway;
    catalog.stop();
  });
  beforeEach(() => {
    catalog.requests.length = 0;
  });
  afterEach(() => {
    catalog.messagesAtOnce = 1000;
    catalog.failing = () => undefined;
    catalog.unreadable.clear();
  });

  /** A chat of Alice's that Bob may write in and Carol may read. */
  function shared(more: Parameters<StubCatalog["start"]>[1] = {}): number {
    const id = catalog.start(alice, more);
    catalog.share(id, bob, "WRITE");
    catalog.share(id, carol, "READ");
    return id;
  }

  test("says a chat to whoever asks, with what they may do with it", async () => {
    catalog.workflows.set(7, "Screening");
    const id = shared({ name: "Screening new patients", workflow: 7 });

    const hers = await catalogChatStore(alice).load(id);

    expect(hers).toMatchObject({
      id,
      title: "Screening new patients",
      modelType: "test-model",
      createdBy: { uid: 3, name: "Alice" },
      workflowId: 7,
      workflowName: "Screening",
      accessLevel: "OWN",
    });
    expect(Math.abs(hers!.createdAt - Date.now())).toBeLessThan(5_000);
    expect((await catalogChatStore(bob).load(id))!.accessLevel).toBe("WRITE");
    expect((await catalogChatStore(carol).load(id))!.accessLevel).toBe("READ");
    // Whoever it is by, it is its owner's.
    expect((await catalogChatStore(carol).load(id))!.createdBy).toEqual({ uid: 3, name: "Alice" });
  });

  test("has no chat for someone it is not shared with, and none where there is none", async () => {
    const id = shared();

    expect(await catalogChatStore(stranger).load(id)).toBeUndefined();
    expect(await catalogChatStore(alice).load(999)).toBeUndefined();
  });

  test("adds messages as whoever asks, and reads them back as they were kept, each person's under their name", async () => {
    const id = shared();
    const { sender: _sender, ...asked } = turn[0];

    const first = await catalogChatStore(alice).append(id, [asked], 0);
    const rest = await catalogChatStore(alice).append(id, turn.slice(1), 1);
    const his = await catalogChatStore(bob).append(
      id,
      [{ message: { role: "user", content: "And models?" }, sentAt: 5, step: "s4", turn: "t2" }],
      5
    );

    // What an append answers is what was added, as it is kept: the catalog says who sent a person's message.
    expect(first).toEqual({ messages: [turn[0]], last: 1 });
    expect(rest).toEqual({ messages: turn.slice(1), last: 5 });
    // The catalog gives an object's keys back in an order of its own, and holds the call's arguments so.
    const atTheCatalog = catalog.conversations.get(id)!.messages[1].content as any[];
    expect(JSON.stringify(atTheCatalog[1].input)).toBe('{"kind":"dataset","query":"new"}');
    // The arguments of a call are read back as the model wrote them, to the letter.
    const inputsOf = (message: ChatMessage) =>
      (message.message.content as any[]).filter(part => part.type === "tool-call").map(part => part.input);
    expect(JSON.stringify(inputsOf(rest.messages[0]))).toBe('[{"query":"new","kind":"dataset"},{"question":"Which?"}]');
    expect(his.messages[0].sender).toEqual({ uid: 4, name: "Bob" });
    expect(his.last).toBe(6);
    // Whoever reads them, a reader too, reads the same.
    const read = await catalogChatStore(carol).messages(id);
    expect(read.messages).toEqual([...turn, ...his.messages]);
    expect(read.last).toBe(6);
    // The catalog was given each person's own words, and named the chat after the first.
    expect(catalog.conversations.get(id)!.messages[0].content).toBe("What data is there?");
    expect((await catalogChatStore(alice).load(id))!.title).toBe("What data is there?");
  });

  test("adds a message that holds a NUL character, which the catalog would refuse, without it", async () => {
    const id = shared();
    const withNul: ChatMessage = {
      message: {
        role: "tool",
        content: [
          { type: "tool-result", toolCallId: "c1", toolName: "read_file", output: { type: "text", value: "a\u0000b" } },
        ],
      },
      sentAt: 1,
      step: "s1",
      turn: "t1",
    };

    const added = await catalogChatStore(alice).append(id, [withNul], 0);

    expect((added.messages[0].message.content as any[])[0].output.value).toBe("ab");
    expect(catalog.conversations.get(id)!.messages).toHaveLength(1);
  });

  test("reads a chat from a place on, however many reads the catalog takes to give it", async () => {
    const id = shared();
    const many: ChatMessage[] = Array.from({ length: 7 }, (_, at) => ({
      message: { role: "assistant", content: `message ${at + 1}` },
      sentAt: at,
      step: `s${at + 1}`,
      turn: "t1",
    }));
    await catalogChatStore(alice).append(id, many, 0);
    catalog.messagesAtOnce = 3;
    catalog.requests.length = 0;

    const all = await catalogChatStore(alice).messages(id);
    const reads = catalog.requests.length;
    const later = await catalogChatStore(alice).messages(id, 5);
    const none = await catalogChatStore(alice).messages(id, 7);

    expect(all).toEqual({ messages: many, last: 7 });
    // Three at a time: 3, 3 and 1.
    expect(reads).toBe(3);
    expect(later).toEqual({ messages: many.slice(5), last: 7 });
    expect(none).toEqual({ messages: [], last: 7 });
    expect(await catalogChatStore(alice).messages(catalog.start(alice))).toEqual({ messages: [], last: 0 });
  });

  test("adds nothing when the chat holds more than the caller knew of, and says so as the catalog does", async () => {
    const id = shared();
    await catalogChatStore(alice).append(id, [turn[0]], 0);
    // Someone else wrote meanwhile.
    await catalogChatStore(bob).append(id, [{ ...turn[0], step: "s9", turn: "t9" }], 1);

    const late = catalogChatStore(alice).append(id, turn.slice(1), 1);

    await expect(late).rejects.toBeInstanceOf(ChatMovedOn);
    await expect(late).rejects.toMatchObject({
      status: 409,
      message: `Conversation ${id} has 2 messages, not 1: read the new ones first.`,
    });
    // None of the four was added, and what was added meanwhile is read from where the caller was.
    expect(catalog.conversations.get(id)!.messages).toHaveLength(2);
    const meanwhile = await catalogChatStore(alice).messages(id, 1);
    expect(meanwhile.messages.map(each => [each.sender?.name, each.step])).toEqual([["Bob", "s9"]]);
    expect(meanwhile.last).toBe(2);
  });

  test("refuses, in the catalog's words, someone who may only read, a chat that is not there, and a token that is none", async () => {
    const id = shared({ name: "Screening" });

    const reader = catalogChatStore(carol).append(id, [turn[0]], 0);
    await expect(reader).rejects.toBeInstanceOf(ChatStoreError);
    await expect(reader).rejects.toMatchObject({
      status: 403,
      message: "You need write access to the conversation Screening.",
    });
    await expect(catalogChatStore(stranger).append(id, [turn[0]], 0)).rejects.toMatchObject({ status: 404 });
    await expect(catalogChatStore(stranger).messages(id)).rejects.toMatchObject({ status: 404 });
    await expect(catalogChatStore(tokenOf(3, "Alice", -10)).load(id)).rejects.toMatchObject({ status: 401 });
    expect(catalog.conversations.get(id)!.messages).toEqual([]);
  });

  test("makes a workflow the one the chat builds, for whoever may write in the chat", async () => {
    catalog.workflows.set(7, "Screening");
    const id = shared();

    const kept = await catalogChatStore(bob).setWorkflow(id, 7);

    expect(kept).toMatchObject({ id, workflowId: 7, workflowName: "Screening", accessLevel: "WRITE" });
    expect((await catalogChatStore(alice).load(id))!.workflowId).toBe(7);
    await expect(catalogChatStore(carol).setWorkflow(id, 8)).rejects.toMatchObject({ status: 403 });
  });

  test("records what the chat read, once, and says when the catalog refuses to", async () => {
    const id = shared();

    await catalogChatStore(alice).recordRead(id, 5);
    await catalogChatStore(bob).recordRead(id, 5);
    await catalogChatStore(bob).recordRead(id, 26);

    expect(catalog.conversations.get(id)!.reads).toEqual([
      { rid: 5, by: 3 },
      { rid: 26, by: 4 },
    ]);
    // A resource the person may not read, and a chat they may only read.
    catalog.unreadable.add(77);
    await expect(catalogChatStore(alice).recordRead(id, 77)).rejects.toMatchObject({ status: 404 });
    await expect(catalogChatStore(carol).recordRead(id, 5)).rejects.toMatchObject({ status: 403 });
  });

  test("asks the Texera API under the gateway's /api/v1, with the token of whoever it is asked for", async () => {
    const id = shared();

    await catalogChatStore(alice).load(id);
    await catalogChatStore(bob).append(id, [turn[0]], 0);
    await catalogChatStore(carol).messages(id);
    await catalogChatStore(bob).setWorkflow(id, 7);
    await catalogChatStore(alice).recordRead(id, 5);

    expect(catalog.requests.map(({ method, path, by }) => [method, path, by])).toEqual([
      ["GET", `/conversations/${id}`, "Alice"],
      ["POST", `/conversations/${id}/messages`, "Bob"],
      ["GET", `/conversations/${id}/messages`, "Carol"],
      ["PATCH", `/conversations/${id}`, "Bob"],
      ["POST", `/conversations/${id}/reads`, "Alice"],
    ]);
    expect(catalog.requests[1].body).toEqual({ messages: [toCatalog(turn[0])], expectedLastSeq: 0 });
    // The token is the caller's own each time, and the sender is not said.
    expect(JSON.stringify(catalog.requests[1].body)).not.toContain("sender");
    expect(catalog.requests[3].body).toEqual({ workflow: 7 });
    expect(catalog.requests[4].body).toEqual({ rid: 5 });
  });

  test("says so when the catalog fails, and when it cannot be reached", async () => {
    const id = shared();
    catalog.failing = () => 503;

    await expect(catalogChatStore(alice).load(id)).rejects.toMatchObject({
      status: 503,
      message: "The catalog answered 503.",
    });
    await expect(catalogChatStore(alice).messages(id)).rejects.toMatchObject({ status: 503 });

    env.TEXERA_GATEWAY_ENDPOINT = "http://127.0.0.1:59998";
    try {
      const unreachable = catalogChatStore(alice).load(id);
      await expect(unreachable).rejects.toBeInstanceOf(ChatStoreError);
      await expect(unreachable).rejects.toMatchObject({ status: 502 });
      await expect(unreachable).rejects.toThrow("The catalog could not be reached to read the chat");
    } finally {
      env.TEXERA_GATEWAY_ENDPOINT = catalog.url;
    }
  });
});
