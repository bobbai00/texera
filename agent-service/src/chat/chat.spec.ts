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

// The chats, over their socket. A chat is a conversation of the Resource Catalog Service, which a stand-in serves
// here over HTTP with the catalog's own rules (testing/stub-catalog.ts): the chats are started and shared there, as
// the app does, and the service under test asks it through the real chat store. The Dashboard Service and the File
// Service are faked, and so is the Texera MCP Server where a test has one (testing/stub-mcp-server.ts).
//
// In the first parts the agent's own work is stubbed, so that what is tested is the chat: who is let in, who may do
// what, who is told what, and in whose name the agent is asked to answer. In the later parts the agent answers for
// real, with a scripted model, so that what is tested is what the chat keeps at the catalog: what the model reads,
// what the people in the chat are told, and how a chat goes on after the service restarts.

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { MockLanguageModelV4 } from "ai/test";
import { CUT_OFF, cutOffStep } from "../agent/conversation";
import type { TurnOptions } from "../agent/texera-agent";
import { env } from "../config/env";
import { buildApp } from "../server";
import { StubCatalog, tokenOf } from "../testing/stub-catalog";
import { StubMcpServer, stubTool } from "../testing/stub-mcp-server";
import { AgentState, type ReActStep } from "../types/agent";
import type { ChatEvent, ChatStep } from "../types/chat";
import { _closeChatsForTests, _useChatModelForTests, chatOf } from "./chat";
import { chatSocket } from "./chat-routes";

const API = env.API_PREFIX;
const WORKFLOW = 7;

const alice = tokenOf(3, "Alice");
const bob = tokenOf(4, "Bob");
const carol = tokenOf(5, "Carol");
const stranger = tokenOf(9, "Mallory");

/** The fetch that reaches the network, kept from before any test stands in for it. */
const reach = globalThis.fetch;

let app: ReturnType<typeof buildApp>;
let port: number;
let catalog: StubCatalog;
let fetchSpy: ReturnType<typeof spyOn>;
const sockets: WebSocket[] = [];
/** The workflows the Dashboard Service was asked to make: each by name, with the conversation the request named. */
let made: { name: string; token: string; conversation: string | null }[];
/** The origins a test's own servers are at: what is asked of them is asked for real. */
const real = new Set<string>();
const settings = env as {
  TEXERA_GATEWAY_ENDPOINT: string;
  TEXERA_MCP_ENDPOINT?: string;
  AGENT_EXTERNAL_RESOURCES: boolean;
};
const gateway = settings.TEXERA_GATEWAY_ENDPOINT;

beforeAll(() => {
  app = buildApp().listen(0);
  port = app.server!.port!;
});
afterAll(() => {
  void app.stop();
});
beforeEach(() => {
  made = [];
  catalog = new StubCatalog();
  settings.TEXERA_GATEWAY_ENDPOINT = catalog.url;
  // The service's calls to the other services. Those to the Texera API under the gateway, where the catalog is, and
  // those to a test's MCP server go to the servers that stand in for them. The rest are answered here.
  fetchSpy = spyOn(globalThis, "fetch").mockImplementation((async (
    input: Request | URL | string,
    init?: RequestInit
  ) => {
    const asked = input instanceof Request ? input : new Request(String(input), init);
    const { origin, pathname } = new URL(asked.url);
    if (real.has(origin) || (origin === catalog.url && pathname.startsWith("/api/v1/"))) {
      return reach(input as Request, init);
    }
    const token = (asked.headers.get("authorization") ?? "").replace("Bearer ", "");
    if (pathname === `/api/workflow/${WORKFLOW}`) {
      return new Response(JSON.stringify({ wid: WORKFLOW, name: "Screening", content: "{}" }));
    }
    if (pathname === "/api/resources/operator-metadata")
      return new Response(JSON.stringify({ operators: [], groups: [] }));
    // What the File Service lists of the person's datasets, for an agent that looks for their data.
    if (pathname === "/api/dataset/list") {
      const cohort = { did: 5, name: "Cohort", description: "New patients", repositoryName: "dataset-5" };
      return new Response(JSON.stringify([{ dataset: cohort, ownerEmail: "alice@example.com" }]));
    }
    if (pathname === "/api/dataset/5/version/list") return new Response("[]");
    // A workflow an agent starts.
    if (pathname === "/api/workflow/create" && asked.method === "POST") {
      const { name } = (await asked.json()) as { name: string };
      made.push({ name, token, conversation: asked.headers.get("texera-conversation") });
      catalog.workflows.set(WORKFLOW, name);
      return new Response(JSON.stringify({ workflow: { wid: WORKFLOW, name, content: "{}" } }));
    }
    return new Response("no such route", { status: 404 });
  }) as any);
});
afterEach(async () => {
  for (const socket of sockets.splice(0)) socket.close();
  _closeChatsForTests();
  _useChatModelForTests();
  // What the service still does for a socket that just closed is done before the servers it asks are gone.
  await new Promise(resolve => setTimeout(resolve, 20));
  settings.TEXERA_GATEWAY_ENDPOINT = gateway;
  settings.TEXERA_MCP_ENDPOINT = undefined;
  settings.AGENT_EXTERNAL_RESOURCES = false;
  real.clear();
  catalog.stop();
  fetchSpy.mockRestore();
});

/**
 * A chat of Alice's, as the app starts one at the catalog, shared as said: by default Bob may write in it and Carol
 * may read it.
 */
function startChat(
  shares: [token: string, privilege: "READ" | "WRITE"][] = [
    [bob, "WRITE"],
    [carol, "READ"],
  ],
  more: Parameters<StubCatalog["start"]>[1] = {}
): number {
  const id = catalog.start(alice, more);
  for (const [token, privilege] of shares) catalog.share(id, token, privilege);
  return id;
}

/** A socket on a chat, with what it was told so far, and a way to wait for something it is told. */
function open(chatId: number | string, token: string | undefined) {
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
    /** What it is told next of a kind, from a place in what it was told on: from the start, unless said. */
    next<T extends ChatEvent["type"]>(
      type: T,
      also: (event: Extract<ChatEvent, { type: T }>) => boolean = () => true,
      from = 0
    ) {
      const wanted = (event: ChatEvent) => event.type === type && also(event as Extract<ChatEvent, { type: T }>);
      const already = told.slice(from).find(wanted);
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

/** Lets what the service does for what a socket just sent be done, where nothing it is told says so. */
const settled = (ms = 50) => new Promise(resolve => setTimeout(resolve, ms));

/**
 * Stands in for the agent's answer, in a chat that is open: it records in whose name it was asked, records the steps
 * a real answer would, each with the message it adds to the chat, and is over once `finish` is called, whether that
 * is before the answer has come that far or after.
 */
function scriptAnswer(chatId: number) {
  const agent = chatOf(chatId)!.agent;
  const asked: { content: string; turn?: TurnOptions }[] = [];
  let finished = false;
  let waiting: (() => void) | undefined;
  const finish = () => {
    if (waiting) waiting();
    else finished = true;
  };
  const untilFinished = () =>
    new Promise<void>(resolve => {
      const go = () => {
        finished = false;
        waiting = undefined;
        resolve();
      };
      if (finished) go();
      else waiting = go;
    });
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
    // As the agent itself does: everything a turn does, it does in the name of whoever it is for.
    agent.setDelegateConfig({ ...agent.getDelegateConfig()!, userToken: turn!.token, userInfo: turn!.author });
    (agent as any).state = AgentState.GENERATING;
    (agent as any).currentMessageId = `message-${asked.length}`;
    try {
      await (agent as any).record(step({ role: "user", content, isEnd: true }), [
        {
          message: { role: "user", content },
          ...(turn?.references?.length && { shown: { references: turn.references } }),
        },
      ]);
      await untilFinished();
      const last = step({ content: `Answer to: ${content}` });
      await (agent as any).record(last, [{ message: { role: "assistant", content: last.content } }]);
      return { response: last.content, messages: [], usage: {}, stopped: false };
    } finally {
      (agent as any).currentMessageId = undefined;
      (agent as any).state = AgentState.AVAILABLE;
    }
  };
  return { agent, asked, finish };
}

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

/**
 * Each request to the model as a provider is given it, system prompt and all, as text: what a provider's cache of one
 * request must match to the letter to serve the next.
 */
const sentTo = (model: MockLanguageModelV4): string[] =>
  (model as any).doGenerateCalls.map((request: any) => JSON.stringify(request.prompt));

/** What a later request begins with when it begins with this one: its text, without the bracket that ends its list. */
const beginningOf = (sent: string): string => sent.slice(0, -1);

/** The system prompt the model was given, in each of its requests. */
const promptsTo = (model: MockLanguageModelV4): string[] =>
  (model as any).doGenerateCalls.map(
    (request: any) => request.prompt.find((message: any) => message.role === "system").content
  );

/** The tools the model was given, by name, in each of its requests. */
const toolsTo = (model: MockLanguageModelV4): string[][] =>
  (model as any).doGenerateCalls.map((request: any) => request.tools.map((tool: any) => tool.name));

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

/** The words of a message's content as the catalog holds it: the text, or the text of its parts. */
const wordsOf = (content: unknown): unknown =>
  Array.isArray(content) && content.every(part => part?.type === "text")
    ? content.map(part => part.text).join("")
    : content;

/** The messages the catalog holds of a chat, each by its role, who the catalog says sent it, and its words. */
const keptAt = (chatId: number) =>
  catalog.conversations.get(chatId)!.messages.map(each => [each.role, each.sender?.name, wordsOf(each.content)]);

describe("a chat's socket", () => {
  test("tells whoever opens it the chat as the catalog has it, with what they may do with it", async () => {
    const id = startChat(undefined, { name: "Screening new patients", modelType: "claude-haiku" });

    const [hers, his, theirs] = await Promise.all([alice, bob, carol].map(token => open(id, token).next("snapshot")));

    expect(hers).toEqual({
      type: "snapshot",
      chat: {
        // The chat's id is the rid of its conversation, a number.
        id,
        title: "Screening new patients",
        modelType: "claude-haiku",
        // Whoever opens it, the chat is by its owner.
        createdBy: { uid: 3, name: "Alice" },
        createdAt: expect.any(Number),
        state: AgentState.AVAILABLE,
        accessLevel: "OWN",
      },
      steps: [],
    });
    expect(Math.abs(hers.chat.createdAt - Date.now())).toBeLessThan(5_000);
    expect(his.chat).toEqual({ ...hers.chat, accessLevel: "WRITE" });
    expect(theirs.chat).toEqual({ ...hers.chat, accessLevel: "READ" });
  });

  test("tells a chat that was started with a workflow as that workflow's", async () => {
    const id = startChat(undefined, { workflow: WORKFLOW });

    const snapshot = await open(id, alice).next("snapshot");

    expect(snapshot.chat.workflowId).toBe(WORKFLOW);
    expect(chatOf(id)!.agent.getDelegateConfig()).toMatchObject({ workflowId: WORKFLOW });
  });

  test("is refused to whoever the catalog has no such chat for, and to whoever comes without a token", async () => {
    const id = startChat();

    // Not shared with them, no chat of that id, and an id that is no number: there is no such chat for them.
    for (const refused of [open(id, stranger), open(999, alice), open("nope", alice), open(`${id}x`, alice)]) {
      expect((await refused.next("error")).message).toBe("There is no such chat.");
      expect(await refused.closed).toBe(1008);
    }
    // No token, and one that is over.
    for (const refused of [open(id, undefined), open(id, tokenOf(3, "Alice", -10))]) {
      expect((await refused.next("error")).message).toBe("A valid token is needed.");
      expect(await refused.closed).toBe(1008);
    }
    // Being refused opens nothing here.
    expect(chatOf(id)).toBeUndefined();
    // The old rule is gone: whether someone may open the workflow a chat builds is not asked.
    expect(fetchSpy.mock.calls.some(([input]: [unknown]) => String(input).includes("/api/workflow/"))).toBe(false);
  });

  test("is closed as failed, not as refused, while the catalog cannot be asked", async () => {
    const id = startChat();
    catalog.failing = () => 503;

    const failed = open(id, alice);

    expect((await failed.next("error")).message).toBe("The catalog answered 503.");
    expect(await failed.closed).toBe(1011);
    // It can be opened once the catalog answers again.
    catalog.failing = () => undefined;
    expect((await open(id, alice).next("snapshot")).chat.id).toBe(id);
  });

  test("takes what is sent while the chat is still being opened, once it is open", async () => {
    const id = startChat();
    // The catalog takes a moment to answer, as it does over a network: the socket is open before the chat is.
    const reached = globalThis.fetch;
    fetchSpy.mockImplementation((async (input: Request | URL | string, init?: RequestInit) => {
      await settled(100);
      return reach(input as Request, init);
    }) as any);

    const hers = open(id, alice);
    await new Promise(resolve => hers.socket.addEventListener("open", resolve));
    // Words that are none are turned away by the chat itself: an answer that only a chat that is open gives.
    hers.say({ type: "prompt", content: " " });

    expect((await hers.next("error")).message).toBe("A message needs words.");
    expect(hers.told.map(event => event.type)).toEqual(["snapshot", "error"]);
    fetchSpy.mockImplementation(reached as any);
  });

  test("is the service's one route for chats: they are started, listed and ended at the catalog", async () => {
    const routes = app.routes.map(route => `${route.method} ${route.path}`).filter(route => route.includes("chats"));
    expect(routes).toEqual([`WS ${API}/agents/chats/:id/socket`]);

    const id = startChat();
    const asked = (method: string, path: string, body?: unknown) =>
      app.handle(
        new Request(`http://localhost${API}/agents/chats${path}`, {
          method,
          headers: { Authorization: `Bearer ${alice}`, "Content-Type": "application/json" },
          body: body === undefined ? undefined : JSON.stringify(body),
        })
      );
    for (const response of [
      await asked("GET", ""),
      await asked("GET", `?workflowId=${WORKFLOW}`),
      await asked("POST", "", { modelType: "test-model" }),
      await asked("DELETE", `/${id}`),
    ]) {
      expect(response.ok).toBe(false);
      expect(await response.text()).not.toContain("chats");
    }
    // Nothing was asked of the catalog, and the chat is as it was.
    expect(catalog.requests).toEqual([]);
    expect(catalog.conversations.has(id)).toBe(true);
  });
});

describe("who may do what in a chat", () => {
  test("lets someone who may only read watch an answer, and neither send a message nor stop one", async () => {
    const id = startChat();
    const hers = open(id, alice);
    const theirs = open(id, carol);
    await Promise.all([hers.next("snapshot"), theirs.next("snapshot")]);
    const { agent, asked, finish } = scriptAnswer(id);
    const stop = spyOn(agent, "stop");

    hers.say({ type: "prompt", content: "Hello" });

    // The reader is told whose message is being answered, and each step as it comes.
    expect((await theirs.next("chat", event => event.chat.state === "GENERATING")).chat).toMatchObject({
      turnOf: { uid: 3, name: "Alice" },
      accessLevel: "READ",
    });
    expect((await theirs.next("step", event => event.step.role === "user")).step).toMatchObject({
      content: "Hello",
      author: { uid: 3, name: "Alice" },
    });

    // They may not stop it.
    theirs.say({ type: "stop" });
    expect((await theirs.next("error")).message).toBe("You can read this chat but not write in it.");
    expect(stop).not.toHaveBeenCalled();
    finish();
    expect((await theirs.next("step", event => event.step.role === "agent" && event.step.isEnd)).step.content).toBe(
      "Answer to: Hello"
    );
    await theirs.next("chat", event => event.chat.state === "AVAILABLE");

    // Nor send a message: they are told why, and they alone.
    const errors = theirs.told.length;
    theirs.say({ type: "prompt", content: "And me?" });
    expect((await theirs.next("error", undefined, errors)).message).toBe("You can read this chat but not write in it.");
    await settled();
    expect(asked.map(each => each.content)).toEqual(["Hello"]);
    expect(hers.told.some(event => event.type === "error")).toBe(false);
    // Nothing of theirs is in the chat, and nobody was told that the agent answers them.
    expect(keptAt(id).map(each => each[1])).toEqual(["Alice", undefined]);
    expect(hers.told.some(event => event.type === "chat" && event.chat.turnOf?.name === "Carol")).toBe(false);
    // They stay in the chat, and go on watching.
    expect(theirs.socket.readyState).toBe(WebSocket.OPEN);
  });

  test("lets someone the chat is shared with for writing send a message and stop an answer, as its owner may", async () => {
    const id = startChat();
    const hers = open(id, alice);
    const his = open(id, bob);
    await Promise.all([hers.next("snapshot"), his.next("snapshot")]);
    const { agent, asked, finish } = scriptAnswer(id);
    const stop = spyOn(agent, "stop");

    his.say({ type: "prompt", content: "Hello" });
    await hers.next("chat", event => event.chat.state === "GENERATING");
    expect(asked[0].turn).toMatchObject({ token: bob, author: { uid: 4, name: "Bob" } });

    // Either of them may stop it.
    hers.say({ type: "stop" });
    await settled();
    expect(stop).toHaveBeenCalledTimes(1);
    his.say({ type: "stop" });
    await settled();
    expect(stop).toHaveBeenCalledTimes(2);
    finish();
    await his.next("chat", event => event.chat.state === "AVAILABLE");

    // A stop while nothing is being answered stops nothing.
    his.say({ type: "stop" });
    await settled();
    expect(stop).toHaveBeenCalledTimes(2);
    expect(his.told.some(event => event.type === "error")).toBe(false);
  });

  test("asks the catalog again at each message: what someone may do can change while they have the chat open", async () => {
    const id = startChat();
    const his = open(id, bob);
    await his.next("snapshot");
    const { asked, finish } = scriptAnswer(id);
    const answered = async (content: string) => {
      const from = his.told.length;
      his.say({ type: "prompt", content });
      await his.next("chat", event => event.chat.state === "GENERATING", from);
      finish();
      await his.next("chat", event => event.chat.state === "AVAILABLE", from);
    };

    await answered("First");
    // Alice lets him only read from here on.
    catalog.share(id, bob, "READ");
    const from = his.told.length;
    his.say({ type: "prompt", content: "Second" });

    expect((await his.next("error", undefined, from)).message).toBe("You can read this chat but not write in it.");
    // He is told the chat again, as it is his now, for his page to follow.
    expect((await his.next("chat", undefined, from)).chat).toMatchObject({ accessLevel: "READ", state: "AVAILABLE" });
    expect(asked.map(each => each.content)).toEqual(["First"]);

    // And she lets him write again.
    catalog.share(id, bob, "WRITE");
    await answered("Third");
    expect(asked.map(each => each.content)).toEqual(["First", "Third"]);
    expect(his.told.filter(event => event.type === "chat").at(-1)).toMatchObject({ chat: { accessLevel: "WRITE" } });
    // Each time it was his own token the catalog was asked with.
    expect(catalog.asked("GET", `/conversations/${id}`).filter(by => by !== "Bob")).toEqual([]);
  });

  test("lets go of someone the chat is no longer shared with, at their next message", async () => {
    const id = startChat();
    const hers = open(id, alice);
    const his = open(id, bob);
    await Promise.all([hers.next("snapshot"), his.next("snapshot")]);
    const { asked } = scriptAnswer(id);

    catalog.unshare(id, bob);
    his.say({ type: "prompt", content: "Hello" });

    expect((await his.next("error")).message).toBe("There is no such chat.");
    expect(await his.closed).toBe(1008);
    expect(asked).toEqual([]);
    // The others stay, and the chat is as it was.
    expect(hers.socket.readyState).toBe(WebSocket.OPEN);
    expect(hers.told.some(event => event.type === "error")).toBe(false);
    expect(chatOf(id)).toBeDefined();
  });

  test("lets go of someone whose token is over, at their next message", async () => {
    const id = startChat();
    const shortLived = tokenOf(4, "Bob", 0.5);
    const his = open(id, shortLived);
    await his.next("snapshot");
    const { asked } = scriptAnswer(id);

    await settled(550);
    his.say({ type: "prompt", content: "Hello" });

    expect((await his.next("error")).message).toBe("A valid token is needed.");
    expect(await his.closed).toBe(1008);
    expect(asked).toEqual([]);
  });

  test("keeps someone in the chat when the catalog cannot be asked for a moment: their next message is answered", async () => {
    const id = startChat();
    const his = open(id, bob);
    await his.next("snapshot");
    const { asked, finish } = scriptAnswer(id);

    catalog.failing = () => 503;
    his.say({ type: "prompt", content: "Hello" });
    expect((await his.next("error")).message).toBe("The catalog answered 503.");
    expect(asked).toEqual([]);

    catalog.failing = () => undefined;
    his.say({ type: "prompt", content: "Hello again" });
    await his.next("chat", event => event.chat.state === "GENERATING");
    finish();
    await his.next("chat", event => event.chat.state === "AVAILABLE");
    expect(asked.map(each => each.content)).toEqual(["Hello again"]);
  });
});

describe("an answer, as everyone who has the chat open follows it", () => {
  test("is made in the name of whoever wrote the message, and told to everyone as it comes", async () => {
    const id = startChat();
    const hers = open(id, alice);
    const his = open(id, bob);
    const theirs = open(id, carol);
    await Promise.all([hers.next("snapshot"), his.next("snapshot"), theirs.next("snapshot")]);
    const { asked, finish } = scriptAnswer(id);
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

    // Everyone is told whose message the agent is answering, and the message itself, as his.
    for (const each of [hers, his, theirs]) {
      expect((await each.next("chat", event => event.chat.state === "GENERATING")).chat).toMatchObject({
        turnOf: { uid: 4, name: "Bob" },
      });
      expect((await each.next("step", event => event.step.role === "user")).step).toMatchObject({
        content: "Apply this model\nplease",
        author: { uid: 4, name: "Bob" },
        references: [model],
      });
    }
    // Each is told the chat as it is theirs: the same answer under way, and what they themselves may do.
    expect(
      [hers, his, theirs].map(each => each.told.filter(event => event.type === "chat").at(-1)!.chat.accessLevel)
    ).toEqual(["OWN", "WRITE", "READ"]);
    // The agent was asked with his token, so that what it does, it does as him.
    expect(asked).toHaveLength(1);
    expect(asked[0].turn).toMatchObject({ token: bob, author: { uid: 4, name: "Bob" }, references: [model] });

    finish();

    for (const each of [hers, his, theirs]) {
      expect((await each.next("step", event => event.step.role === "agent" && event.step.isEnd)).step.content).toBe(
        "Answer to: Apply this model\nplease"
      );
      const done = await each.next(
        "chat",
        event => event.chat.state === "AVAILABLE" && event.chat.turnOf === undefined
      );
      expect(done.chat.turnOf).toBeUndefined();
    }
    // Someone who opens the chat later is told all of it.
    const later = open(id, alice);
    expect((await later.next("snapshot")).steps.map(step => step.role)).toEqual(["user", "agent"]);
  });

  test("names the chat: once the catalog has called it after its first message, everyone is told the chat again", async () => {
    const id = startChat();
    const hers = open(id, alice);
    const his = open(id, bob);
    const [snapshot] = await Promise.all([hers.next("snapshot"), his.next("snapshot")]);
    expect(snapshot.chat.title).toBe("New chat");
    const { finish } = scriptAnswer(id);
    const readsOfTheChat = () => catalog.asked("GET", `/conversations/${id}`).length;

    his.say({ type: "prompt", content: "  Apply this model\nplease  " });

    // The message itself is in the chat before the name is told, and the name is told while the answer is under way.
    for (const each of [hers, his]) {
      const named = await each.next("chat", event => event.chat.title !== "New chat");
      expect(named.chat).toMatchObject({ title: "Apply this model please", state: "GENERATING" });
      expect(each.told.findIndex(event => event.type === "step")).toBeLessThan(each.told.indexOf(named));
    }
    finish();
    await his.next("chat", event => event.chat.state === "AVAILABLE");
    const afterFirst = readsOfTheChat();

    // A later message names nothing: the chat is read once for it, to ask what its sender may do.
    const from = his.told.length;
    his.say({ type: "prompt", content: "Something else entirely" });
    await his.next("chat", event => event.chat.state === "GENERATING", from);
    finish();
    const done = await his.next("chat", event => event.chat.state === "AVAILABLE", from);
    expect(done.chat.title).toBe("Apply this model please");
    expect(readsOfTheChat() - afterFirst).toBe(1);
  });

  test("shows a name the chat was given at the catalog meanwhile, at the next message", async () => {
    const id = startChat(undefined, { name: "Screening" });
    const hers = open(id, alice);
    const his = open(id, bob);
    await Promise.all([hers.next("snapshot"), his.next("snapshot")]);
    const { finish } = scriptAnswer(id);

    // Alice renames it in the app, which does so at the catalog.
    catalog.conversations.get(id)!.name = "Screening new patients";
    his.say({ type: "prompt", content: "Hello" });

    for (const each of [hers, his]) {
      expect((await each.next("chat", event => event.chat.state === "GENERATING")).chat.title).toBe(
        "Screening new patients"
      );
    }
    finish();
  });

  test("is one at a time: a second person waits, or stops the answer", async () => {
    const id = startChat();
    const hers = open(id, alice);
    const his = open(id, bob);
    await Promise.all([hers.next("snapshot"), his.next("snapshot")]);
    const { agent, asked, finish } = scriptAnswer(id);
    const stop = spyOn(agent, "stop");

    hers.say({ type: "prompt", content: "First" });
    await his.next("chat", event => event.chat.state === "GENERATING");
    his.say({ type: "prompt", content: "Second" });

    expect((await his.next("error")).message).toBe("The agent is answering Alice. Wait until it is done, or stop it.");
    expect(asked.map(each => each.content)).toEqual(["First"]);
    // The refusal is told to him alone.
    expect(hers.told.some(event => event.type === "error")).toBe(false);

    his.say({ type: "stop" });
    await settled();
    expect(stop).toHaveBeenCalledTimes(1);

    finish();
    await his.next("chat", event => event.chat.state === "AVAILABLE");
    his.say({ type: "prompt", content: "Second" });
    await hers.next("step", event => event.step.content === "Second");
    finish();
  });

  test("is one at a time from the moment a message arrives: two that arrive together are not both answered", async () => {
    const id = startChat();
    const hers = open(id, alice);
    const his = open(id, bob);
    await Promise.all([hers.next("snapshot"), his.next("snapshot")]);
    const { asked, finish } = scriptAnswer(id);

    // Hers is still being asked about at the catalog when his arrives.
    hers.say({ type: "prompt", content: "First" });
    his.say({ type: "prompt", content: "Second" });

    expect((await his.next("error")).message).toBe("The agent is answering Alice. Wait until it is done, or stop it.");
    await hers.next("chat", event => event.chat.state === "GENERATING");
    finish();
    await hers.next("chat", event => event.chat.state === "AVAILABLE");
    expect(asked.map(each => each.content)).toEqual(["First"]);
  });

  test("tells everyone the computing unit the agent chose, for their pages to follow", async () => {
    const id = startChat();
    const hers = open(id, alice);
    await hers.next("snapshot");
    const { agent, finish } = scriptAnswer(id);

    hers.say({ type: "prompt", content: "Execute it" });
    await hers.next("chat", event => event.chat.state === "GENERATING");
    agent.setDelegateComputingUnit(4);
    finish();

    expect((await hers.next("chat", event => event.chat.computingUnitId === 4)).chat.computingUnitId).toBe(4);
  });

  test("turns away what is not a message, and words that are none", async () => {
    const id = startChat();
    const hers = open(id, alice);
    await hers.next("snapshot");
    const { asked } = scriptAnswer(id);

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

describe("a chat that several people write in, with the agent answering", () => {
  test("keeps each person's message at the catalog under their own token, and has the model read who wrote it", async () => {
    const model = scriptedModel("Hello, Alice.", "Hello, Bob.");
    const keys: string[] = [];
    _useChatModelForTests((_modelType, token) => {
      keys.push(token);
      return model;
    });
    const id = startChat();
    const hers = open(id, alice);
    const his = open(id, bob);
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
    // The catalog holds each person's own words, as sent by them: it was their own token each was added with, and
    // so was each step of the answer to them.
    expect(keptAt(id)).toEqual([
      ["user", "Alice", "Hello"],
      ["assistant", undefined, "Hello, Alice."],
      ["user", "Bob", "And me?"],
      ["assistant", undefined, "Hello, Bob."],
    ]);
    expect(catalog.asked("POST", "/messages")).toEqual(["Alice", "Alice", "Bob", "Bob"]);
    // When each was sent is kept with it, and the step and the turn it is part of.
    const kept = catalog.conversations.get(id)!.messages;
    expect(kept.every(each => Math.abs((each.meta!.sentAt as number) - Date.now()) < 60_000)).toBe(true);
    expect(kept.map(each => each.meta!.turn)).toEqual([
      kept[0].meta!.turn,
      kept[0].meta!.turn,
      kept[2].meta!.turn,
      kept[2].meta!.turn,
    ]);
    expect(kept[2].meta!.turn).not.toBe(kept[0].meta!.turn);
    // Each append named the place it believed was the chat's last, so that two writers never interleave.
    const appends = catalog.requests.filter(each => each.method === "POST" && each.path.endsWith("/messages"));
    expect(appends.map(each => (each.body as { expectedLastSeq: number }).expectedLastSeq)).toEqual([0, 1, 2, 3]);
    // Someone who opens the chat later, one who may only read it too, is told what those who had it open were told.
    const later = open(id, carol);
    expect((await later.next("snapshot")).steps).toEqual(stepsTold(hers.told));
  });

  test("asks the catalog in the name of whoever opens the chat or sends the message that is answered, and of no one else", async () => {
    const model = scriptedModel("Hello, Alice.", "Hello, Bob.");
    _useChatModelForTests(() => model);
    const id = startChat();
    const hers = open(id, alice);
    await hers.next("snapshot");
    const his = open(id, bob);
    await his.next("snapshot");
    const theirs = open(id, carol);
    await theirs.next("snapshot");

    hers.say({ type: "prompt", content: "Hello" });
    await his.next("step", event => event.step.content === "Hello, Alice." && event.step.isEnd);
    await his.next("chat", event => event.chat.state === "AVAILABLE");
    his.say({ type: "prompt", content: "And me?" });
    await hers.next("step", event => event.step.content === "Hello, Bob." && event.step.isEnd);
    await hers.next("chat", event => event.chat.state === "AVAILABLE" && event.chat.turnOf === undefined);

    // No request came without a name, and none in the name of someone who was not there.
    expect(new Set(catalog.requests.map(each => each.by))).toEqual(new Set(["Alice", "Bob", "Carol"]));
    // Each opened the chat in their own name, and each message was asked about in its sender's.
    expect(catalog.asked("GET", `/conversations/${id}`)).toEqual(["Alice", "Bob", "Carol", "Alice", "Alice", "Bob"]);
    // The reader read the chat and its messages, and wrote nothing.
    const hers3 = catalog.requests.filter(each => each.by === "Carol");
    expect(hers3.map(each => [each.method, each.path])).toEqual([
      ["GET", `/conversations/${id}`],
      ["GET", `/conversations/${id}/messages`],
    ]);
    // A chat that is open is read once, by whoever opened it first, and then only as far as it grew.
    const reads = catalog.requests.filter(each => each.method === "GET" && each.path.endsWith("/messages"));
    expect(reads[0].by).toBe("Alice");
  });
});

describe("a chat, after the service restarts", () => {
  test("goes on from what the catalog holds: the model reads the earlier turns again, and the chat shows them", async () => {
    const model = scriptedModel(
      { tool: "list_resources", input: { kind: "dataset", query: "patients" } },
      "You have one dataset.",
      "It holds new patients.",
      { tool: "start_workflow", input: { name: "Screening" } },
      "I started the workflow."
    );
    _useChatModelForTests(() => model);
    const id = startChat();
    const hers = open(id, alice);
    await hers.next("snapshot");
    // With something she picked, which is kept beside her words and read to the model with them.
    const picked = { kind: "model", id: 26, name: "Onset-risk", ownerEmail: "alice@example.com" };
    hers.say({ type: "prompt", content: "What data do I have?", references: [picked] });
    await hers.next("step", event => event.step.content === "You have one dataset." && event.step.isEnd);
    await hers.next("chat", event => event.chat.state === "AVAILABLE" && event.chat.title !== "New chat");
    hers.say({ type: "prompt", content: "What is in it?" });
    await hers.next("step", event => event.step.content === "It holds new patients." && event.step.isEnd);
    await hers.next(
      "chat",
      event => event.chat.state === "AVAILABLE" && event.chat.turnOf === undefined,
      hers.told.length - 1
    );
    const toldBefore = stepsTold(hers.told);
    expect(toldBefore.map(step => step.role)).toEqual(["user", "agent", "agent", "user", "agent"]);

    // The service restarts: every object it had of the chat is gone, and the catalog is as it was.
    const agentBefore = chatOf(id)!.agent;
    _closeChatsForTests();
    expect(chatOf(id)).toBeUndefined();

    // Whoever opens the chat is told all of it again, on another socket: here someone else than who wrote in it.
    const again = open(id, bob);
    const snapshot = await again.next("snapshot");
    expect(snapshot.chat).toMatchObject({
      id,
      title: "What data do I have?",
      createdBy: { uid: 3, name: "Alice" },
      state: "AVAILABLE",
      accessLevel: "WRITE",
    });
    expect(snapshot.steps).toEqual(toldBefore);
    // The cards the chat drew come back with it: what the search found, and not only the words the model read.
    expect(snapshot.steps[1].toolResults?.[0].output).toMatchObject({
      resources: [{ kind: "dataset", id: 5, name: "Cohort" }],
    });
    expect(chatOf(id)!.agent).not.toBe(agentBefore);

    again.say({ type: "prompt", content: "Build a workflow on it" });
    await again.next("step", event => event.step.content === "I started the workflow." && event.step.isEnd);
    await again.next("chat", event => event.chat.state === "AVAILABLE" && event.chat.workflowId === WORKFLOW);

    // Each request begins with everything the request before it held, then the answer to that and the new message:
    // from one turn to the next, and from before the restart to after it. The list the model reads is the list the
    // catalog kept.
    const requests = requestsTo(model);
    expect(requests).toHaveLength(5);
    for (let at = 1; at < requests.length; at++) {
      expect(requests[at].slice(0, requests[at - 1].length)).toEqual(requests[at - 1]);
    }
    // The same holds of the requests as the provider is given them, system prompt and all, byte for byte: a
    // provider's cache of one request serves the next. What the restart made anew, the agent, its prompt and its
    // tools, is what it was, and what the catalog gives back is what it was given.
    const sent = sentTo(model);
    for (let at = 1; at < sent.length; at++)
      expect(sent[at].slice(0, sent[at - 1].length - 1)).toBe(beginningOf(sent[at - 1]));
    expect(toolsTo(model)[3]).toEqual(toolsTo(model)[1]);
    expect(promptsTo(model)[3]).toBe(promptsTo(model)[1]);
    const asked =
      "Alice: What data do I have?\n\nPicked to go with this message:\n" +
      "- model Onset-risk (id 26, owner: alice@example.com)";
    expect(requests[1]).toEqual([
      { user: asked },
      { assistant: [{ call: "list_resources", input: { kind: "dataset", query: "patients" } }] },
      {
        tool: [
          {
            result: "list_resources",
            output: {
              type: "text",
              value:
                '1 of the 1 datasets match "patients":\n' +
                "- Cohort (id 5, owner: alice@example.com)\n  New patients\n  no version yet\n  link: /datasets/5",
            },
          },
        ],
      },
    ]);
    expect(requests[2].slice(requests[1].length)).toEqual([
      { assistant: ["You have one dataset."] },
      { user: "Alice: What is in it?" },
    ]);
    expect(requests[3].slice(requests[2].length)).toEqual([
      { assistant: ["It holds new patients."] },
      { user: "Bob: Build a workflow on it" },
    ]);
    // What she picked is read to the model again after the restart as it was before, though the catalog gives back
    // what it keeps beside a message with its keys in an order of its own: it is read by name.
    expect(requests[3][0]).toEqual({ user: asked });
    const beside = catalog.conversations.get(id)!.messages[0].meta!;
    expect(Object.keys((beside.references as object[])[0])).toEqual(["id", "kind", "name", "ownerEmail"]);
    expect(Object.keys(picked)).toEqual(["kind", "id", "name", "ownerEmail"]);
    // The catalog holds the first turns as Alice's and the last as Bob's, each message as its sender wrote it.
    expect(keptAt(id).filter(each => each[0] === "user")).toEqual([
      ["user", "Alice", "What data do I have?"],
      ["user", "Alice", "What is in it?"],
      ["user", "Bob", "Build a workflow on it"],
    ]);
    expect(keptAt(id).at(-1)).toEqual(["assistant", undefined, "I started the workflow."]);

    // The workflow the agent started is the chat's at the catalog, so it is the chat's after another restart too:
    // whoever the chat is shared with reads all of it, each message under the name of whoever sent it.
    expect(catalog.conversations.get(id)!.workflow).toBe(WORKFLOW);
    _closeChatsForTests();
    const theirs = open(id, carol);
    const all = await theirs.next("snapshot");
    expect(all.chat).toMatchObject({ workflowId: WORKFLOW, accessLevel: "READ" });
    expect(all.steps.filter(step => step.role === "user").map(step => [step.author?.name, step.content])).toEqual([
      ["Alice", "What data do I have?"],
      ["Alice", "What is in it?"],
      ["Bob", "Build a workflow on it"],
    ]);
    expect(all.steps.at(-1)).toMatchObject({ role: "agent", content: "I started the workflow.", isEnd: true });
    expect(all.steps.filter(step => step.role === "agent" && step.isEnd)).toHaveLength(3);
    expect(chatOf(id)!.agent.getDelegateConfig()).toMatchObject({ workflowId: WORKFLOW, workflowName: "Screening" });
  });

  test("still ends on the question the agent asked, and takes the person's choice as their next message", async () => {
    const question = {
      question: "Where should this be executed?",
      options: [{ label: "Unit 4" }, { label: "A new unit" }],
    };
    const model = scriptedModel({ tool: "ask_user", input: question }, "On unit 4, then.");
    _useChatModelForTests(() => model);
    const id = startChat(undefined, { workflow: WORKFLOW });
    const hers = open(id, alice);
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
    const his = open(id, bob);
    // An answer that ended on a question was not cut off: the chat shows it as it was told.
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
    // The question's arguments are read back as they were, key for key: the catalog holds a message's content as it
    // was sent, and the chat that is opened anew sends the model what it holds.
    expect(sentTo(model)[1]).toContain(
      '"input":{"question":"Where should this be executed?","options":[{"label":"Unit 4"},{"label":"A new unit"}]}'
    );
    const atTheCatalog = catalog.conversations.get(id)!.messages[1].content as any[];
    expect(Object.keys(atTheCatalog[0].input)).toEqual(["question", "options"]);
  });

  test("shows an answer that was cut off as ended so without writing in the chat, and writes it with the next message", async () => {
    const model = scriptedModel("Here I am again.");
    _useChatModelForTests(() => model);
    const id = startChat();
    // As the catalog holds a chat when the service stopped under an answer: a message nothing answers.
    catalog.append(id, alice, [
      { role: "user", content: "Is anyone there?", meta: { sentAt: 1_700_000_000_000, step: "s1", turn: "t1" } },
    ]);
    catalog.requests.length = 0;

    // Someone who may only read the chat opens it.
    const theirs = open(id, carol);
    const shown = await theirs.next("snapshot");

    expect(shown.steps).toEqual([
      {
        id: "s1",
        messageId: "t1",
        role: "user",
        content: "Is anyone there?",
        timestamp: 1_700_000_000_000,
        isEnd: true,
        author: { uid: 3, name: "Alice" },
      },
      {
        id: cutOffStep("t1"),
        messageId: "t1",
        role: "agent",
        content: CUT_OFF,
        timestamp: 1_700_000_000_000,
        isEnd: true,
        toolCalls: [],
        toolResults: [],
      },
    ]);
    // Opening it wrote nothing: nothing was asked of the catalog but to read the chat and its messages.
    expect(catalog.requests.length).toBeGreaterThan(0);
    expect(catalog.requests.filter(each => each.method !== "GET")).toEqual([]);
    expect(keptAt(id)).toHaveLength(1);

    // The next message, of someone who may write, first writes how that answer ended, under the step that was shown.
    const his = open(id, bob);
    await his.next("snapshot");
    his.say({ type: "prompt", content: "Hello?" });
    await his.next("step", event => event.step.content === "Here I am again." && event.step.isEnd);

    expect(keptAt(id)).toEqual([
      ["user", "Alice", "Is anyone there?"],
      ["assistant", undefined, CUT_OFF],
      ["user", "Bob", "Hello?"],
      ["assistant", undefined, "Here I am again."],
    ]);
    expect(catalog.conversations.get(id)!.messages[1].meta).toMatchObject({ step: cutOffStep("t1"), turn: "t1" });
    // All of it was added in his name, the ending of the earlier answer too: the chat was opened first by someone
    // who may only read it, and nothing is added in the name of whoever happened to open it.
    expect(catalog.asked("POST", "/messages")).toEqual(["Bob", "Bob", "Bob"]);
    expect(requestsTo(model)[0]).toEqual([
      { user: "Alice: Is anyone there?" },
      { assistant: [CUT_OFF] },
      { user: "Bob: Hello?" },
    ]);
    await his.next("chat", event => event.chat.state === "AVAILABLE");
    const later = await open(id, carol).next("snapshot");
    expect(later.steps.map(step => step.id).slice(0, 2)).toEqual(["s1", cutOffStep("t1")]);
    expect(later.steps).toHaveLength(4);
  });

  test("is not there for anyone once it is ended at the catalog, whether or not it was open here", async () => {
    const id = startChat();
    await open(id, alice).next("snapshot");
    _closeChatsForTests();

    // Alice ends the chat in the app, which does so at the catalog.
    catalog.conversations.delete(id);

    for (const refused of [open(id, alice), open(id, bob)]) {
      expect((await refused.next("error")).message).toBe("There is no such chat.");
      expect(await refused.closed).toBe(1008);
    }
  });
});

describe("a chat nobody has open", () => {
  test("is dropped here when the last person leaves, and made again from the catalog when someone opens it", async () => {
    const model = scriptedModel("Hello.", "Hello again.");
    _useChatModelForTests(() => model);
    const id = startChat();
    const hers = open(id, alice);
    const his = open(id, bob);
    await Promise.all([hers.next("snapshot"), his.next("snapshot")]);
    hers.say({ type: "prompt", content: "Hello" });
    await hers.next("chat", event => event.chat.state === "AVAILABLE" && event.chat.title === "Hello");
    const before = chatOf(id)!;

    // While one of them still has it open, it stays.
    hers.socket.close();
    await hers.closed;
    await settled();
    expect(chatOf(id)).toBe(before);
    his.socket.close();
    await his.closed;
    await settled();
    expect(chatOf(id)).toBeUndefined();

    // Nothing of it was only here: it goes on from the catalog.
    const again = open(id, bob);
    const snapshot = await again.next("snapshot");
    expect(chatOf(id)).not.toBe(before);
    expect(snapshot.steps.map(step => step.content)).toEqual(["Hello", "Hello."]);
    again.say({ type: "prompt", content: "Again" });
    await again.next("step", event => event.step.content === "Hello again." && event.step.isEnd);
    expect(requestsTo(model)[1]).toEqual([{ user: "Alice: Hello" }, { assistant: ["Hello."] }, { user: "Bob: Again" }]);
  });

  test("is not kept for a socket that closed while it was being opened", async () => {
    const id = startChat();
    const told: string[] = [];
    // A socket as the server gives one to the chat's handlers.
    const socket = {
      id: "closed-early",
      data: { params: { id: String(id) }, query: { "access-token": alice } },
      send: (data: string) => told.push(data),
      close: () => {},
    };

    // It closes while the catalog is still being asked about the chat.
    const opening = chatSocket.open(socket);
    chatSocket.close(socket);
    await opening;

    // It joined the chat only to leave it: nobody has the chat open, so it is not kept here.
    expect(chatOf(id)).toBeUndefined();
    // The same socket, when it stays, keeps the chat open.
    const staying = { ...socket, id: "staying" };
    await chatSocket.open(staying);
    expect(chatOf(id)).toBeDefined();
    chatSocket.close(staying);
    expect(chatOf(id)).toBeUndefined();
  });

  test("goes on answering after whoever asked has left, keeps the answer at the catalog, and is dropped when it ends", async () => {
    const id = startChat();
    const hers = open(id, alice);
    await hers.next("snapshot");
    const { finish } = scriptAnswer(id);
    hers.say({ type: "prompt", content: "Hello" });
    await hers.next("chat", event => event.chat.state === "GENERATING");

    hers.socket.close();
    await hers.closed;
    await settled();
    // The answer is under way: the chat stays, and someone who opens it now is told so.
    expect(chatOf(id)).toBeDefined();
    const his = open(id, bob);
    expect((await his.next("snapshot")).chat).toMatchObject({ state: "GENERATING", turnOf: { uid: 3, name: "Alice" } });
    his.socket.close();
    await his.closed;
    await settled();
    expect(chatOf(id)).toBeDefined();

    finish();
    await settled();

    expect(chatOf(id)).toBeUndefined();
    expect(keptAt(id)).toEqual([
      ["user", "Alice", "Hello"],
      ["assistant", undefined, "Answer to: Hello"],
    ]);
  });
});

describe("a chat whose agent starts a workflow", () => {
  test("makes it for the chat: the request names the conversation, which is the workflow's from then on, and everyone is told", async () => {
    const model = scriptedModel({ tool: "start_workflow", input: { name: "High-risk new patients" } }, "Started.");
    _useChatModelForTests(() => model);
    const id = startChat();
    const hers = open(id, alice);
    const his = open(id, bob);
    const [snapshot] = await Promise.all([hers.next("snapshot"), his.next("snapshot")]);
    expect(snapshot.chat.workflowId).toBeUndefined();

    his.say({ type: "prompt", content: "Use this model on these patients" });
    await his.next("step", event => event.step.content === "Started." && event.step.isEnd);

    // The workflow is made at the Dashboard Service as the person the agent answers, for this conversation: that is
    // what records it as made in the chat, and so shares it with whoever the chat is shared with.
    expect(made).toEqual([{ name: "High-risk new patients", token: bob, conversation: String(id) }]);
    // The conversation is then the workflow's at the catalog, set in that person's name.
    expect(catalog.conversations.get(id)!.workflow).toBe(WORKFLOW);
    const set = catalog.requests.filter(each => each.method === "PATCH");
    expect(set).toMatchObject([{ path: `/conversations/${id}`, by: "Bob", body: { workflow: WORKFLOW } }]);
    // Everyone who has the chat open is told, for their pages to follow, while the answer is still under way.
    for (const each of [hers, his]) {
      const told = await each.next("chat", event => event.chat.workflowId === WORKFLOW);
      expect(told.chat).toMatchObject({ id, workflowId: WORKFLOW, state: "GENERATING" });
    }
    expect(chatOf(id)!.agent.getDelegateConfig()).toMatchObject({
      workflowId: WORKFLOW,
      workflowName: "High-risk new patients",
    });
  });

  test("has an agent that starts one workflow at most, and changes nothing before it has one", async () => {
    const id = startChat();
    await open(id, alice).next("snapshot");
    const agent = chatOf(id)!.agent;
    const tools = (agent as any).getEnabledTools() as Record<
      string,
      { execute: (input: unknown, options: unknown) => unknown }
    >;

    const writing = { operators: [{ operatorId: "op1", operatorType: "CSVFileScan" }] };
    expect(await tools.edit_workflow.execute(writing, {})).toBe(
      "[ERROR] This chat has no workflow yet. Call start_workflow with a short name for it first, then write its operators."
    );
    expect(String(await tools.execute_workflow.execute({ operatorIds: ["x"] }, {}))).toContain("no workflow yet");

    await agent.startWorkflow("Mine");

    expect(String(await tools.start_workflow.execute({ name: "Another" }, {}))).toContain(
      `This chat builds the workflow Mine (id ${WORKFLOW}) already`
    );
    expect(made.map(each => each.name)).toEqual(["Mine"]);
  });
});

describe("what a chat read", () => {
  const model = { kind: "model", id: 26, name: "Onset-risk", ownerEmail: "alice@example.com" };

  test("is recorded at the catalog: what a person picked to go with their message, and what the agent opened", async () => {
    const scripted = scriptedModel(
      { tool: "list_resources", input: { kind: "dataset" } },
      { tool: "describe_resource", input: { kind: "dataset", name: "Cohort" } },
      "It has no version yet."
    );
    _useChatModelForTests(() => scripted);
    const id = startChat();
    const his = open(id, bob);
    await his.next("snapshot");

    his.say({ type: "prompt", content: "Apply this model to the cohort", references: [model] });
    await his.next("step", event => event.step.content === "It has no version yet." && event.step.isEnd);

    // The model he picked, then the dataset the agent described: each by its id, recorded in his name. Listing the
    // datasets opened none of them.
    expect(catalog.conversations.get(id)!.reads).toEqual([
      { rid: 26, by: 4 },
      { rid: 5, by: 4 },
    ]);
    expect(catalog.asked("POST", "/reads")).toEqual(["Bob", "Bob"]);
    // The model reads what he picked under his message, with its id.
    expect(requestsTo(scripted)[0]).toEqual([
      {
        user:
          "Bob: Apply this model to the cohort\n\nPicked to go with this message:\n" +
          "- model Onset-risk (id 26, owner: alice@example.com)",
      },
    ]);
    // And the chat keeps what he picked with his own words, to show it again.
    expect(catalog.conversations.get(id)!.messages[0]).toMatchObject({
      content: "Apply this model to the cohort",
      meta: { references: [model] },
    });
  });

  test("is recorded as far as the catalog lets it be: a read it does not record fails nothing", async () => {
    const scripted = scriptedModel({ tool: "describe_resource", input: { kind: "dataset", name: "Cohort" } }, "Done.");
    _useChatModelForTests(() => scripted);
    const id = startChat();
    const his = open(id, bob);
    await his.next("snapshot");
    // The catalog fails every record of a read, and refuses this model as one he may not read.
    catalog.failing = request => (request.path.endsWith("/reads") && (request.body as any).rid === 5 ? 500 : undefined);
    catalog.unreadable.add(26);

    his.say({ type: "prompt", content: "Describe the cohort", references: [model] });
    await his.next("step", event => event.step.content === "Done." && event.step.isEnd);
    await his.next("chat", event => event.chat.state === "AVAILABLE");

    // Both were tried, and neither was recorded.
    expect(catalog.asked("POST", "/reads")).toEqual(["Bob", "Bob"]);
    expect(catalog.conversations.get(id)!.reads).toEqual([]);
    // The turn was answered all the same: no one was told an error, and the tool answered what it found.
    expect(his.told.some(event => event.type === "error")).toBe(false);
    const described = stepsTold(his.told)[1];
    expect(described.toolResults).toMatchObject([
      { isError: false, output: { text: expect.stringContaining("- Cohort (id 5, owner: alice@example.com)") } },
    ]);
    expect(keptAt(id).at(-1)).toEqual(["assistant", undefined, "Done."]);
  });
});

describe("an operator a person picks to go with their message", () => {
  const densities = {
    kind: "operator" as const,
    workflowId: WORKFLOW,
    operatorId: "op6",
    name: "Calculate densities",
    operatorType: "PythonUDFV2",
  };
  const cohort = { kind: "dataset" as const, id: 5, name: "Cohort", ownerEmail: "alice@example.com" };
  const feedback = "Also give the density of both sides together.";

  test("goes with the message when it is of the chat's workflow: the model reads it, the chat keeps it, and no read is recorded", async () => {
    const model = scriptedModel("I will add it.");
    _useChatModelForTests(() => model);
    const id = startChat(undefined, { workflow: WORKFLOW });
    const his = open(id, bob);
    await his.next("snapshot");

    his.say({
      type: "prompt",
      content: feedback,
      references: [
        // What else came with it is left out.
        { ...densities, x: 1 },
        // Not of this chat's workflow, not by the workflow's number, or not saying its type: none of them.
        { ...densities, operatorId: "op1", workflowId: 8 },
        { ...densities, operatorId: "op2", workflowId: String(WORKFLOW) },
        { kind: "operator", workflowId: WORKFLOW, operatorId: "op3", name: "No type" },
        cohort,
      ],
    });
    await his.next("step", event => event.step.content === "I will add it." && event.step.isEnd);

    // It is shown with his message, as what he picked is.
    expect(stepsTold(his.told)[0]).toMatchObject({ role: "user", content: feedback, references: [densities, cohort] });
    // The model reads it with his words: the operator, by its name and its id, then the dataset.
    expect(requestsTo(model)[0]).toEqual([
      {
        user:
          `Bob: ${feedback}\n\n` +
          'This message is about the operator "Calculate densities" (id op6, type PythonUDFV2) of this chat\'s workflow.' +
          "\n\nPicked to go with this message:\n- dataset Cohort (id 5, owner: alice@example.com)",
      },
    ]);
    // The catalog keeps it beside his words. What the chat read is the dataset alone.
    expect(catalog.conversations.get(id)!.messages[0]).toMatchObject({
      content: feedback,
      meta: { references: [densities, cohort] },
    });
    expect(catalog.conversations.get(id)!.reads).toEqual([{ rid: 5, by: 4 }]);

    // Whoever opens the chat after a restart is shown it again, and the model reads it again as before.
    _closeChatsForTests();
    const hers = open(id, alice);
    expect((await hers.next("snapshot")).steps[0]).toMatchObject({
      content: feedback,
      references: [densities, cohort],
    });
    hers.say({ type: "prompt", content: "Thanks" });
    await hers.next("step", event => event.step.content === "I will add it." && event.step.isEnd, 1);
    expect(requestsTo(model)[1][0]).toEqual(requestsTo(model)[0][0]);
  });

  test("is left out of a message in a chat that has no workflow", async () => {
    const id = startChat();
    const his = open(id, bob);
    await his.next("snapshot");
    const { asked, finish } = scriptAnswer(id);

    his.say({ type: "prompt", content: feedback, references: [densities, cohort] });
    await his.next("chat", event => event.chat.state === "GENERATING");

    expect(asked[0].turn?.references).toEqual([cohort]);
    finish();
    await his.next("chat", event => event.chat.state === "AVAILABLE" && event.chat.turnOf === undefined);
  });
});

describe("a chat's agent and the Texera MCP Server", () => {
  /** What the server lists: every tool the contract of the Texera API marks as one. */
  const listed = [
    "add_external_resource",
    "find_user",
    "get_conversation_resources",
    "get_resource",
    "list_access",
    "list_external_resource_files",
    "list_versions",
    "read_external_resource_file",
    "search_resources",
    "share_resource",
    "unshare_resource",
  ];
  const offered = [
    "add_external_resource",
    "find_user",
    "get_conversation_resources",
    "list_access",
    "list_external_resource_files",
    "list_versions",
    "read_external_resource_file",
    "share_resource",
    "unshare_resource",
  ];
  let texera: StubMcpServer;

  beforeEach(() => {
    texera = new StubMcpServer(
      listed.map(name => stubTool(name)),
      call => ({ text: call.name === "find_user" ? '{"uid":5,"name":"Carol"}' : `${call.name} done` })
    );
    real.add(new URL(texera.url).origin);
    settings.TEXERA_MCP_ENDPOINT = texera.url;
    // These tests are of a deployment whose agent works with external resources.
    settings.AGENT_EXTERNAL_RESOURCES = true;
  });
  afterEach(() => {
    texera.stop();
  });

  test("gives the agent the server's tools that it is offered, besides its own, and what it needs to use them", async () => {
    const model = scriptedModel("Hello.");
    _useChatModelForTests(() => model);
    const id = startChat();
    const hers = open(id, alice);
    await hers.next("snapshot");

    hers.say({ type: "prompt", content: "Hello" });
    await hers.next("step", event => event.step.content === "Hello." && event.step.isEnd);

    const [given] = toolsTo(model);
    // The nine it is offered, after its own.
    expect(given.filter(name => listed.includes(name)).sort()).toEqual(offered);
    expect(given.slice(-offered.length).sort()).toEqual(offered);
    // Not the two its own tools cover: finding a resource and describing one are done one way.
    expect(given).not.toContain("search_resources");
    expect(given).not.toContain("get_resource");
    expect(given).toEqual(expect.arrayContaining(["list_resources", "describe_resource"]));
    // It is told which conversation its own chat is, and has the skills that say how to share and how to turn a
    // repository into a workflow.
    const [prompt] = promptsTo(model);
    expect(prompt).toContain(`This chat is a resource of its own: the conversation with rid ${id}.`);
    expect(prompt).toContain("- sharing: Who a chat, a workflow, a dataset or a model is shared with");
    expect(prompt).toContain("- repositories: Turn a repository on GitHub into a workflow");
    // The server's tools are Texera's own: they are not said to look things up outside it.
    expect(prompt).not.toContain("Outside Texera");
    // The tools were asked of the server in the name of whoever opened the chat.
    expect(texera.listedBy).toEqual([`Bearer ${alice}`]);
  });

  test("calls the server as the person whose message is being answered, for the chat: the next person's turn carries theirs", async () => {
    const model = scriptedModel(
      { tool: "find_user", input: { email: "carol@example.com" } },
      { tool: "share_resource", input: { kind: "conversations", rid: 0, uid: 5, privilege: "READ" } },
      "Shared with Carol.",
      { tool: "list_access", input: { kind: "conversations", rid: 0 } },
      "It is shared with Carol."
    );
    _useChatModelForTests(() => model);
    const id = startChat();
    // The chat is opened by Bob: the first message in it is Alice's all the same.
    const his = open(id, bob);
    await his.next("snapshot");
    const hers = open(id, alice);
    await hers.next("snapshot");

    hers.say({ type: "prompt", content: "Share this chat with carol@example.com" });
    await hers.next("step", event => event.step.content === "Shared with Carol." && event.step.isEnd);
    await hers.next("chat", event => event.chat.state === "AVAILABLE");
    his.say({ type: "prompt", content: "Who is it shared with?" });
    await his.next("step", event => event.step.content === "It is shared with Carol." && event.step.isEnd);

    // Each call carried the token of the person the agent was answering then, and the chat's conversation.
    expect(texera.calls.map(call => [call.name, call.authorization, call.conversation])).toEqual([
      ["find_user", `Bearer ${alice}`, String(id)],
      ["share_resource", `Bearer ${alice}`, String(id)],
      ["list_access", `Bearer ${bob}`, String(id)],
    ]);
    expect(texera.calls[1].arguments).toEqual({ kind: "conversations", rid: 0, uid: 5, privilege: "READ" });
    // What the server answered is the call's result, in the chat and for the model.
    expect(stepsTold(hers.told)[1].toolResults).toEqual([
      { toolCallId: "call-1", output: '{"uid":5,"name":"Carol"}', isError: false },
    ]);
    expect(requestsTo(model)[2].at(-1)).toEqual({
      tool: [{ result: "share_resource", output: { type: "text", value: "share_resource done" } }],
    });
    // Each request begins with the one before it, byte for byte, within her turn and from her turn to his: the
    // arguments of a call, which are in an order of the model's own, are read from the catalog as they were sent.
    const sent = sentTo(model);
    expect(sent).toHaveLength(5);
    for (let at = 1; at < sent.length; at++)
      expect(sent[at].slice(0, sent[at - 1].length - 1)).toBe(beginningOf(sent[at - 1]));
    expect(sent[4]).toContain('"input":{"kind":"conversations","rid":0,"uid":5,"privilege":"READ"}');
    const atTheCatalog = catalog.conversations.get(id)!.messages[3].content as any[];
    expect(Object.keys(atTheCatalog[0].input)).toEqual(["kind", "rid", "uid", "privilege"]);
  });

  test("has a chat that is opened anew send the model a request that begins, byte for byte, with the last one before", async () => {
    const model = scriptedModel(
      // The arguments in an order of the model's own, which is not the order of the alphabet, nor by length.
      { tool: "share_resource", input: { privilege: "READ", kind: "conversations", uid: 5, rid: 0 } },
      "Shared with Carol.",
      "It is shared with Carol."
    );
    _useChatModelForTests(() => model);
    const id = startChat();
    const hers = open(id, alice);
    await hers.next("snapshot");
    hers.say({ type: "prompt", content: "Share this chat with Carol" });
    await hers.next("step", event => event.step.content === "Shared with Carol." && event.step.isEnd);
    await hers.next("chat", event => event.chat.state === "AVAILABLE" && event.chat.title !== "New chat");

    // The service restarts: what the next request holds of the chat is read from the catalog.
    _closeChatsForTests();
    const his = open(id, bob);
    await his.next("snapshot");
    his.say({ type: "prompt", content: "Who is it shared with?" });
    await his.next("step", event => event.step.content === "It is shared with Carol." && event.step.isEnd);

    // The request after the restart begins with the last one before it, byte for byte, the call's arguments key
    // for key as the model wrote them: a provider's cache of the earlier request serves this one.
    const sent = sentTo(model);
    expect(sent).toHaveLength(3);
    expect(sent[1]).toContain('"input":{"privilege":"READ","kind":"conversations","uid":5,"rid":0}');
    expect(sent[2].slice(0, sent[1].length - 1)).toBe(beginningOf(sent[1]));
    expect(sent[2].slice(sent[1].length - 1)).toBe(
      ',{"role":"assistant","content":[{"type":"text","text":"Shared with Carol."}]}' +
        ',{"role":"user","content":[{"type":"text","text":"Bob: Who is it shared with?"}]}]'
    );
    // It rests on the content alone: the catalog holds it as it was sent, and nothing is kept of it a second time.
    const [, called] = catalog.conversations.get(id)!.messages;
    expect(JSON.stringify((called.content as any[])[0].input)).toBe(
      '{"privilege":"READ","kind":"conversations","uid":5,"rid":0}'
    );
    expect(Object.keys(called.meta!).sort()).toEqual(["sentAt", "step", "turn"]);
  });

  test("works without the server when it cannot be reached: the agent has its own tools, and no skill it cannot use", async () => {
    texera.stop();
    const model = scriptedModel("Hello.");
    _useChatModelForTests(() => model);
    const id = startChat();
    const hers = open(id, alice);
    await hers.next("snapshot");

    hers.say({ type: "prompt", content: "Hello" });
    await hers.next("step", event => event.step.content === "Hello." && event.step.isEnd);

    expect(toolsTo(model)[0].filter(name => listed.includes(name))).toEqual([]);
    expect(toolsTo(model)[0]).toEqual(expect.arrayContaining(["list_resources", "start_workflow", "ask_user"]));
    expect(promptsTo(model)[0]).not.toContain("- sharing:");
    expect(promptsTo(model)[0]).not.toContain("- repositories:");
    expect(promptsTo(model)[0]).not.toContain("conversation with rid");
  });
});

describe("a chat's agent where the deployment names no Texera MCP Server", () => {
  test("has the tools of a chat: finding data and models, asking, starting a workflow, and choosing where to execute", async () => {
    const model = scriptedModel("Hello.");
    _useChatModelForTests(() => model);
    const id = startChat();
    const hers = open(id, alice);
    await hers.next("snapshot");

    hers.say({ type: "prompt", content: "Hello" });
    await hers.next("step", event => event.step.content === "Hello." && event.step.isEnd);

    const [tools] = toolsTo(model);
    expect(tools).toEqual(
      expect.arrayContaining([
        "list_resources",
        "describe_resource",
        "read_file",
        "ask_user",
        "start_workflow",
        "list_computing_units",
        "load_skill",
        // No list of allowed operator types stands between a chat's agent and the operators that bring a model
        // into a workflow: it finds every type with the operator tools.
        "list_operator_types",
        "get_operator_schema",
      ])
    );
    // None of the Texera MCP Server's, and so neither the skill that needs them nor the chat's rid in the prompt:
    // the prompt is then the same for every chat.
    expect(tools).not.toContain("share_resource");
    expect(promptsTo(model)[0]).not.toContain("- sharing:");
    expect(promptsTo(model)[0]).not.toContain("conversation with rid");
  });
});

describe("an answer that stops without an end", () => {
  test("is shown to everyone as cut off when the catalog would keep neither its step nor how it ended", async () => {
    const model = scriptedModel("never kept", "Here I am again.");
    _useChatModelForTests(() => model);
    const id = startChat();
    const hers = open(id, alice);
    const theirs = open(id, carol);
    await Promise.all([hers.next("snapshot"), theirs.next("snapshot")]);
    // The catalog keeps her message, and then fails.
    let appends = 0;
    catalog.failing = request =>
      request.method === "POST" && request.path.endsWith("/messages") && ++appends > 1 ? 503 : undefined;

    hers.say({ type: "prompt", content: "Hello" });

    for (const each of [hers, theirs]) {
      expect((await each.next("error")).message).toBe("The catalog answered 503.");
      await each.next("chat", event => event.chat.state === "AVAILABLE" && event.chat.turnOf === undefined);
      // What the chat holds is what everyone is shown: her message, and that the answer to it was cut off.
      const anew = each.told.filter(event => event.type === "snapshot").at(-1)!;
      expect(anew.steps.map(step => [step.role, step.content, step.isEnd])).toEqual([
        ["user", "Hello", true],
        ["agent", CUT_OFF, true],
      ]);
      expect(anew.chat.state).toBe(AgentState.AVAILABLE);
    }
    // The step and the end of the turn were both tried, and neither is in the chat.
    expect(appends).toBe(3);
    expect(keptAt(id)).toEqual([["user", "Alice", "Hello"]]);

    // Once the catalog answers again, the next message writes how that answer ended, and is answered.
    catalog.failing = () => undefined;
    const from = hers.told.length;
    hers.say({ type: "prompt", content: "Hello?" });
    await hers.next("step", event => event.step.content === "Here I am again." && event.step.isEnd, from);
    expect(keptAt(id)).toEqual([
      ["user", "Alice", "Hello"],
      ["assistant", undefined, CUT_OFF],
      ["user", "Alice", "Hello?"],
      ["assistant", undefined, "Here I am again."],
    ]);
  });

  test("stops where someone else wrote in the chat meanwhile: nothing of it is added after theirs, and everyone is shown what was added", async () => {
    const model = scriptedModel(
      { tool: "list_resources", input: { kind: "dataset" } },
      "never said",
      "Here I am again."
    );
    _useChatModelForTests(() => model);
    const id = startChat();
    const hers = open(id, alice);
    const theirs = open(id, carol);
    await Promise.all([hers.next("snapshot"), theirs.next("snapshot")]);
    // Just before the first step of the answer is added, Bob adds a message of his own, as from another client of
    // the catalog: the step then comes too late.
    let appends = 0;
    catalog.before = request => {
      if (request.method !== "POST" || !request.path.endsWith("/messages") || ++appends !== 2) return;
      catalog.append(id, bob, [{ role: "user", content: "Sent from somewhere else" }]);
    };

    hers.say({ type: "prompt", content: "What data do I have?" });

    // Everyone is told why the answer stopped, and that the agent is free again.
    for (const each of [hers, theirs]) {
      expect((await each.next("error")).message).toBe(
        "Someone else wrote in this chat while the agent was answering, so the answer stops here. " +
          "Read what was added, and send your message again."
      );
      await each.next("chat", event => event.chat.state === "AVAILABLE" && event.chat.turnOf === undefined);
    }
    // The catalog holds her message and his: the step that came too late was not added, nor how the turn ended.
    expect(keptAt(id)).toEqual([
      ["user", "Alice", "What data do I have?"],
      ["user", "Bob", "Sent from somewhere else"],
    ]);
    // The model was asked once, and nobody was told a step that is not in the chat.
    expect(requestsTo(model)).toHaveLength(1);
    expect(stepsTold(hers.told).map(step => step.role)).toEqual(["user"]);
    // Everyone was told the chat anew, with what he added, which no page had shown: his message as he wrote it,
    // under his name, and that nothing answers it.
    for (const each of [hers, theirs]) {
      const anew = each.told.filter(event => event.type === "snapshot").at(-1)!;
      expect(each.told.filter(event => event.type === "snapshot")).toHaveLength(2);
      expect(anew.steps.map(step => [step.role, step.author?.name, step.content])).toEqual([
        ["user", "Alice", "What data do I have?"],
        ["user", "Bob", "Sent from somewhere else"],
        ["agent", undefined, CUT_OFF],
      ]);
    }

    // The chat goes on: her next message is answered after his, and the model reads both.
    catalog.before = () => {};
    const from = hers.told.length;
    hers.say({ type: "prompt", content: "And now?" });
    await hers.next("step", event => event.step.content === "never said" && event.step.isEnd, from);
    expect(requestsTo(model)[1]).toEqual([
      { user: "Alice: What data do I have?" },
      { user: "Bob: Sent from somewhere else" },
      { assistant: [CUT_OFF] },
      { user: "Alice: And now?" },
    ]);
  });
});
