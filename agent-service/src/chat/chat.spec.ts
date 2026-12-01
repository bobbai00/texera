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

// The chats, over their routes and their socket, with the Dashboard service faked: it says who may open which
// workflow, and makes the workflows an agent starts. In the first part the agent's own work is stubbed, so that what
// is tested is the chat: who is let in, who is told what, and in whose name the agent is asked to answer. In the
// last part the agent answers for real, with a scripted model, so that what is tested is what the chat keeps: what
// the model reads, what the people in the chat are told, and how a chat goes on after the service restarts.

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { MockLanguageModelV4 } from "ai/test";
import { env } from "../config/env";
import { buildApp } from "../server";
import { AgentState, type ReActStep } from "../types/agent";
import type { ChatEvent, ChatInfo, ChatStep } from "../types/chat";
import type { TurnOptions } from "../agent/texera-agent";
import { _closeChatsForTests, _resetChatsForTests, _useChatModelForTests, chatOf } from "./chat";
import { chatStore, InMemoryChatStore, useChatStore, type ChatMessage } from "./chat-store";

const API = env.API_PREFIX;
const WORKFLOW = 7;

function tokenOf(uid: number, name: string, expiresInSeconds = 3600): string {
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const claims = { sub: name, userId: uid, email: `${name.toLowerCase()}@example.com`, role: "REGULAR" };
  return `${part({ alg: "HS256" })}.${part({ ...claims, exp: Math.floor(Date.now() / 1000) + expiresInSeconds })}.signature`;
}
const alice = tokenOf(3, "Alice");
const bob = tokenOf(4, "Bob");
const stranger = tokenOf(9, "Mallory");
/** Who the Dashboard service lets open the workflow. */
const onTheWorkflow = new Set([alice, bob]);

let app: ReturnType<typeof buildApp>;
let port: number;
let fetchSpy: ReturnType<typeof spyOn>;
const sockets: WebSocket[] = [];
/** The workflows the Dashboard service was asked to make, by name. */
let made: string[];

beforeAll(() => {
  app = buildApp().listen(0);
  port = app.server!.port!;
});
afterAll(() => {
  void app.stop();
});
beforeEach(() => {
  made = [];
  // The service's calls to the backend: opening the workflow as the user is how it checks them.
  fetchSpy = spyOn(globalThis, "fetch").mockImplementation((async (url: URL | string, init: RequestInit = {}) => {
    const { pathname } = new URL(String(url));
    const token = String((init.headers as Record<string, string> | undefined)?.Authorization ?? "").replace(
      "Bearer ",
      ""
    );
    if (pathname === `/api/workflow/${WORKFLOW}`) {
      return onTheWorkflow.has(token)
        ? new Response(JSON.stringify({ wid: WORKFLOW, name: "Screening", content: "{}" }))
        : new Response("Forbidden", { status: 403 });
    }
    if (pathname === "/api/resources/operator-metadata")
      return new Response(JSON.stringify({ operators: [], groups: [] }));
    // What the File Service lists of the person's datasets, for an agent that looks for their data.
    if (pathname === "/api/dataset/list") {
      const cohort = { did: 5, name: "Cohort", description: "New patients", repositoryName: "dataset-5" };
      return new Response(JSON.stringify([{ dataset: cohort, ownerEmail: "alice@example.com" }]));
    }
    if (pathname === "/api/dataset/5/version/list") return new Response("[]");
    // A workflow an agent starts is made as the workflow everyone on the team may open.
    if (pathname === "/api/workflow/create" && init.method === "POST") {
      const { name } = JSON.parse(String(init.body)) as { name: string };
      made.push(name);
      return new Response(JSON.stringify({ workflow: { wid: WORKFLOW, name, content: "{}" } }));
    }
    return new Response("no such route", { status: 404 });
  }) as any);
});
afterEach(() => {
  for (const socket of sockets.splice(0)) socket.close();
  _resetChatsForTests();
  fetchSpy.mockRestore();
});

function call(method: string, path: string, token?: string, body?: unknown): Promise<Response> {
  return app.handle(
    new Request(`http://localhost${API}/agents/chats${path}`, {
      method,
      headers: {
        ...(token && { Authorization: `Bearer ${token}` }),
        ...(body !== undefined && { "Content-Type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
  );
}

/** Starts a chat of the workflow. */
async function startChat(token = alice): Promise<ChatInfo> {
  return started(await call("POST", "", token, { modelType: "test-model", workflowId: WORKFLOW }));
}

/** Starts a chat of the person's own, with no workflow, as the start page does. */
async function startOwnChat(token = alice): Promise<ChatInfo> {
  return started(await call("POST", "", token, { modelType: "test-model" }));
}

async function started(response: Response): Promise<ChatInfo> {
  expect(response.status).toBe(200);
  return (await response.json()) as ChatInfo;
}

/** A socket on a chat, with what it was told so far, and a way to wait for something it is told. */
function open(chatId: string, token: string | undefined) {
  const query = token === undefined ? "" : `?access-token=${token}`;
  const socket = new WebSocket(`ws://localhost:${port}${API}/agents/chats/${chatId}/socket${query}`);
  sockets.push(socket);
  const told: ChatEvent[] = [];
  const waiting: { wanted: (event: ChatEvent) => boolean; found: (event: ChatEvent) => void }[] = [];
  socket.addEventListener("message", message => {
    const event = JSON.parse(String(message.data)) as ChatEvent;
    told.push(event);
    for (const each of waiting.splice(0)) (each.wanted(event) ? each.found : () => waiting.push(each))(event);
  });
  const closed = new Promise<number>(resolve => socket.addEventListener("close", event => resolve(event.code)));
  return {
    socket,
    told,
    closed,
    say: (command: unknown) => socket.send(JSON.stringify(command)),
    next<T extends ChatEvent["type"]>(type: T, also: (event: Extract<ChatEvent, { type: T }>) => boolean = () => true) {
      const wanted = (event: ChatEvent) => event.type === type && also(event as Extract<ChatEvent, { type: T }>);
      const already = told.find(wanted);
      if (already) return Promise.resolve(already as Extract<ChatEvent, { type: T }>);
      return new Promise<Extract<ChatEvent, { type: T }>>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`was never told a ${type}`)), 2000);
        waiting.push({
          wanted,
          found: event => {
            clearTimeout(timer);
            resolve(event as Extract<ChatEvent, { type: T }>);
          },
        });
      });
    },
  };
}

/**
 * Stands in for the agent's answer: it records in whose name it was asked, records the steps a real answer would,
 * each with the message it adds to the chat, and is over once `finish` is called.
 */
function scriptAnswer(chatId: string) {
  const agent = chatOf(chatId)!.agent;
  const asked: { content: string; turn?: TurnOptions }[] = [];
  let finish: () => void = () => {};
  let steps = 0;
  const step = (more: Partial<ReActStep>): ReActStep => ({
    id: `step-${++steps}`,
    messageId: `message-${asked.length}`,
    stepId: steps,
    timestamp: Date.now(),
    role: "agent",
    content: "",
    isBegin: false,
    isEnd: false,
    ...more,
  });
  (agent as any).sendMessage = async (content: string, _source: unknown, turn?: TurnOptions) => {
    asked.push({ content, turn });
    (agent as any).state = AgentState.GENERATING;
    (agent as any).currentMessageId = `message-${asked.length}`;
    await (agent as any).record(step({ role: "user", content, isEnd: true }), [
      {
        message: { role: "user", content: `${turn?.author.name}: ${content}` },
        ...(turn && { sender: { uid: turn.author.uid, name: turn.author.name } }),
        shown: { text: content, ...(turn?.references?.length && { references: turn.references }) },
      },
    ]);
    await new Promise<void>(resolve => (finish = resolve));
    const last = step({ content: `Answer to: ${content}` });
    await (agent as any).record(last, [{ message: { role: "assistant", content: last.content } }]);
    (agent as any).currentMessageId = undefined;
    (agent as any).state = AgentState.AVAILABLE;
    return { response: last.content, messages: [], usage: {}, stopped: false };
  };
  return { agent, asked, finish: () => finish() };
}

describe("a workflow's chats, over HTTP", () => {
  test("are listed and started only by someone the backend lets open the workflow", async () => {
    expect((await call("GET", `?workflowId=${WORKFLOW}`)).status).toBe(401);
    expect((await call("GET", `?workflowId=${WORKFLOW}`, tokenOf(3, "Alice", -10))).status).toBe(401);
    expect((await call("GET", `?workflowId=${WORKFLOW}`, stranger)).status).toBe(403);
    expect((await call("POST", "", stranger, { modelType: "m", workflowId: WORKFLOW })).status).toBe(403);
    expect((await call("POST", "", undefined, { modelType: "m", workflowId: WORKFLOW })).status).toBe(401);
    expect((await call("POST", "", alice, { workflowId: WORKFLOW })).status).toBe(400);

    const chat = await startChat();

    expect(chat).toMatchObject({
      workflowId: WORKFLOW,
      title: "New chat",
      modelType: "test-model",
      createdBy: { uid: 3, name: "Alice" },
      state: "AVAILABLE",
    });
    // Everyone on the workflow finds it, whoever started it.
    const listed = (await (await call("GET", `?workflowId=${WORKFLOW}`, bob)).json()) as { chats: ChatInfo[] };
    expect(listed.chats.map(each => each.id)).toEqual([chat.id]);
  });

  test("are ended only by whoever started them", async () => {
    const chat = await startChat();

    expect((await call("DELETE", `/${chat.id}`, bob)).status).toBe(403);
    expect((await call("DELETE", "/nope", alice)).status).toBe(404);
    expect((await call("DELETE", `/${chat.id}`, alice)).status).toBe(200);
    expect(chatOf(chat.id)).toBeUndefined();
  });

  test("give the agent the tools of a chat: finding data and models, asking, starting a workflow, and choosing where to execute", async () => {
    const chat = await startChat();

    const tools = chatOf(chat.id)!
      .agent.getSystemInfo()
      .tools.map(tool => tool.name);

    expect(tools).toEqual(
      expect.arrayContaining([
        "list_resources",
        "describe_resource",
        "read_file",
        "ask_user",
        "start_workflow",
        "list_computing_units",
        "load_skill",
      ])
    );
    // No list of allowed operator types stands between a chat's agent and the operators that bring a model into a
    // workflow: it finds every type, a file scan and a two-input Python UDF among them, with the operator tools.
    expect(tools).toEqual(expect.arrayContaining(["list_operator_types", "get_operator_schema"]));
  });
});

describe("a chat started on the start page, with no workflow", () => {
  test("is its creator's alone: no one else finds it, opens it, or ends it", async () => {
    const chat = await startOwnChat();

    expect(chat.workflowId).toBeUndefined();
    expect(chat.createdBy).toEqual({ uid: 3, name: "Alice" });
    const hers = (await (await call("GET", "", alice)).json()) as { chats: ChatInfo[] };
    expect(hers.chats.map(each => each.id)).toEqual([chat.id]);
    const his = (await (await call("GET", "", bob)).json()) as { chats: ChatInfo[] };
    expect(his.chats).toEqual([]);
    expect((await call("GET", "")).status).toBe(401);

    const refused = open(chat.id, bob);
    expect((await refused.next("error")).message).toBe("There is no such chat.");
    expect(await refused.closed).toBe(1008);
    expect((await call("DELETE", `/${chat.id}`, bob)).status).toBe(404);
    expect((await open(chat.id, alice).next("snapshot")).chat.id).toBe(chat.id);
  });

  test("becomes the workflow's once its agent starts one, and everyone who has it open is told", async () => {
    const chat = await startOwnChat();
    const { agent, finish } = scriptAnswer(chat.id);
    const hers = open(chat.id, alice);
    await hers.next("snapshot");

    hers.say({ type: "prompt", content: "Use this model on these patients" });
    await hers.next("chat", event => event.chat.state === "GENERATING");
    await agent.startWorkflow("High-risk new patients");
    finish();

    expect(made).toEqual(["High-risk new patients"]);
    const told = await hers.next("chat", event => event.chat.workflowId === WORKFLOW);
    expect(told.chat).toMatchObject({ id: chat.id, workflowId: WORKFLOW });
    expect(agent.getDelegateConfig()).toMatchObject({ workflowId: WORKFLOW, workflowName: "High-risk new patients" });
    // From now on it is the workflow's: its team finds it and opens it, and its creator still finds it as hers.
    const listed = (await (await call("GET", `?workflowId=${WORKFLOW}`, bob)).json()) as { chats: ChatInfo[] };
    expect(listed.chats.map(each => each.id)).toEqual([chat.id]);
    expect((await open(chat.id, bob).next("snapshot")).chat.workflowId).toBe(WORKFLOW);
    const hersStill = (await (await call("GET", "", alice)).json()) as { chats: ChatInfo[] };
    expect(hersStill.chats.map(each => each.workflowId)).toEqual([WORKFLOW]);
  });

  test("has an agent that starts one workflow at most, and changes nothing before it has one", async () => {
    const chat = await startOwnChat();
    const agent = chatOf(chat.id)!.agent;
    const tools = (agent as any).getEnabledTools() as Record<
      string,
      { execute: (input: unknown, options: unknown) => unknown }
    >;

    expect(await tools.add_operator.execute({ operatorType: "CSVFileScan" }, {})).toBe(
      "[ERROR] This chat has no workflow yet. Call start_workflow with a short name for it first, then add its operators."
    );
    expect(String(await tools.execute_operator.execute({ operatorId: "x" }, {}))).toContain("no workflow yet");

    await agent.startWorkflow("Mine");

    expect(String(await tools.start_workflow.execute({ name: "Another" }, {}))).toContain(
      `This chat builds the workflow Mine (id ${WORKFLOW}) already`
    );
    expect(made).toEqual(["Mine"]);
  });
});

describe("a chat's socket", () => {
  test("tells whoever opens it the chat as it is, and lets in no one the backend would not", async () => {
    const chat = await startChat();

    const hers = open(chat.id, alice);
    expect(await hers.next("snapshot")).toMatchObject({ chat: { id: chat.id, state: "AVAILABLE" }, steps: [] });

    for (const refused of [open(chat.id, undefined), open(chat.id, stranger), open("nope", alice)]) {
      expect((await refused.next("error")).message).toBeTruthy();
      expect(await refused.closed).toBe(1008);
    }
  });

  test("has the agent answer in the name of whoever wrote the message, and tells everyone the answer as it comes", async () => {
    const chat = await startChat();
    const { asked, finish } = scriptAnswer(chat.id);
    const hers = open(chat.id, alice);
    const his = open(chat.id, bob);
    await Promise.all([hers.next("snapshot"), his.next("snapshot")]);
    const model = {
      kind: "model",
      id: 26,
      name: "Onset-risk",
      ownerEmail: "alice@example.com",
      path: "/model/a/Onset-risk/v1",
    };

    his.say({
      type: "prompt",
      content: "  Apply this model\nplease  ",
      references: [model, { kind: "virus" }],
      warehouseId: 5,
    });

    // Both are told whose message the agent is answering, and the message itself, as his.
    for (const each of [hers, his]) {
      expect((await each.next("chat", event => event.chat.state === "GENERATING")).chat).toMatchObject({
        turnOf: { uid: 4, name: "Bob" },
        title: "Apply this model",
      });
      expect((await each.next("step", event => event.step.role === "user")).step).toMatchObject({
        content: "Apply this model\nplease",
        author: { uid: 4, name: "Bob" },
        references: [model],
      });
    }
    // The agent was asked with his token, so that what it does, it does as him.
    expect(asked).toHaveLength(1);
    expect(asked[0].turn).toMatchObject({ token: bob, author: { uid: 4, name: "Bob" }, references: [model] });

    finish();

    for (const each of [hers, his]) {
      expect((await each.next("step", event => event.step.role === "agent" && event.step.isEnd)).step.content).toBe(
        "Answer to: Apply this model\nplease"
      );
      const done = await each.next("chat", event => event.chat.state === "AVAILABLE");
      expect(done.chat.turnOf).toBeUndefined();
    }
    // Someone who opens the chat later is told all of it.
    const later = open(chat.id, alice);
    expect((await later.next("snapshot")).steps.map(step => step.role)).toEqual(["user", "agent"]);
  });

  test("answers one message at a time: a second person waits, or stops the answer", async () => {
    const chat = await startChat();
    const { agent, asked, finish } = scriptAnswer(chat.id);
    const stop = spyOn(agent, "stop");
    const hers = open(chat.id, alice);
    const his = open(chat.id, bob);
    await Promise.all([hers.next("snapshot"), his.next("snapshot")]);

    hers.say({ type: "prompt", content: "First" });
    await his.next("chat", event => event.chat.state === "GENERATING");
    his.say({ type: "prompt", content: "Second" });

    expect((await his.next("error")).message).toBe("The agent is answering Alice. Wait until it is done, or stop it.");
    expect(asked.map(each => each.content)).toEqual(["First"]);
    // The refusal is told to him alone.
    expect(hers.told.some(event => event.type === "error")).toBe(false);

    his.say({ type: "stop" });
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(stop).toHaveBeenCalledTimes(1);

    finish();
    await his.next("chat", event => event.chat.state === "AVAILABLE");
    his.say({ type: "prompt", content: "Second" });
    await hers.next("step", event => event.step.content === "Second");
    finish();
  });

  test("tells everyone the computing unit the agent chose, for their pages to follow", async () => {
    const chat = await startChat();
    const { agent, finish } = scriptAnswer(chat.id);
    const hers = open(chat.id, alice);
    await hers.next("snapshot");

    hers.say({ type: "prompt", content: "Run it" });
    await hers.next("chat", event => event.chat.state === "GENERATING");
    agent.setDelegateComputingUnit(4);
    finish();

    expect((await hers.next("chat", event => event.chat.computingUnitId === 4)).chat.computingUnitId).toBe(4);
  });

  test("turns away what is not a message, and words that are none", async () => {
    const chat = await startChat();
    const { asked } = scriptAnswer(chat.id);
    const hers = open(chat.id, alice);
    await hers.next("snapshot");

    hers.say({ type: "prompt", content: "   " });
    expect((await hers.next("error")).message).toBe("A message needs words.");
    hers.say({ type: "dance" });
    expect((await hers.next("error", event => event.message.includes("dance"))).message).toBe(
      '"dance" is not asked here.'
    );
    hers.socket.send("not json");
    expect((await hers.next("error", event => event.message.includes("JSON"))).message).toBe(
      "The message is not JSON."
    );
    expect(asked).toEqual([]);
  });
});

/** A model that answers each request in turn from the given list: a call to a tool, or words that end the answer. */
function scriptedModel(...replies: ({ tool: string; input: unknown } | string)[]) {
  let at = 0;
  const usage = {
    inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
    outputTokens: { total: 1, text: 1, reasoning: 0 },
  };
  return new MockLanguageModelV4({
    doGenerate: async () => {
      const reply = replies[Math.min(at++, replies.length - 1)];
      return typeof reply === "string"
        ? ({
            content: [{ type: "text", text: reply }],
            finishReason: { unified: "stop", raw: undefined },
            usage,
            warnings: [],
          } as any)
        : ({
            content: [
              { type: "tool-call", toolCallId: `call-${at}`, toolName: reply.tool, input: JSON.stringify(reply.input) },
            ],
            finishReason: { unified: "tool-calls", raw: undefined },
            usage,
            warnings: [],
          } as any);
    },
  });
}

/**
 * What the model was asked with, in each of its requests, without the system prompt: each person's message, what the
 * agent said and called, and each tool's result as the model reads it.
 */
function requestsTo(model: MockLanguageModelV4): any[][] {
  return (model as any).doGenerateCalls.map((request: any) =>
    request.prompt
      .filter((message: any) => message.role !== "system")
      .map((message: any) => {
        if (message.role === "user") return { user: message.content.map((part: any) => part.text).join("") };
        if (message.role === "assistant") {
          return {
            assistant: message.content.map((part: any) =>
              part.type === "text" ? part.text : { call: part.toolName, input: part.input }
            ),
          };
        }
        return { tool: message.content.map((part: any) => ({ result: part.toolName, output: part.output })) };
      })
  );
}

/** The messages a store keeps, as the model reads them: in the shape `requestsTo` gives a request. */
function asRead(messages: ChatMessage[]): any[] {
  return messages.map(({ message }) => {
    if (message.role === "user") return { user: message.content };
    if (message.role === "assistant") {
      return {
        assistant:
          typeof message.content === "string"
            ? [message.content]
            : message.content.map((part: any) =>
                part.type === "text" ? part.text : { call: part.toolName, input: part.input }
              ),
      };
    }
    return { tool: (message.content as any[]).map(part => ({ result: part.toolName, output: part.output })) };
  });
}

/** The steps a socket was told, each as it was told last. */
function stepsTold(told: ChatEvent[]): ChatStep[] {
  const steps: ChatStep[] = [];
  for (const event of told) {
    if (event.type !== "step") continue;
    const at = steps.findIndex(step => step.id === event.step.id);
    if (at < 0) steps.push(event.step);
    else steps[at] = event.step;
  }
  return steps;
}

describe("a chat that several people write in, with the agent answering", () => {
  test("shows each message under its sender's name, and has the model read who wrote it", async () => {
    const model = scriptedModel("Hello, Alice.", "Hello, Bob.");
    const keys: string[] = [];
    _useChatModelForTests((_modelType, token) => {
      keys.push(token);
      return model;
    });
    const chat = await startChat();
    const hers = open(chat.id, alice);
    const his = open(chat.id, bob);
    await Promise.all([hers.next("snapshot"), his.next("snapshot")]);

    hers.say({ type: "prompt", content: "Hello" });
    await his.next("step", event => event.step.content === "Hello, Alice." && event.step.isEnd);
    await his.next("chat", event => event.chat.state === "AVAILABLE");
    his.say({ type: "prompt", content: "And me?" });
    for (const each of [hers, his]) {
      await each.next("step", event => event.step.content === "Hello, Bob." && event.step.isEnd);
    }

    // Everyone is told each message as its sender wrote it, under the sender's name.
    for (const each of [hers, his]) {
      expect(stepsTold(each.told).map(step => [step.role, step.author?.name, step.content])).toEqual([
        ["user", "Alice", "Hello"],
        ["agent", undefined, "Hello, Alice."],
        ["user", "Bob", "And me?"],
        ["agent", undefined, "Hello, Bob."],
      ]);
    }
    // The model reads each message under its writer's name, and each turn is made with its writer's token.
    expect(requestsTo(model)[1]).toEqual([
      { user: "Alice: Hello" },
      { assistant: ["Hello, Alice."] },
      { user: "Bob: And me?" },
    ]);
    expect(keys.slice(-2)).toEqual([alice, bob]);
    // Who sent each message, and when, is kept with it in the store.
    const kept = (await chatStore(alice).load(chat.id))!.messages;
    expect(kept.map(each => [each.message.role, each.sender])).toEqual([
      ["user", { uid: 3, name: "Alice" }],
      ["assistant", undefined],
      ["user", { uid: 4, name: "Bob" }],
      ["assistant", undefined],
    ]);
    expect(kept.every(each => Math.abs(each.sentAt - Date.now()) < 60_000)).toBe(true);
    // Someone who opens the chat later is told what those who had it open were told.
    const later = open(chat.id, bob);
    expect((await later.next("snapshot")).steps).toEqual(stepsTold(hers.told));
  });
});

describe("the store, as the chats ask it", () => {
  test("is asked in the name of whoever starts the chat, opens it, or sends the message that is answered", async () => {
    const memory = new InMemoryChatStore();
    const asked: [who: string, what: string][] = [];
    const nameOf = (token: string) => (token === alice ? "Alice" : token === bob ? "Bob" : "someone else");
    useChatStore(token => {
      const as = (what: string) => asked.push([nameOf(token), what]);
      return {
        create: chat => (as("create"), memory.create(chat)),
        listByUser: uid => (as("listByUser"), memory.listByUser(uid)),
        listByWorkflow: workflowId => (as("listByWorkflow"), memory.listByWorkflow(workflowId)),
        load: id => (as("load"), memory.load(id)),
        append: (id, message) => (as("append"), memory.append(id, message)),
        setWorkflow: (id, workflowId) => (as("setWorkflow"), memory.setWorkflow(id, workflowId)),
        rename: (id, title) => (as("rename"), memory.rename(id, title)),
        delete: id => (as("delete"), memory.delete(id)),
      };
    });
    const model = scriptedModel("Hello, Alice.", "Hello, Bob.");
    _useChatModelForTests(() => model);
    const chat = await startChat(alice);
    const hers = open(chat.id, alice);
    const his = open(chat.id, bob);
    await Promise.all([hers.next("snapshot"), his.next("snapshot")]);

    hers.say({ type: "prompt", content: "Hello" });
    await his.next("step", event => event.step.content === "Hello, Alice." && event.step.isEnd);
    await his.next("chat", event => event.chat.state === "AVAILABLE");
    his.say({ type: "prompt", content: "And me?" });
    await hers.next("step", event => event.step.content === "Hello, Bob." && event.step.isEnd);
    await call("GET", `?workflowId=${WORKFLOW}`, bob);
    expect((await call("DELETE", `/${chat.id}`, alice)).status).toBe(200);

    const by = (what: string) => asked.filter(each => each[1] === what).map(each => each[0]);
    expect(by("create")).toEqual(["Alice"]);
    // The chat is named after its first message, by whoever sent that.
    expect(by("rename")).toEqual(["Alice"]);
    // Each message, and each step of the answer to it, is kept in the name of whoever sent the message.
    expect(by("append")).toEqual(["Alice", "Alice", "Bob", "Bob"]);
    expect(by("listByWorkflow")).toEqual(["Bob"]);
    expect(by("delete")).toEqual(["Alice"]);
    // Each reads the chat in their own name, and no one's name is missing from a request.
    expect(new Set(by("load"))).toEqual(new Set(["Alice", "Bob"]));
    expect(asked.some(each => each[0] === "someone else")).toBe(false);
  });
});

describe("a chat, after the service restarts", () => {
  test("goes on from what the store holds: the model reads the earlier turns again, and the chat shows them", async () => {
    const model = scriptedModel(
      { tool: "list_resources", input: { kind: "dataset" } },
      "You have one dataset.",
      { tool: "start_workflow", input: { name: "Screening" } },
      "I started the workflow."
    );
    _useChatModelForTests(() => model);
    const chat = await startOwnChat();
    const hers = open(chat.id, alice);
    await hers.next("snapshot");
    hers.say({ type: "prompt", content: "What data do I have?" });
    await hers.next("step", event => event.step.role === "agent" && event.step.isEnd);
    await hers.next("chat", event => event.chat.state === "AVAILABLE");
    const toldBefore = stepsTold(hers.told);
    expect(toldBefore.map(step => step.role)).toEqual(["user", "agent", "agent"]);

    // The service restarts: every object it had of the chat is gone, and the store is as it was.
    const agentBefore = chatOf(chat.id)!.agent;
    _closeChatsForTests();
    expect(chatOf(chat.id)).toBeUndefined();

    // The chat is still listed, by what the store holds of it, and whoever opens it is told all of it again.
    const listed = (await (await call("GET", "", alice)).json()) as { chats: ChatInfo[] };
    expect(listed.chats).toMatchObject([{ id: chat.id, title: "What data do I have?", state: "AVAILABLE" }]);
    const again = open(chat.id, alice);
    const snapshot = await again.next("snapshot");
    expect(snapshot.chat).toMatchObject({ id: chat.id, title: "What data do I have?", createdBy: chat.createdBy });
    expect(snapshot.steps).toEqual(toldBefore);
    // The cards the chat drew come back with it: what the search found, and not only the words the model read.
    expect(snapshot.steps[1].toolResults?.[0].output).toMatchObject({
      resources: [{ kind: "dataset", id: 5, name: "Cohort" }],
    });
    expect(chatOf(chat.id)!.agent).not.toBe(agentBefore);

    again.say({ type: "prompt", content: "Build a workflow on it" });
    await again.next("step", event => event.step.content === "I started the workflow." && event.step.isEnd);
    await again.next("chat", event => event.chat.state === "AVAILABLE" && event.chat.workflowId === WORKFLOW);

    // The second turn's first request begins with everything the first turn's last request held, then the answer
    // to that and the new message: the list the model reads is the list the store kept.
    const requests = requestsTo(model);
    expect(requests).toHaveLength(4);
    for (let at = 1; at < requests.length; at++) {
      expect(requests[at].slice(0, requests[at - 1].length)).toEqual(requests[at - 1]);
    }
    // The same holds of the requests as the provider is given them, system prompt and all: what the restart made
    // anew, the agent, its prompt and its tools, is what it was.
    const sent = (model as any).doGenerateCalls.map((request: any) => request.prompt);
    for (let at = 1; at < sent.length; at++) expect(sent[at].slice(0, sent[at - 1].length)).toEqual(sent[at - 1]);
    const tools = (model as any).doGenerateCalls.map((request: any) => request.tools.map((tool: any) => tool.name));
    expect(tools[2]).toEqual(tools[1]);
    expect(requests[1]).toEqual([
      { user: "Alice: What data do I have?" },
      { assistant: [{ call: "list_resources", input: { kind: "dataset" } }] },
      {
        tool: [
          {
            result: "list_resources",
            output: {
              type: "text",
              value: "1 dataset:\n- Cohort (owner: alice@example.com)\n  New patients\n  no version yet",
            },
          },
        ],
      },
    ]);
    expect(requests[2].slice(requests[1].length)).toEqual([
      { assistant: ["You have one dataset."] },
      { user: "Alice: Build a workflow on it" },
    ]);
    // What the model read last is, message for message, what the store holds, up to the answer it then gave.
    const kept = (await chatStore(alice).load(chat.id))!;
    expect(asRead(kept.messages.slice(0, -1))).toEqual(requests[3]);
    expect(asRead(kept.messages.slice(-1))).toEqual([{ assistant: ["I started the workflow."] }]);

    // The workflow the agent started is the chat's in the store, so the chat is the workflow's after another restart
    // too: its team finds it and reads all of it, each message under the name of whoever sent it.
    expect(made).toEqual(["Screening"]);
    expect(kept.chat.workflowId).toBe(WORKFLOW);
    _closeChatsForTests();
    const ofTheWorkflow = (await (await call("GET", `?workflowId=${WORKFLOW}`, bob)).json()) as { chats: ChatInfo[] };
    expect(ofTheWorkflow.chats).toMatchObject([{ id: chat.id, workflowId: WORKFLOW, title: "What data do I have?" }]);
    const his = open(chat.id, bob);
    const all = (await his.next("snapshot")).steps;
    expect(all.filter(step => step.role === "user").map(step => [step.author?.name, step.content])).toEqual([
      ["Alice", "What data do I have?"],
      ["Alice", "Build a workflow on it"],
    ]);
    expect(all.at(-1)).toMatchObject({ role: "agent", content: "I started the workflow.", isEnd: true });
    expect(all.filter(step => step.role === "agent" && step.isEnd)).toHaveLength(2);
  });

  test("still ends on the question the agent asked, and takes the person's choice as their next message", async () => {
    const question = {
      question: "Where should this be executed?",
      options: [{ label: "Unit 4" }, { label: "A new unit" }],
    };
    const model = scriptedModel({ tool: "ask_user", input: question }, "On unit 4, then.");
    _useChatModelForTests(() => model);
    const chat = await startChat();
    const hers = open(chat.id, alice);
    await hers.next("snapshot");
    hers.say({ type: "prompt", content: "Execute it" });
    await hers.next("chat", event => event.chat.state === "AVAILABLE");
    const toldBefore = stepsTold(hers.told);
    // The chat is told the question as the answer's last step: a call that nothing answered, and no failure.
    expect(toldBefore.at(-1)).toMatchObject({
      role: "agent",
      isEnd: true,
      toolCalls: [{ toolName: "ask_user", input: question }],
      toolResults: [],
    });

    _closeChatsForTests();
    const his = open(chat.id, bob);
    expect((await his.next("snapshot")).steps).toEqual(toldBefore);

    // Whoever answers it, the model reads its question as asked, and then the choice under the chooser's name.
    his.say({ type: "prompt", content: "Unit 4" });
    await his.next("step", event => event.step.content === "On unit 4, then." && event.step.isEnd);
    expect(requestsTo(model)[1]).toEqual([
      { user: "Alice: Execute it" },
      { assistant: [{ call: "ask_user", input: question }] },
      {
        tool: [
          {
            result: "ask_user",
            output: { type: "text", value: "The person was asked. Their answer is their next message." },
          },
        ],
      },
      { user: "Bob: Unit 4" },
    ]);
  });

  test("is gone for everyone once its creator ends it, whether or not it is open here", async () => {
    const chat = await startChat();
    _closeChatsForTests();

    expect((await call("DELETE", `/${chat.id}`, bob)).status).toBe(403);
    expect((await call("DELETE", `/${chat.id}`, alice)).status).toBe(200);

    expect(await chatStore(alice).load(chat.id)).toBeUndefined();
    const refused = open(chat.id, alice);
    expect((await refused.next("error")).message).toBe("There is no such chat.");
    expect(await refused.closed).toBe(1008);
  });
});
