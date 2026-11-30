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
// workflow, and makes the workflows an agent starts. The agent's own work is stubbed, so that what is tested is the
// chat: who is let in, who is told what, and in whose name the agent is asked to answer.

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { env } from "../config/env";
import { buildApp } from "../server";
import { AgentState, type ReActStep } from "../types/agent";
import type { ChatEvent, ChatInfo } from "../types/chat";
import type { TurnOptions } from "../agent/texera-agent";
import { _resetChatsForTests, chatOf } from "./chat";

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
 * Stands in for the agent's answer: it records in whose name it was asked, tells the steps a real answer would, and
 * is over once `finish` is called.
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
    (agent as any).addStep(
      step({ role: "user", content, isEnd: true, author: turn?.author, references: turn?.references })
    );
    await new Promise<void>(resolve => (finish = resolve));
    const last = step({ content: `Answer to: ${content}` });
    (agent as any).addStep(last);
    last.isEnd = true;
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
        "listResources",
        "describeResource",
        "readFile",
        "askUser",
        "start_workflow",
        "listComputingUnits",
      ])
    );
    expect(chatOf(chat.id)!.agent.getSettings().allowedOperatorTypes).toEqual(
      expect.arrayContaining(["FileScan", "DualInputPortsPythonUDFV2", "CSVFileScan"])
    );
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

    expect(await tools.addOperator.execute({ operatorType: "CSVFileScan" }, {})).toBe(
      "[ERROR] This chat has no workflow yet. Call start_workflow with a short name for it first, then add its operators."
    );
    expect(String(await tools.executeOperator.execute({ operatorId: "x" }, {}))).toContain("no workflow yet");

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
