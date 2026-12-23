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

// The agent in a workflow's chat: it edits the workflow in its room on the shared editing service, answers each
// person in their own name, asks them to choose, and executes on a unit of theirs. The model is scripted and every
// service is faked, so that what is tested is what the agent asks of them, and in whose name.

import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { MockLanguageModelV4 } from "ai/test";
import type { OperatorJsonSchema, OperatorSchema } from "../api/backend-api";
import { emptyWorkflow } from "../api/workflow-api";
import { env } from "../config/env";
import { StubCatalog } from "../testing/stub-catalog";
import { operation, read, result, testOperatorType, version, workflowOf } from "../testing/workflow.fixture";
import type { OperationNode, WorkflowContent } from "../types/workflow";
import { AgentState } from "../types/agent";
import type { ChatMessage } from "../chat/chat-store";
import type { RoomPresence } from "../api/room-api";
import { ConversationMovedOn, CUT_OFF, cutOffStep, type Conversation } from "./conversation";
import { TexeraAgent, type TurnOptions } from "./texera-agent";
import { WorkflowSystemMetadata } from "./util/workflow-system-metadata";

const WORKFLOW = 7;
/** The fetch that reaches the network, kept from before any test stands in for it. */
const reach = globalThis.fetch;
/** A token that names its user, as a unit is told who asks it to wait for an execution: only the payload is read. */
const tokenOf = (uid: number, name: string) =>
  `header.${Buffer.from(JSON.stringify({ userId: uid, sub: name })).toString("base64")}.signature`;
const alice: TurnOptions = {
  token: tokenOf(3, "Alice"),
  author: { uid: 3, name: "Alice", email: "alice@example.com", role: "REGULAR" },
};
const bob: TurnOptions = {
  token: tokenOf(4, "Bob"),
  author: { uid: 4, name: "Bob", email: "bob@example.com", role: "REGULAR" },
};

/** The cohort the scans load: version 1 of Alice's dataset 1, which a workflow names by these ids. */
const cohort = version("version-cohort", 1, 1);
/** A CSV scan, the `at`-th from the left. */
const scan = (id: string, at = 0): OperationNode =>
  operation(id, "CSVFileScan", { inputs: 0, position: { x: 80 + at * 320, y: 80 } });
/** A workflow of these scans, each loading the cohort's file, which is read into its file setting. */
const contentWith = (...ids: string[]): WorkflowContent =>
  workflowOf({
    operations: ids.map(scan),
    versions: [cohort],
    reads: ids.map(id => read(cohort.id, id, "setting:fileName", { file: "cohort.csv" })),
  });
const idsOf = (content: WorkflowContent) => content.operations.map(each => each.id);

/** What a scripted model does in a step: call a tool with this input, or say its last words. */
type Scripted = { tool: string; input: unknown } | string;
/** What a model answers a request with. */
type Generated = Awaited<ReturnType<MockLanguageModelV4["doGenerate"]>>;

/**
 * A model that calls the tools it is told to, one a step, and then says the last thing. A step written as a function
 * is written when the model takes it, as one that names what an earlier step added by the id the workflow gave it.
 */
function scripted(...steps: (Scripted | (() => Scripted))[]): MockLanguageModelV4 {
  let step = 0;
  const usage = {
    inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
    outputTokens: { total: 1, text: 1, reasoning: 0 },
  };
  return new MockLanguageModelV4({
    doGenerate: async (): Promise<Generated> => {
      const written = steps[Math.min(step++, steps.length - 1)];
      const next = typeof written === "function" ? written() : written;
      return typeof next === "string"
        ? {
            content: [{ type: "text", text: next }],
            finishReason: { unified: "stop", raw: undefined },
            usage,
            warnings: [],
          }
        : {
            content: [
              { type: "tool-call", toolCallId: `call-${step}`, toolName: next.tool, input: JSON.stringify(next.input) },
            ],
            finishReason: { unified: "tool-calls", raw: undefined },
            usage,
            warnings: [],
          };
    },
  });
}

/** A message of a request to the model, reduced to what these tests compare: one of these, by who says it. */
interface Said {
  system?: string;
  user?: string;
  assistant?: (string | { call: string; input: unknown })[];
  /** Each tool's result, as the model reads it. */
  tool?: { result: string; output: { type: string; value: unknown } }[];
}

/**
 * What the model was asked with, in each of its requests, reduced to what these tests compare: the system prompt,
 * each person's message, what the agent said and called, and each tool's result as the model reads it.
 */
function requestsTo(model: MockLanguageModelV4): Said[][] {
  return model.doGenerateCalls.map(call =>
    call.prompt.map((message): Said => {
      switch (message.role) {
        case "system":
          return { system: message.content };
        case "user":
          return { user: message.content.map(part => (part.type === "text" ? part.text : "")).join("") };
        case "assistant":
          return {
            assistant: message.content.map(part =>
              part.type === "tool-call"
                ? { call: part.toolName, input: part.input }
                : part.type === "text"
                  ? part.text
                  : part.type
            ),
          };
        case "tool":
          return {
            tool: message.content.flatMap(part =>
              part.type === "tool-result"
                ? [
                    {
                      result: part.toolName,
                      output: { type: part.output.type, value: "value" in part.output ? part.output.value : undefined },
                    },
                  ]
                : []
            ),
          };
      }
    })
  );
}

/** The words of the first tool result a message of a request holds, as the model reads them. */
const wordsIn = (said: Said | undefined) => String(said?.tool?.[0]?.output.value);

/**
 * A conversation kept outside the agent, as a chat's is in the chat store: what it was given, in order, each step's
 * messages together, and what the agent asked of it besides. One of the catalog's, named by `rid`, keeps each message
 * with its place, as the catalog does.
 */
function keptConversation(rid?: number): Conversation & {
  kept: ChatMessage[];
  appends: ChatMessage[][];
  workflows: number[];
  reads: number[];
} {
  const kept: ChatMessage[] = [];
  const appends: ChatMessage[][] = [];
  const workflows: number[] = [];
  const reads: number[] = [];
  return {
    ...(rid !== undefined && { rid }),
    kept,
    appends,
    workflows,
    reads,
    messages: async () => structuredClone(kept),
    append: async messages => {
      const added = structuredClone(messages).map((message, at) =>
        rid === undefined ? message : { ...message, seq: kept.length + at + 1 }
      );
      appends.push(added);
      kept.push(...added);
      return structuredClone(added);
    },
    setWorkflow: async workflowId => void workflows.push(workflowId),
    recordRead: async resourceId => void reads.push(resourceId),
  };
}

/** A request the agent made of a service, as these tests look at it. */
interface Asked {
  method: string;
  path: string;
  token: string;
  /** Its body, read as JSON. */
  body?: unknown;
  /** The conversation it names, where it names one. */
  conversation?: string;
}

/** What the agent asked the room to change: the workflow as it read it, and as it made it. */
interface AskedChange {
  base: WorkflowContent;
  content: WorkflowContent;
}

/** What the agent asks a unit to wait for: the execution of these operations. */
interface Waited {
  targetOperatorIds: string[];
}

const changesIn = (asked: Asked[]) =>
  asked.filter(each => each.path === `/rooms/${WORKFLOW}/changes`).map(each => each.body as AskedChange);
const presencesIn = (asked: Asked[]) =>
  asked.filter(each => each.path === `/rooms/${WORKFLOW}/presence`).map(each => each.body as RoomPresence | null);

/**
 * The services the agent asks, faked: the room, the computing units of each person, and the rest.
 *
 * @param refuse what the room answers each change with, where it refuses them: its status and its words
 */
function services({ refuse }: { refuse?: { status: number; error: string } } = {}) {
  const state = {
    room: contentWith("op1"),
    asked: [] as Asked[],
    /** The units each person's token lists. */
    units: { [alice.token]: [4], [bob.token]: [9] } as Record<string, number[]>,
    /** What a unit answers whoever waits for an execution of these operations. */
    execution: (() => ({ success: true, state: "Completed", operators: {} })) as (waited: Waited) => unknown,
    /** The models the File Service lists for anyone. */
    models: [] as unknown[],
    /** The workflow as the Dashboard Service was last asked to save it, which it then answers when it is read. */
    saved: undefined as WorkflowContent | undefined,
    /** How many versions the workflow has: the room saves each change it takes as one, before it answers. */
    versions: 0,
  };
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
  /** What each service answers, as the network would: fetch without what Bun's adds to it. */
  const answer = async (url: string | URL | Request, init: RequestInit = {}): Promise<Response> => {
    // The generated client of the Texera API asks with a request of its own. The versions of the chat's workflow,
    // which the agent asks for after each change the room took, are answered here, newest first; the catalog a test
    // stands up answers the rest.
    if (url instanceof Request) {
      const asked = new URL(url.url);
      if (asked.pathname !== `/api/v1/workflows/${WORKFLOW}/versions`) return reach(url);
      state.asked.push({
        method: url.method,
        path: asked.pathname,
        token: (url.headers.get("Authorization") ?? "").replace("Bearer ", ""),
      });
      const items = Array.from({ length: state.versions }, (_, at) => ({
        rid: WORKFLOW,
        vno: state.versions - at,
        creationTime: "2026-12-07T10:00:00Z",
      }));
      // The client reads a body as what its content type says it is.
      return new Response(JSON.stringify({ items }), { headers: { "Content-Type": "application/json" } });
    }
    const { pathname } = new URL(String(url));
    const headers = (init.headers ?? {}) as Record<string, string>;
    const token = (headers.Authorization ?? "").replace("Bearer ", "");
    const body: unknown = typeof init.body === "string" ? JSON.parse(init.body) : undefined;
    const conversation = headers["Texera-Conversation"];
    state.asked.push({
      method: init.method ?? "GET",
      path: pathname,
      token,
      body,
      ...(conversation && { conversation }),
    });
    if (pathname === `/rooms/${WORKFLOW}`) return json({ content: state.room, readonly: false });
    if (pathname === `/rooms/${WORKFLOW}/changes`) {
      if (refuse) return json({ error: refuse.error }, refuse.status);
      const { content } = body as AskedChange;
      // Someone added an operation of their own meanwhile: the room gives back both.
      state.room = {
        ...content,
        operations: [...content.operations, scan("theirs", content.operations.length)],
        results: [...content.results, result("theirs")],
      };
      state.versions++;
      return json({ content: state.room });
    }
    if (pathname === `/rooms/${WORKFLOW}/presence`) return json({});
    if (pathname === "/api/computing-unit") {
      return json(
        (state.units[token] ?? []).map(cuid => ({
          computingUnit: { cuid, name: `Unit ${cuid}`, type: "local", resource: "{}" },
          status: "Running",
          isOwner: true,
        }))
      );
    }
    if (pathname === "/api/warehouse/status") return json({ enabled: false, warehouses: [] });
    if (pathname === "/api/model/list") return json(state.models);
    if (/^\/api\/model\/\d+\/version\/list$/.test(pathname)) return json([]);
    // An execution: the Dashboard service makes and starts it, and its unit is then asked to wait for it.
    if (pathname === "/api/executions") return json({ eid: 21 }, 201);
    if (pathname === "/api/execution/21/wait") return json(state.execution(body as Waited));
    // A workflow the agent starts, which the room then holds.
    if (pathname === "/api/workflow/create") {
      const { name } = body as { name: string };
      return json({ workflow: { wid: WORKFLOW, name, content: JSON.stringify(state.room) } });
    }
    // Where workflows are not edited in rooms, the agent saves the workflow and reads it from the Dashboard Service.
    if (pathname === "/api/workflow/persist") {
      const saved = body as { name: string; content: string };
      state.saved = JSON.parse(saved.content) as WorkflowContent;
      return json({ wid: WORKFLOW, name: saved.name, content: saved.content });
    }
    if (pathname === `/api/workflow/${WORKFLOW}` && state.saved) {
      return json({ wid: WORKFLOW, name: "Screening", content: JSON.stringify(state.saved) });
    }
    // Compiling, and anything else: the agent goes on without.
    return new Response("not here", { status: 404 });
  };
  spy = spyOn(globalThis, "fetch").mockImplementation(answer as typeof fetch);
  return state;
}

/** Where the operator types the agent knows are kept: each test of a describe that sets them has its own. */
const metadataSlot = WorkflowSystemMetadata as unknown as { instance: WorkflowSystemMetadata | null };

/** Has the agents of each test of the describe it is called in know these operator types, and these only. */
function knowingTypes(...types: OperatorSchema[]): void {
  let saved: WorkflowSystemMetadata | null = null;
  beforeEach(() => {
    saved = metadataSlot.instance;
    metadataSlot.instance = new WorkflowSystemMetadata();
    metadataSlot.instance.loadFromMetadata({ operators: types, groups: [] });
  });
  afterEach(() => {
    metadataSlot.instance = saved;
  });
}

/** The settings of an operator type: these, each of this JSON type, and the ones it requires. */
const settingsOf = (properties: Record<string, string>, required: string[] = []): OperatorJsonSchema => ({
  type: "object",
  properties: Object.fromEntries(Object.entries(properties).map(([name, type]) => [name, { type }])),
  required,
});
/** A CSV scan: it reads nothing, and loads the file of a version that is read into its file setting. */
const csvScanType = testOperatorType("CSVFileScan", 0, settingsOf({ fileName: "string" }, ["fileName"]));

let spy: ReturnType<typeof spyOn> | undefined;
const settings = env as { SHARED_EDITING_ENDPOINT?: string; AGENT_EXTERNAL_RESOURCES: boolean };
let endpoint: string | undefined;
const agents: TexeraAgent[] = [];

/** An agent in a chat, of the workflow or, with `workflow` false, of a chat started with no workflow. */
function chatAgent(
  model: MockLanguageModelV4,
  { workflow = true, conversation }: { workflow?: boolean; conversation?: Conversation } = {}
) {
  const modelsFor: string[] = [];
  const agent = new TexeraAgent({
    model,
    modelType: "test-model",
    agentId: "chat-1",
    agentName: "Texera Agent",
    systemPrompt: "SYS",
    userToken: "creator-token",
    modelFor: token => {
      modelsFor.push(token);
      return model;
    },
    conversational: true,
    ...(conversation && { conversation }),
  });
  agent.setDelegateConfig({ userToken: "creator-token", ...(workflow && { workflowId: WORKFLOW }) });
  agents.push(agent);
  return { agent, modelsFor };
}

/** Lets what the agent does without waiting for it, as showing itself in the room, be done. */
const settled = () => new Promise(resolve => setTimeout(resolve, 20));

beforeEach(() => {
  endpoint = settings.SHARED_EDITING_ENDPOINT;
  settings.SHARED_EDITING_ENDPOINT = "http://rooms.test:1235";
});
afterEach(async () => {
  await settled();
  for (const agent of agents.splice(0)) agent.destroy();
  settings.SHARED_EDITING_ENDPOINT = endpoint;
  spy?.mockRestore();
});

describe("an agent that edits in the workflow's room", () => {
  /** What deleting op1 changed: the scan, its result, and the version only it read. */
  const deleted =
    "Changed the workflow:\n- op1: deleted, with 1 result\n" +
    "- version-cohort (version 1 of resource 1): taken off the workflow, as nothing reads it now";

  test("reads the room before each step, makes its change in the room, and never saves the workflow itself", async () => {
    const state = services();
    const { agent } = chatAgent(scripted({ tool: "edit_workflow", input: { delete: ["op1"] } }, "Removed it."));

    const result = await agent.sendMessage("Remove the scan", "chat", alice);
    await settled();

    expect(result.response).toBe("Removed it.");
    const changes = changesIn(state.asked);
    expect(changes).toHaveLength(1);
    // What it started from, and what it made of it: the room makes only the difference.
    expect(changes[0].base).toEqual(contentWith("op1"));
    expect(changes[0].content).toEqual(emptyWorkflow());
    expect(state.asked.find(each => each.path.endsWith("/changes"))!.token).toBe(alice.token);
    // What the room holds then is the agent's workflow, with what someone else added meanwhile.
    expect(idsOf(agent.getWorkflowState().getWorkflowContent())).toEqual(["theirs"]);
    // The room was read at the start of the turn and before each of the two steps.
    expect(state.asked.filter(each => each.method === "GET" && each.path === `/rooms/${WORKFLOW}`)).toHaveLength(3);
    expect(state.asked.some(each => each.path.includes("/workflow/persist"))).toBe(false);
  });

  test("says which version of the workflow a change was saved as: the newest the catalog lists once the room took it", async () => {
    const state = services();
    // The workflow had two versions before the agent changed it.
    state.versions = 2;
    const model = scripted({ tool: "edit_workflow", input: { delete: ["op1"] } }, "Removed it.");
    const { agent } = chatAgent(model);

    await agent.sendMessage("Remove the scan", "chat", alice);

    // The chat is told the version with the call's result, to show the workflow as that step left it, and the
    // operations the batch wrote: none, as it only deleted.
    expect(agent.getAllSteps()[1].toolResults).toEqual([
      {
        toolCallId: "call-1",
        output: { text: deleted, operations: [], workflow: { id: WORKFLOW, version: 3 } },
        isError: false,
      },
    ]);
    // The model reads the words alone.
    expect(requestsTo(model)[1].at(-1)).toEqual({
      tool: [{ result: "edit_workflow", output: { type: "text", value: deleted } }],
    });
    // The versions are asked for after the room took the change, as the person the agent answers.
    const order = state.asked.map(each => each.path).filter(path => /\/(changes|versions)$/.test(path));
    expect(order).toEqual([`/rooms/${WORKFLOW}/changes`, `/api/v1/workflows/${WORKFLOW}/versions`]);
    expect(state.asked.find(each => each.path.endsWith("/versions"))!.token).toBe(alice.token);
  });

  test("names no version where the catalog lists none, and the change stands", async () => {
    const state = services();
    const { agent } = chatAgent(scripted({ tool: "edit_workflow", input: { delete: ["op1"] } }, "Removed it."));
    // The catalog lists no version of the workflow, whatever the room saved.
    const counted = Object.getOwnPropertyDescriptor(state, "versions")!;
    Object.defineProperty(state, "versions", { get: () => 0, set: () => {} });

    await agent.sendMessage("Remove the scan", "chat", alice);
    Object.defineProperty(state, "versions", counted);

    expect(agent.getAllSteps()[1].toolResults).toEqual([
      { toolCallId: "call-1", output: { text: deleted, operations: [] }, isError: false },
    ]);
    expect(idsOf(state.room)).toEqual(["theirs"]);
  });

  test("shows itself among the people in the room while it works, on what it changed, and leaves when it is done", async () => {
    const state = services();
    const { agent } = chatAgent(
      scripted({ tool: "edit_workflow", input: { delete: ["ghost"] } }, "Nothing to remove.")
    );

    await agent.sendMessage("Remove it", "chat", alice);
    await settled();

    const shown = presencesIn(state.asked);
    expect(shown.at(0)).toEqual({ name: "Texera Agent", selection: [] });
    expect(shown.at(-1)).toBeNull();
  });

  test("shows the people in the room the operation it changed, with its pointer on it", async () => {
    const state = services();
    const { agent } = chatAgent(
      scripted({ tool: "edit_workflow", input: { operations: [{ id: "op1", name: "Load cohort" }] } }, "Named it.")
    );

    await agent.sendMessage("Name the scan", "chat", alice);
    await settled();

    // On the operation's mark, where op1 is on the canvas.
    expect(presencesIn(state.asked)).toContainEqual({
      name: "Texera Agent",
      selection: ["op1"],
      pointer: { x: 96, y: 96 },
    });
  });

  test("undoes a change the room refuses, and tells the model so in place of the tool's word", async () => {
    services({ refuse: { status: 403, error: "This user may only look at the workflow." } });
    const model = scripted({ tool: "edit_workflow", input: { delete: ["op1"] } }, "I could not.");
    const { agent } = chatAgent(model);

    await agent.sendMessage("Remove the scan", "chat", alice);

    const [, tried] = agent.getAllSteps();
    // The refusal is the call's result: the model reads it where it would have read that the operation was deleted.
    const refused =
      "[ERROR] The workflow was not changed: The shared editing service answered 403: " +
      "This user may only look at the workflow.";
    expect(requestsTo(model)[1].at(-1)).toEqual({
      tool: [{ result: "edit_workflow", output: { type: "text", value: refused } }],
    });
    expect(tried.toolResults).toEqual([{ toolCallId: "call-1", output: refused, isError: true }]);
    expect(idsOf(agent.getWorkflowState().getWorkflowContent())).toEqual(["op1"]);
  });

  test("tells the model the rule a change the room refused breaks, holds the room's workflow again, and the turn goes on", async () => {
    // Someone else's change, which the agent had not read, and the agent's would close a cycle together.
    const rule = "That would close a cycle: Load cohort → First row.";
    const state = services({ refuse: { status: 409, error: rule } });
    const model = scripted(
      { tool: "edit_workflow", input: { operations: [{ id: "op1", name: "Load cohort" }] } },
      "Someone changed the workflow meanwhile, and naming the scan would now close a cycle."
    );
    const { agent } = chatAgent(model);

    const answered = await agent.sendMessage("Name the scan", "chat", alice);

    // The room's words are the call's result: an error, which the model reads in place of the change.
    const refused =
      "[ERROR] The workflow was not changed: the change breaks a rule of the workflow. " +
      `${rule} Fix the batch, send it again, and tell the person if what they asked cannot be built that way.`;
    const [, tried, said] = agent.getAllSteps();
    expect(tried.toolResults).toEqual([{ toolCallId: "call-1", output: refused, isError: true }]);
    expect(requestsTo(model)[1].at(-1)).toEqual({
      tool: [{ result: "edit_workflow", output: { type: "text", value: refused } }],
    });
    // The agent holds the workflow as the room held it when it read it, without the change the room refused.
    expect(tried.afterWorkflowContent).toEqual(contentWith("op1"));
    expect(agent.getWorkflowState().getWorkflowContent()).toEqual(contentWith("op1"));
    // It does not try the change again by itself: the room was asked once.
    expect(changesIn(state.asked)).toHaveLength(1);
    // The turn went on: the model read the refusal, and answered.
    expect(requestsTo(model)).toHaveLength(2);
    expect(said.content).toBe("Someone changed the workflow meanwhile, and naming the scan would now close a cycle.");
    expect(answered).toMatchObject({
      response: "Someone changed the workflow meanwhile, and naming the scan would now close a cycle.",
      stopped: false,
    });
    expect(answered.error).toBeUndefined();
  });
});

describe("an agent in a chat that starts with no workflow", () => {
  test("changes nothing before it starts one, then makes it as the person and builds it in its room", async () => {
    const state = services();
    const model = scripted(
      { tool: "edit_workflow", input: { delete: ["op1"] } },
      { tool: "start_workflow", input: { name: "Screening" } },
      { tool: "edit_workflow", input: { delete: ["op1"] } },
      "Built it."
    );
    const { agent } = chatAgent(model, { workflow: false });

    const result = await agent.sendMessage("Build it", "chat", alice);
    await settled();

    expect(result.response).toBe("Built it.");
    const [refused, started, removed] = agent.getAllSteps().slice(1, 4);
    expect(refused.toolResults?.[0]).toMatchObject({
      output: expect.stringContaining("no workflow yet"),
      isError: true,
    });
    // Nothing tells the model beforehand that the chat has no workflow: its first request holds the person's
    // message alone. It learns so from the tool's answer, which its next request holds as that call's result.
    const [first, second, third] = requestsTo(model);
    expect(first).toEqual([{ system: "SYS" }, { user: "Alice: Build it" }]);
    expect(second.at(-1)).toEqual({
      tool: [
        {
          result: "edit_workflow",
          output: {
            type: "text",
            value:
              "[ERROR] This chat has no workflow yet. Call start_workflow with a short name for it first, then write its operations.",
          },
        },
      ],
    });
    // That the workflow was started is told the same way, in words, without what the chat draws from.
    expect(third.at(-1)).toEqual({
      tool: [
        {
          result: "start_workflow",
          output: {
            type: "text",
            value: `Started the workflow Screening (id ${WORKFLOW}). It is empty: add its operations.`,
          },
        },
      ],
    });
    expect(started.toolResults?.[0]).toMatchObject({
      isError: false,
      output: { workflow: { id: WORKFLOW, name: "Screening" } },
    });
    expect(removed.toolResults?.[0]?.isError).toBe(false);
    // The workflow is made in the name of the person the agent answers, and is the agent's from then on.
    const made = state.asked.filter(each => each.path === "/api/workflow/create");
    expect(made).toMatchObject([{ method: "POST", token: alice.token, body: { name: "Screening" } }]);
    // It is made empty, in the shape a room holds a workflow in.
    expect(JSON.parse((made[0].body as { content: string }).content)).toEqual(emptyWorkflow());
    expect(agent.getDelegateConfig()).toMatchObject({ workflowId: WORKFLOW, workflowName: "Screening" });
    // What it changes after starting the workflow is made in that workflow's room, and nothing before.
    const changes = changesIn(state.asked);
    expect(changes).toHaveLength(1);
    expect(changes[0].content.operations).toEqual([]);
  });
});

describe("an agent that several people talk to", () => {
  test("answers each in their own name: with their token, as the model's key too, and says whose the message is", async () => {
    const state = services();
    const model = scripted("Hello.");
    const conversation = keptConversation();
    const { agent, modelsFor } = chatAgent(model, { conversation });
    const picked = [
      {
        kind: "model" as const,
        id: 1,
        name: "Onset-risk",
        ownerEmail: "alice@example.com",
        version: "v1 - fitted",
        vno: 1,
      },
      { kind: "dataset" as const, id: 2, name: "Cohort", ownerEmail: "bob@example.com" },
    ];

    await agent.sendMessage("Apply this model", "chat", { ...bob, references: picked });

    expect(modelsFor).toEqual([bob.token]);
    expect(agent.getDelegateConfig()).toMatchObject({ userToken: bob.token, userInfo: bob.author });
    expect(new Set(state.asked.filter(each => each.path.startsWith("/rooms/")).map(each => each.token))).toEqual(
      new Set([bob.token])
    );
    expect(agent.getAllSteps()[0]).toMatchObject({ role: "user", author: bob.author, references: picked });
    // The model reads the message under its writer's name, with what he picked to go with it: each by its rid, and
    // the newest version of the model by its vno, which a workflow reads it by. No path names either.
    expect(requestsTo(model)[0]).toEqual([
      { system: "SYS" },
      {
        user:
          "Bob: Apply this model\n\n" +
          "Picked to go with this message:\n" +
          '- model Onset-risk (rid 1, owner: alice@example.com), newest version: vno 1 "v1 - fitted"\n' +
          "- dataset Cohort (rid 2, owner: bob@example.com)",
      },
    ]);
    // What is kept is the message as he wrote it, which is what the chat shows, with who sent it and what he picked:
    // the model's reading of it is made from these.
    expect(conversation.kept[0]).toEqual({
      message: { role: "user", content: "Apply this model" },
      sender: { uid: 4, name: "Bob" },
      shown: { references: picked },
      sentAt: expect.any(Number),
      step: expect.any(String),
      turn: expect.any(String),
    });
    // What he picked is what the conversation read, as far as the conversation keeps that.
    expect(conversation.reads).toEqual([1, 2]);
    expect(conversation.kept[1]).toMatchObject({ message: { role: "assistant" } });
    expect(conversation.kept[1].sender).toBeUndefined();
  });

  test("reads a message about an operation as about that operation of the chat's workflow, and records no read of it", async () => {
    services();
    const model = scripted("I will change it.");
    const conversation = keptConversation();
    const { agent } = chatAgent(model, { conversation });
    const densities = {
      kind: "operator" as const,
      workflowId: WORKFLOW,
      operatorId: "op6",
      name: "Calculate densities",
      operatorType: "PythonUDFV2",
    };
    const cohort = { kind: "dataset" as const, id: 2, name: "Cohort", ownerEmail: "bob@example.com" };
    const picked = [densities, cohort];

    await agent.sendMessage("Also give the density of both sides together.", "chat", { ...bob, references: picked });

    // By its name and its id, as an operation of the workflow the chat builds, before what else he picked.
    expect(requestsTo(model)[0]).toEqual([
      { system: "SYS" },
      {
        user:
          "Bob: Also give the density of both sides together.\n\n" +
          'This message is about the operation "Calculate densities" (id op6, type PythonUDFV2) of this chat\'s workflow.' +
          "\n\nPicked to go with this message:\n- dataset Cohort (rid 2, owner: bob@example.com)",
      },
    ]);
    // Kept with his words, as what he picked is, so that the chat shows it again.
    expect(agent.getAllSteps()[0]).toMatchObject({ role: "user", references: picked });
    expect(conversation.kept[0]).toMatchObject({
      message: { role: "user", content: "Also give the density of both sides together." },
      shown: { references: picked },
    });
    // The dataset is what the conversation read. The operation is part of the chat's own workflow.
    expect(conversation.reads).toEqual([2]);
  });

  test("has each request begin with the one before it, across steps and turns, whoever writes and whatever the room holds", async () => {
    const state = services();
    const model = scripted(
      { tool: "get_workflow", input: {} },
      { tool: "edit_workflow", input: { delete: ["op1"] } },
      "Removed it.",
      { tool: "get_workflow", input: {} },
      "It holds one operation now."
    );
    const conversation = keptConversation();
    const { agent } = chatAgent(model, { conversation });

    await agent.sendMessage("Remove the scan", "chat", alice);
    // Someone changes the workflow in its room between the two turns.
    state.room = contentWith("op9");
    await agent.sendMessage("What is in it now?", "chat", bob);

    const requests = requestsTo(model);
    expect(requests).toHaveLength(5);
    // Nothing that was sent is changed or left out: a provider's cache of one request serves the next.
    for (let at = 1; at < requests.length; at++) {
      expect(requests[at].slice(0, requests[at - 1].length)).toEqual(requests[at - 1]);
    }
    // The first holds the person's message alone, though the workflow has an operation: nothing describes the
    // workflow, the chat or what holds now unless the model asks a tool.
    expect(requests[0]).toEqual([{ system: "SYS" }, { user: "Alice: Remove the scan" }]);
    // The model can tell who is speaking: each message is under its writer's name.
    expect(requests[4].filter(each => each.user !== undefined).map(each => each.user)).toEqual([
      "Alice: Remove the scan",
      "Bob: What is in it now?",
    ]);
    // What the room holds reaches the model as the answer of the tool it asked, each time as the room is then.
    const listings = requests[4]
      .flatMap(each => each.tool ?? [])
      .filter(each => each.result === "get_workflow")
      .map(each => String(each.output.value).split("\n"));
    expect(listings.map(lines => lines.filter(line => line.startsWith("### Operation ")))).toEqual([
      ["### Operation `op1` (CSVFileScan)"],
      ["### Operation `op9` (CSVFileScan)"],
    ]);
    // Each listing starts with which workflow it is, by the id it is shared by.
    expect(listings.map(lines => lines[0])).toEqual([
      `Workflow (id ${WORKFLOW}), which this chat builds.`,
      `Workflow (id ${WORKFLOW}), which this chat builds.`,
    ]);
    // A step's messages are kept together: the person's message, then each step of the answer.
    expect(conversation.appends.map(step => step.map(each => each.message.role))).toEqual([
      ["user"],
      ["assistant", "tool"],
      ["assistant", "tool"],
      ["assistant"],
      ["user"],
      ["assistant", "tool"],
      ["assistant"],
    ]);

    // What is kept is the list the model reads, and who sent each message is kept with it.
    expect(conversation.kept.map(each => each.message.role)).toEqual([
      "user",
      "assistant",
      "tool",
      "assistant",
      "tool",
      "assistant",
      "user",
      "assistant",
      "tool",
      "assistant",
    ]);
    expect(conversation.kept.filter(each => each.message.role === "user").map(each => each.sender)).toEqual([
      { uid: 3, name: "Alice" },
      { uid: 4, name: "Bob" },
    ]);
    expect(
      conversation.kept.filter(each => each.message.role !== "user").every(each => each.sender === undefined)
    ).toBe(true);
    // A person's message and every step of the answer to it are one turn.
    expect(new Set(conversation.kept.slice(0, 6).map(each => each.turn)).size).toBe(1);
    expect(new Set(conversation.kept.map(each => each.turn)).size).toBe(2);
  });

  test("ends its answer on a question: asking is not run, and the person's choice is their next message", async () => {
    services();
    const question = { question: "Where should this run?", options: [{ label: "Unit 4" }, { label: "A new unit" }] };
    const model = scripted({ tool: "ask_user", input: question }, "On unit 4, then.");
    const { agent } = chatAgent(model);

    const result = await agent.sendMessage("Run it", "chat", alice);

    const steps = agent.getAllSteps();
    expect(steps).toHaveLength(2);
    expect(steps[1]).toMatchObject({
      isEnd: true,
      toolCalls: [{ toolName: "ask_user", input: question }],
      toolResults: [],
    });
    expect(result.response).toBe("");
    // The model was asked once: the question ended its answer.
    expect(requestsTo(model)).toHaveLength(1);

    // What the person picks is their next message. The model then reads its question as asked, with its choices,
    // not as a call that failed, and the choice after it.
    await agent.sendMessage("Unit 4", "chat", alice);

    expect(requestsTo(model)[1]).toEqual([
      { system: "SYS" },
      { user: "Alice: Run it" },
      { assistant: [{ call: "ask_user", input: question }] },
      {
        tool: [
          {
            result: "ask_user",
            output: { type: "text", value: "The person was asked. Their answer is their next message." },
          },
        ],
      },
      { user: "Alice: Unit 4" },
    ]);
  });

  test("executes nothing before a computing unit is chosen, and says what to do about it", async () => {
    const state = services();
    const model = scripted({ tool: "execute_workflow", input: { result: "op1" } }, "I need a unit.");
    const { agent } = chatAgent(model);

    await agent.sendMessage("Run it", "chat", alice);

    expect(agent.getAllSteps()[1].toolResults?.[0]).toMatchObject({
      output: expect.stringContaining("No computing unit is chosen"),
      isError: true,
    });
    expect(state.asked.some(each => each.path === "/api/executions")).toBe(false);
    // Nothing else says that no unit is chosen: the model's next request holds the tool's answer, which says so
    // and what to do about it, and nothing besides the conversation.
    expect(requestsTo(model)[1]).toEqual([
      { system: "SYS" },
      { user: "Alice: Run it" },
      { assistant: [{ call: "execute_workflow", input: { result: "op1" } }] },
      {
        tool: [
          {
            result: "execute_workflow",
            output: {
              type: "text",
              value:
                "[ERROR] No computing unit is chosen for this chat's executions. Call list_computing_units, then " +
                "choose one with use_computing_unit, or make one with create_computing_unit.",
            },
          },
        ],
      },
    ]);
  });

  test("executes for each person on a unit of theirs: one person's choice is not another's", async () => {
    services();
    const { agent } = chatAgent(
      scripted({ tool: "use_computing_unit", input: { computingUnitId: 4 } }, "Chosen.", "Hello.", "Hello again.")
    );

    await agent.sendMessage("Use my unit", "chat", alice);
    expect(agent.getDelegateConfig()?.computingUnitId).toBe(4);

    // Bob may not execute on Alice's unit: his turn starts with none chosen.
    await agent.sendMessage("And for me?", "chat", bob);
    expect(agent.getDelegateConfig()?.computingUnitId).toBeUndefined();

    // Her next turn is on her unit again.
    await agent.sendMessage("Again", "chat", alice);
    expect(agent.getDelegateConfig()?.computingUnitId).toBe(4);
  });

  test("goes on, on a unit that is shared with the next person too", async () => {
    const state = services();
    state.units[bob.token] = [4, 9];
    const { agent } = chatAgent(
      scripted({ tool: "use_computing_unit", input: { computingUnitId: 4 } }, "Chosen.", "Hello.")
    );

    await agent.sendMessage("Use my unit", "chat", alice);
    await agent.sendMessage("And for me?", "chat", bob);

    expect(agent.getDelegateConfig()?.computingUnitId).toBe(4);
  });

  test("is there for the next message when a turn fails before its model is asked", async () => {
    services();
    const model = scripted("Hello.");
    let fails = true;
    const agent = new TexeraAgent({
      model,
      modelType: "test-model",
      agentId: "chat-2",
      agentName: "Texera Agent",
      systemPrompt: "SYS",
      userToken: "creator-token",
      modelFor: () => {
        if (fails) throw new Error("no model for this key");
        return model;
      },
      conversational: true,
    });
    agent.setDelegateConfig({ userToken: "creator-token", workflowId: WORKFLOW });
    agents.push(agent);

    const failed = await agent.sendMessage("Hi", "chat", alice);
    expect(failed.error).toBe("no model for this key");
    expect(agent.getState()).toBe(AgentState.AVAILABLE);

    fails = false;
    expect((await agent.sendMessage("Hi again", "chat", alice)).response).toBe("Hello.");
  });
});

describe("an agent that executes what it changes, in the call that changes it", () => {
  knowingTypes(csvScanType, testOperatorType("Limit", 1, settingsOf({ limit: "integer" }, ["limit"])));

  /** The batch that adds a Limit, op2 in the batch, which reads op1's result. */
  const addLimit = {
    tool: "edit_workflow",
    input: {
      operations: [
        {
          id: "op2",
          operatorType: "Limit",
          name: "First row",
          settings: { limit: 1 },
          reads: { "input-0": [{ result: "op1" }] },
        },
      ],
    },
  };
  /** The id the workflow gave the Limit the batch added. */
  const limitIn = (agent: TexeraAgent) => idsOf(agent.getWorkflowState().getWorkflowContent())[1];
  const added = (limit: string) =>
    `Changed the workflow:\n- op2 (Limit): added as ${limit}, makes ${limit}:output-0\n  input-0 reads op1:output-0`;
  /** What a unit answers of an operation it executed that made these rows. */
  const made = (rows: Record<string, unknown>[], read: number) => ({
    state: "Completed",
    inputTuples: read,
    outputTuples: rows.length,
    resultMode: "table",
    totalRowCount: rows.length,
    result: rows,
  });
  /** What the unit answers whoever waits for an execution up to the Limit: the scan's three rows, and its first. */
  const oneRow = ({ targetOperatorIds }: Waited) => ({
    success: true,
    state: "Completed",
    operators: Object.fromEntries(
      targetOperatorIds.map(id => [id, id === "op1" ? made([{ z: 9 }, { z: 8 }, { z: 7 }], 0) : made([{ z: 9 }], 3)])
    ),
  });

  test("makes the change in the room first, then executes, and the call's result ends with the execution's", async () => {
    const state = services();
    state.execution = oneRow;
    const model = scripted({ tool: "use_computing_unit", input: { computingUnitId: 4 } }, addLimit, "It has one row.");
    const { agent } = chatAgent(model);

    await agent.sendMessage("Take the first row", "chat", alice);
    await settled();

    const limit = limitIn(agent);
    expect(limit).toMatch(/^Limit-operator-[0-9a-f-]{36}$/);
    // The people in the room see the operation before its execution starts, and it is executed once, in the call:
    // what the room holds, up to the Limit's result.
    const did = state.asked.filter(each => each.method === "POST").map(each => each.path);
    expect(did).toEqual([`/rooms/${WORKFLOW}/changes`, "/api/executions", "/api/execution/21/wait"]);
    expect(idsOf(changesIn(state.asked)[0].content)).toEqual(["op1", limit]);
    const executed = state.asked.find(each => each.path === "/api/executions")!.body;
    expect(executed).toMatchObject({ wid: WORKFLOW, target: `${limit}:output-0` });
    // The execution's result is in the call's result, so that it stays in the conversation. The chat is told the
    // operation the batch wrote, the version the change was saved as and the execution beside the words, which are
    // all the model reads.
    const result =
      `${added(limit)}\n\nExecuted 2 operations, up to ${limit}:output-0:\n- op1: 3 rows, 1 column (z)\n` +
      `- ${limit} (First row): 1 row, 1 column (z)\n\nRecords of ${limit}:\n\tz\n0\t9`;
    expect(agent.getAllSteps()[2].toolResults).toEqual([
      {
        toolCallId: "call-2",
        output: { text: result, operations: [limit], workflow: { id: WORKFLOW, version: 1 }, execution: { id: 21 } },
        isError: false,
      },
    ]);
    expect(requestsTo(model)[2].at(-1)).toEqual({
      tool: [{ result: "edit_workflow", output: { type: "text", value: result } }],
    });
    // The agent shows the people in the room the operation it added.
    expect(presencesIn(state.asked).map(each => each?.selection)).toContainEqual([limit]);
  });

  test("makes the change and executes nothing while no computing unit is chosen, and the call's result says so", async () => {
    const state = services();
    const model = scripted(addLimit, "I need a unit.");
    const { agent } = chatAgent(model);

    await agent.sendMessage("Take the first row", "chat", alice);

    const limit = limitIn(agent);
    expect(changesIn(state.asked)).toHaveLength(1);
    expect(state.asked.some(each => each.path === "/api/executions")).toBe(false);
    expect(agent.getAllSteps()[1].toolResults).toEqual([
      {
        toolCallId: "call-1",
        output: {
          text:
            `${added(limit)}\n\n` +
            "Not executed. No computing unit is chosen for this chat's executions. Call list_computing_units, then " +
            "choose one with use_computing_unit, or make one with create_computing_unit.",
          operations: [limit],
          workflow: { id: WORKFLOW, version: 1 },
        },
        isError: false,
      },
    ]);
  });

  test("executes nothing when the room refuses the change, which is undone", async () => {
    const state = services({ refuse: { status: 403, error: "This user may only look at the workflow." } });
    const model = scripted({ tool: "use_computing_unit", input: { computingUnitId: 4 } }, addLimit, "I could not.");
    const { agent } = chatAgent(model);

    await agent.sendMessage("Take the first row", "chat", alice);

    expect(state.asked.some(each => each.path === "/api/executions")).toBe(false);
    expect(agent.getAllSteps()[2].toolResults?.[0]).toMatchObject({
      output: expect.stringContaining("[ERROR] The workflow was not changed:"),
      isError: true,
    });
    expect(agent.getWorkflowState().getWorkflowContent()).toEqual(contentWith("op1"));
  });

  test("executes nothing when the room refuses the change for a rule it breaks", async () => {
    const state = services({ refuse: { status: 409, error: "That would close a cycle: First row → Load cohort." } });
    const model = scripted({ tool: "use_computing_unit", input: { computingUnitId: 4 } }, addLimit, "I could not.");
    const { agent } = chatAgent(model);

    await agent.sendMessage("Take the first row", "chat", alice);

    expect(state.asked.some(each => each.path === "/api/executions")).toBe(false);
    expect(agent.getAllSteps()[2].toolResults?.[0]).toMatchObject({
      output: expect.stringContaining("That would close a cycle: First row → Load cohort."),
      isError: true,
    });
    expect(agent.getWorkflowState().getWorkflowContent()).toEqual(contentWith("op1"));
  });
});

describe("the tools of an agent in a chat", () => {
  test("are these, each named in snake_case, and the same in every request", async () => {
    services();
    const model = scripted({ tool: "get_workflow", input: {} }, "Done.", "Done again.");
    const { agent } = chatAgent(model, { workflow: false });

    await agent.sendMessage("Hello", "chat", alice);
    await agent.startWorkflow("Screening");
    await agent.sendMessage("And now?", "chat", bob);

    const given = model.doGenerateCalls.map(call => (call.tools ?? []).map(tool => tool.name));
    expect(given[0]).toEqual([
      // The loop's own.
      "load_skill",
      // The workflow: reading it, the operator types, changing it, executing it.
      "get_workflow",
      "get_operator_result",
      "list_operator_types",
      "get_operator_schema",
      "edit_workflow",
      "execute_workflow",
      // The person's datasets and models.
      "list_resources",
      "describe_resource",
      "read_file",
      "keep_as_dataset",
      // The chat's workflow, and where it is executed.
      "start_workflow",
      "list_computing_units",
      "use_computing_unit",
      "create_computing_unit",
      // The loop's own, again: the question that ends an answer.
      "ask_user",
    ]);
    expect(given[0].every(name => /^[a-z]+(_[a-z]+)*$/.test(name))).toBe(true);
    // Whether or not the chat has a workflow, and whoever it answers: what the model is given does not change, so
    // that what a provider kept of one request serves the next.
    expect(given[1]).toEqual(given[0]);
    expect(given[2]).toEqual(given[0]);
  });
});

describe("what an agent in a chat reads of the tools it calls", () => {
  test("is told that the chat has no workflow when it reads one, without that being a failure", async () => {
    services();
    const model = scripted(
      { tool: "get_workflow", input: {} },
      { tool: "get_operator_result", input: { operatorId: "op1" } },
      "There is nothing yet."
    );
    const { agent } = chatAgent(model, { workflow: false });

    await agent.sendMessage("What have we built?", "chat", alice);

    const said =
      "This chat has no workflow yet, so there is nothing to read. Start one with start_workflow when the person " +
      "asks you to build something.";
    const [, read, readResult] = agent.getAllSteps();
    expect(read.toolResults).toEqual([{ toolCallId: "call-1", output: said, isError: false }]);
    expect(readResult.toolResults).toEqual([{ toolCallId: "call-2", output: said, isError: false }]);
  });

  test("reads the words of a result that also holds what the chat draws from, which the chat keeps", async () => {
    const state = services();
    const model = scripted({ tool: "list_resources", input: { kind: "model" } }, "One model fits.");
    const conversation = keptConversation();
    const { agent } = chatAgent(model, { conversation });
    state.models = [
      {
        model: { mid: 26, name: "Onset-risk", description: "Who develops diabetes" },
        ownerEmail: "alice@example.com",
      },
    ];

    await agent.sendMessage("Which models are there?", "chat", alice);

    const words =
      "1 model:\n- Onset-risk (rid 26, owner: alice@example.com)\n  Who develops diabetes\n  no version yet\n" +
      "  link: /models/26";
    const card = {
      kind: "model",
      id: 26,
      name: "Onset-risk",
      ownerEmail: "alice@example.com",
      description: "Who develops diabetes",
    };
    // The model reads the words, and not the cards' data.
    expect(requestsTo(model)[1].at(-1)).toEqual({
      tool: [{ result: "list_resources", output: { type: "text", value: words } }],
    });
    // The chat is told the result whole, to draw the cards from, and it is kept beside the message the model reads.
    expect(agent.getAllSteps()[1].toolResults).toEqual([
      { toolCallId: "call-1", output: { text: words, resources: [card] }, isError: false },
    ]);
    const results = conversation.kept.find(each => each.message.role === "tool")!;
    expect(results.shown).toEqual({ outputs: { "call-1": { text: words, resources: [card] } } });
    expect(JSON.stringify(results.message)).not.toContain('"id":26');
    // Listing what there is opens none of it.
    expect(conversation.reads).toEqual([]);
  });

  test("loads a skill that ships with the service, and reads its instructions from then on", async () => {
    services();
    const model = scripted({ tool: "load_skill", input: { name: "computing-units" } }, "I know how now.", "Still do.");
    const { agent } = chatAgent(model);

    await agent.sendMessage("Where can this be executed?", "chat", alice);
    await agent.sendMessage("And now?", "chat", alice);

    const loaded = agent.getAllSteps()[1].toolResults?.[0];
    expect(loaded?.isError).toBe(false);
    expect(String(loaded?.output)).toStartWith("# Computing units\n");
    expect(String(loaded?.output)).toContain("Choose the Running unit you recommend with `use_computing_unit`");
    // The file's header, its license and what the system prompt says of the skill, is not part of the instructions.
    expect(String(loaded?.output)).not.toContain("Licensed to the Apache Software Foundation");
    expect(String(loaded?.output)).not.toContain("description:");
    // Loaded once, the instructions stay in the conversation: the next turn's request still holds them.
    expect(requestsTo(model)[2]).toContainEqual({
      tool: [{ result: "load_skill", output: { type: "text", value: loaded?.output } }],
    });
  });

  test("is told which skills there are when it asks for one that is not", async () => {
    services();
    const { agent } = chatAgent(scripted({ tool: "load_skill", input: { name: "cooking" } }, "No such skill."));

    await agent.sendMessage("Cook something", "chat", alice);

    expect(agent.getAllSteps()[1].toolResults?.[0]).toEqual({
      toolCallId: "call-1",
      output:
        '[ERROR] There is no skill named "cooking". Your skills are: charts, computing-units, exploring-resources, ' +
        "importing-data, operator-feedback, python-udf, r-udf, reading-results, texera-workflows, using-models.",
      isError: true,
    });
  });
});

describe("an agent that takes up a conversation another agent left", () => {
  test("goes on from the same list, on the unit that was chosen in it", async () => {
    services();
    const conversation = keptConversation();
    const first = scripted({ tool: "use_computing_unit", input: { computingUnitId: 4 } }, "Chosen.");
    const before = chatAgent(first, { conversation }).agent;
    await before.sendMessage("Use my unit", "chat", alice);
    expect(before.getDelegateConfig()?.computingUnitId).toBe(4);
    before.destroy();

    // Another agent, with nothing of the first but the conversation as it is kept.
    const second = scripted("On unit 4.");
    const { agent } = chatAgent(second, { conversation });
    await agent.resume();

    expect(agent.getDelegateConfig()?.computingUnitId).toBe(4);
    await agent.sendMessage("Where do we execute?", "chat", alice);

    // Its request begins with everything the first agent's last request held, and the answer to that.
    const earlier = requestsTo(first).at(-1)!;
    const [request] = requestsTo(second);
    expect(request.slice(0, earlier.length)).toEqual(earlier);
    expect(request.slice(earlier.length)).toEqual([
      { assistant: ["Chosen."] },
      { user: "Alice: Where do we execute?" },
    ]);
    expect(agent.getDelegateConfig()?.computingUnitId).toBe(4);
  });

  test("adds nothing by taking it up, so that someone who may only read the chat can open it", async () => {
    services();
    const conversation = keptConversation();
    const cut = scripted({ tool: "edit_workflow", input: { delete: ["ghost"] } }, "never said");
    const before = chatAgent(cut, { conversation }).agent;
    await before.sendMessage("Remove it", "chat", alice);
    before.destroy();
    // As the store holds it when the service stops between a step's message and its results.
    conversation.kept.splice(2);
    const appends = conversation.appends.length;

    const { agent } = chatAgent(scripted("Shall I try again?"), { conversation });
    await agent.resume();
    await agent.resume();

    expect(conversation.appends).toHaveLength(appends);
    expect(conversation.kept.map(each => each.message.role)).toEqual(["user", "assistant"]);
  });

  test("ends an answer that was cut off before the next message, and gives the calls it left without a result one", async () => {
    services();
    const conversation = keptConversation();
    const cut = scripted({ tool: "edit_workflow", input: { delete: ["ghost"] } }, "never said");
    const before = chatAgent(cut, { conversation }).agent;
    await before.sendMessage("Remove it", "chat", alice);
    before.destroy();
    conversation.kept.splice(2);
    expect(conversation.kept.map(each => each.message.role)).toEqual(["user", "assistant"]);
    const appends = conversation.appends.length;

    const model = scripted("Shall I try again?");
    const { agent } = chatAgent(model, { conversation });
    await agent.resume();
    expect((await agent.sendMessage("Go on", "chat", alice)).response).toBe("Shall I try again?");

    const cutOffTurn = conversation.kept[0].turn;
    expect(conversation.kept.slice(2, 4)).toMatchObject([
      {
        message: {
          role: "tool",
          content: [
            {
              toolCallId: "call-1",
              toolName: "edit_workflow",
              output: {
                type: "error-text",
                value: "This call was not executed: the answer it was part of was cut off before it had a result.",
              },
            },
          ],
        },
        // The call's result is part of the step that made the call, and only the model reads it.
        step: conversation.kept[1].step,
        turn: cutOffTurn,
        modelOnly: true,
      },
      // How the answer ended is a step of its own, the one the chat showed before anything wrote it.
      { message: { role: "assistant", content: CUT_OFF }, step: cutOffStep(cutOffTurn), turn: cutOffTurn },
    ]);
    // The two are added together, before the person's message, which starts a turn of its own.
    expect(conversation.appends.slice(appends).map(step => step.map(each => each.message.role))).toEqual([
      ["tool", "assistant"],
      ["user"],
      ["assistant"],
    ]);
    expect(conversation.kept[4].turn).not.toBe(cutOffTurn);
    expect(requestsTo(model)[0].map(each => Object.keys(each)[0])).toEqual([
      "system",
      "user",
      "assistant",
      "tool",
      "assistant",
      "user",
    ]);
    // An answer that ended is not ended again by the turn after it.
    await agent.sendMessage("And again", "chat", alice);
    expect(conversation.kept.filter(each => each.message.content === CUT_OFF)).toHaveLength(1);
  });

  test("ends an answer that never began before the next message, so that it does not read as answered by it", async () => {
    services();
    const conversation = keptConversation();
    const before = chatAgent(scripted("Hello."), { conversation }).agent;
    await before.sendMessage("Hello", "chat", alice);
    before.destroy();
    conversation.kept.splice(1);

    const { agent } = chatAgent(scripted("Hello again."), { conversation });
    await agent.resume();
    expect(conversation.kept).toHaveLength(1);
    await agent.sendMessage("Are you there?", "chat", bob);

    expect(conversation.kept.map(each => [each.message.role, each.turn === conversation.kept[0].turn])).toEqual([
      ["user", true],
      ["assistant", true],
      ["user", false],
      ["assistant", false],
    ]);
    expect(conversation.kept[1].message.content).toBe(CUT_OFF);
    expect(conversation.kept[1].step).toBe(cutOffStep(conversation.kept[0].turn));
  });

  test("ends nothing of a conversation it keeps itself: it was there for all of it", async () => {
    services();
    const model = scripted("Hello.", "Hello again.");
    const { agent } = chatAgent(model);

    await agent.sendMessage("Hello", "chat", alice);
    await agent.sendMessage("Again", "chat", alice);

    expect(requestsTo(model)[1]).toEqual([
      { system: "SYS" },
      { user: "Alice: Hello" },
      { assistant: ["Hello."] },
      { user: "Alice: Again" },
    ]);
  });
});

describe("an agent whose conversation cannot be kept for a moment", () => {
  test("keeps none of a step whose messages could not be kept, says how the turn ended, and answers the next", async () => {
    services();
    const conversation = keptConversation();
    // Where the conversation is kept fails once: as the first step of the answer, its call and the result, is added.
    let appends = 0;
    const flaky: Conversation = {
      messages: conversation.messages,
      append: async messages => {
        if (++appends === 2) throw new Error("the store is away");
        return conversation.append(messages);
      },
    };
    const model = scripted({ tool: "edit_workflow", input: { delete: ["ghost"] } }, "Done.", "Here again.");
    const { agent } = chatAgent(model, { conversation: flaky });

    const failed = await agent.sendMessage("Remove it", "chat", alice);

    expect(failed.error).toBe("the store is away");
    expect(agent.getState()).toBe(AgentState.AVAILABLE);
    // The model was asked once: the step that could not be kept ended the answer.
    expect(requestsTo(model)).toHaveLength(1);
    // A step's messages are kept together or not at all, so no call is left without its result: what is kept is
    // the person's message, and how the turn ended.
    expect(conversation.kept.map(each => [each.message.role, each.message.content])).toEqual([
      ["user", "Remove it"],
      ["assistant", "Error: the store is away"],
    ]);

    expect((await agent.sendMessage("Again", "chat", alice)).response).toBe("Done.");
    expect(requestsTo(model)[1]).toEqual([
      { system: "SYS" },
      { user: "Alice: Remove it" },
      { assistant: ["Error: the store is away"] },
      { user: "Alice: Again" },
    ]);
  });

  test("stops where it is when someone else added to the conversation meanwhile, and adds nothing after theirs", async () => {
    services();
    const conversation = keptConversation();
    // The second step of the answer finds that the conversation holds more than the agent knew of.
    let appends = 0;
    const movedOn: Conversation = {
      messages: conversation.messages,
      append: async messages => {
        if (++appends === 3) throw new ConversationMovedOn();
        return conversation.append(messages);
      },
    };
    const model = scripted({ tool: "edit_workflow", input: { delete: ["ghost"] } }, "Done.", "Here again.");
    const { agent } = chatAgent(model, { conversation: movedOn });
    const told: string[] = [];
    agent.setStepCallback(step => told.push(step.role));

    const failed = agent.sendMessage("Remove it", "chat", alice);

    await expect(failed).rejects.toBeInstanceOf(ConversationMovedOn);
    await expect(failed).rejects.toThrow("Someone else wrote in this chat while the agent was answering");
    // What it had added stays, and nothing is added after: neither the step that came too late, nor how the turn
    // ended. No one is told a step that is not kept.
    expect(conversation.kept.map(each => each.message.role)).toEqual(["user", "assistant", "tool"]);
    expect(appends).toBe(3);
    expect(told).toEqual(["user", "agent"]);
    // The agent is there for the next message, which first ends the answer that stopped.
    expect(agent.getState()).toBe(AgentState.AVAILABLE);
    expect((await agent.sendMessage("Again", "chat", alice)).response).toBe("Here again.");
    expect(conversation.kept.map(each => each.message.role)).toEqual([
      "user",
      "assistant",
      "tool",
      "assistant",
      "user",
      "assistant",
    ]);
    expect(conversation.kept[3].message.content).toBe(CUT_OFF);
  });

  test("adds nothing to a conversation it cannot read, and is there for the next message", async () => {
    services();
    const conversation = keptConversation();
    let away = true;
    const unread: Conversation = {
      messages: async () => {
        if (away) throw new Error("the store is away");
        return conversation.messages();
      },
      append: conversation.append,
    };
    const { agent } = chatAgent(scripted("Hello."), { conversation: unread });

    await expect(agent.sendMessage("Hello", "chat", alice)).rejects.toThrow("the store is away");
    await settled();

    expect(conversation.kept).toEqual([]);
    expect(agent.getState()).toBe(AgentState.AVAILABLE);
    away = false;
    expect((await agent.sendMessage("Hello", "chat", alice)).response).toBe("Hello.");
  });
});

describe("an agent whose chat is a conversation of the catalog", () => {
  const onsetRisk = {
    model: { mid: 26, name: "Onset-risk", description: "Who develops diabetes" },
    ownerEmail: "alice@example.com",
  };

  test("makes the workflow it starts for the conversation, which is the workflow's before the agent builds on it", async () => {
    const state = services();
    const conversation = keptConversation(41);
    const model = scripted(
      { tool: "start_workflow", input: { name: "Screening" } },
      { tool: "get_workflow", input: {} },
      "Started."
    );
    const { agent } = chatAgent(model, { workflow: false, conversation });

    await agent.sendMessage("Build it", "chat", alice);

    // The request that makes the workflow names the conversation it is made for, and is made as the person.
    const made = state.asked.filter(each => each.path === "/api/workflow/create");
    expect(made).toMatchObject([
      { method: "POST", token: alice.token, conversation: "41", body: { name: "Screening" } },
    ]);
    expect(conversation.workflows).toEqual([WORKFLOW]);
    expect(agent.getDelegateConfig()).toMatchObject({ workflowId: WORKFLOW, workflowName: "Screening" });
    // From then on the workflow's listing starts with which workflow it is, by the id it is shared by.
    const listing = wordsIn(requestsTo(model)[2].at(-1));
    expect(listing.split("\n")[0]).toBe(`Workflow Screening (id ${WORKFLOW}), which this chat builds.`);
  });

  test("names no conversation when it makes a workflow for a chat that is none of the catalog's", async () => {
    const state = services();
    const { agent } = chatAgent(scripted({ tool: "start_workflow", input: { name: "Screening" } }, "Started."), {
      workflow: false,
    });

    await agent.sendMessage("Build it", "chat", alice);

    const [made] = state.asked.filter(each => each.path === "/api/workflow/create");
    expect(made.token).toBe(alice.token);
    expect("conversation" in made).toBe(false);
  });

  test("does not build on a workflow the conversation could not be given", async () => {
    services();
    const conversation = keptConversation(41);
    conversation.setWorkflow = async () => {
      throw new Error("You need write access to the conversation Screening.");
    };
    const model = scripted({ tool: "start_workflow", input: { name: "Screening" } }, "I could not.");
    const { agent } = chatAgent(model, { workflow: false, conversation });

    await agent.sendMessage("Build it", "chat", alice);

    expect(agent.getAllSteps()[1].toolResults?.[0]).toMatchObject({
      output: expect.stringContaining("You need write access to the conversation Screening."),
      isError: true,
    });
    expect(agent.getDelegateConfig()?.workflowId).toBeUndefined();
  });

  test("records what it opens as read by the conversation: a model it describes, each time it does", async () => {
    const state = services();
    state.models = [onsetRisk];
    const conversation = keptConversation(41);
    const model = scripted(
      { tool: "list_resources", input: { kind: "model" } },
      { tool: "describe_resource", input: { kind: "model", name: "Onset-risk" } },
      { tool: "describe_resource", input: { kind: "model", name: "No-such-model" } },
      "It reads Glucose."
    );
    const { agent } = chatAgent(model, { conversation });

    await agent.sendMessage("What does the model read?", "chat", alice);

    // Listing opens nothing, and neither does asking for one that is not there.
    expect(conversation.reads).toEqual([26]);
  });

  test("goes on when what it read could not be recorded: the turn is answered all the same", async () => {
    const state = services();
    state.models = [onsetRisk];
    const conversation = keptConversation(41);
    let tried = 0;
    conversation.recordRead = async () => {
      tried++;
      throw new Error("the catalog is away");
    };
    const model = scripted({ tool: "describe_resource", input: { kind: "model", name: "Onset-risk" } }, "Described.");
    const { agent } = chatAgent(model, { conversation });
    const picked = [{ kind: "dataset" as const, id: 2, name: "Cohort", ownerEmail: "bob@example.com" }];

    const result = await agent.sendMessage("Describe it", "chat", { ...alice, references: picked });

    // Once for what she picked, and once for what the agent opened.
    expect(tried).toBe(2);
    expect(result).toMatchObject({ response: "Described.", stopped: false });
    expect(result.error).toBeUndefined();
    expect(agent.getAllSteps()[1].toolResults?.[0]).toMatchObject({
      isError: false,
      output: { text: expect.stringContaining("- Onset-risk (rid 26, owner: alice@example.com)") },
    });
  });
});

describe("an agent whose executions are asked for in a chat of the catalog", () => {
  knowingTypes(csvScanType);

  test("names the person's message each execution is asked in, and whoever approved it where someone was asked", async () => {
    const state = services();
    const conversation = keptConversation(41);
    const model = scripted(
      { tool: "use_computing_unit", input: { computingUnitId: 4 } },
      "Chosen.",
      { tool: "execute_workflow", input: { result: "op1" } },
      "Executed.",
      { tool: "execute_workflow", input: { result: "op1" } },
      "Executed again."
    );
    const { agent } = chatAgent(model, { conversation });
    // Bob, who has the chat open, approves whatever the agent asks.
    agent.setAskingCallback(() => {
      const asking = agent.getAsking();
      if (asking) agent.decide(asking.id, 0, bob.author.uid);
    });

    await agent.sendMessage("Use my unit", "chat", alice);
    await agent.sendMessage("Load the cohort", "chat", { ...alice, mode: "manual" });
    await agent.sendMessage("Load it again", "chat", alice);

    const placeOf = (said: string) => conversation.kept.find(each => each.message.content === said)?.seq;
    const created = state.asked.filter(each => each.path === "/api/executions").map(each => each.body);
    expect(created).toHaveLength(2);
    expect(created[0]).toMatchObject({
      agent: { askedIn: { conversation: 41, seq: placeOf("Load the cohort") } },
      approverUid: bob.author.uid,
    });
    // In auto mode nobody is asked, so nobody approved it.
    expect(created[1]).toMatchObject({ agent: { askedIn: { conversation: 41, seq: placeOf("Load it again") } } });
    expect(created[1]).not.toHaveProperty("approverUid");
  });
});

describe("an agent where workflows are not edited in rooms", () => {
  test("saves the workflow itself, as before, and asks no room", async () => {
    settings.SHARED_EDITING_ENDPOINT = undefined;
    const state = services();
    const { agent } = chatAgent(scripted("Hello."));

    await agent.sendMessage("Hello", "chat", alice);
    await settled();

    expect(state.asked.some(each => each.path.startsWith("/rooms/"))).toBe(false);
  });
});

// An operation that does the work of the code of an external resource, such as a repository on GitHub, reads that
// file, and the function or class of it that is meant, into its code port: the resource is on the workflow at the
// revision it is pinned at, as the person the agent answers may read it at the catalog. A stand-in for the catalog
// answers over HTTP, by the catalog's rules; the other services are faked as above.
describe("an agent that reads the code of an external resource into an operation", () => {
  knowingTypes(csvScanType, testOperatorType("PythonUDFV2", 1, settingsOf({ code: "string" })));

  const commit = "4bd7d1c2e5a0b1f3c6d9e8a7b6c5d4e3f2a1b0c9";
  const analysis = "brainglobe_utils/brainmapper/analysis.py";
  const code = "from pytexera import *\n\nclass ProcessTableOperator(UDFTableOperator):\n    pass\n";
  const gateway = env.TEXERA_GATEWAY_ENDPOINT;
  let catalog: StubCatalog;
  /** brainglobe-utils, which Alice added. */
  let utils: number;

  beforeEach(() => {
    catalog = new StubCatalog();
    env.TEXERA_GATEWAY_ENDPOINT = catalog.url;
    // These tests are of a deployment whose agent works with external resources.
    settings.AGENT_EXTERNAL_RESOURCES = true;
    utils = catalog.addExternalResource(alice.token, {
      name: "brainglobe-utils",
      url: "https://github.com/brainglobe/brainglobe-utils",
      revision: commit,
      fileCount: 120,
    });
  });
  afterEach(() => {
    env.TEXERA_GATEWAY_ENDPOINT = gateway;
    settings.AGENT_EXTERNAL_RESOURCES = false;
    catalog.stop();
  });

  /** The UDF that counts the spots by region, op2 in the batch, which does the work of the repository's function. */
  const counter = (rid: number) => ({
    id: "op2",
    operatorType: "PythonUDFV2",
    name: "Count points per region",
    settings: { code },
    reads: {
      "input-0": [{ result: "op1" }],
      code: [{ rid, file: analysis, symbol: "count_points_per_brain_region" }],
    },
  });
  const counting = (rid: number) => ({ tool: "edit_workflow", input: { operations: [counter(rid)] } });
  /** The UDF the workflow holds, by the type the batch gave it. */
  const udfIn = (content: WorkflowContent) => content.operations.find(each => each.operatorType === "PythonUDFV2");
  /** The code reads of a workflow, each with the external resource it reads, as these tests compare them. */
  const codeOf = (content: WorkflowContent) =>
    content.reads
      .filter(each => each.port === "code")
      .map(({ operation, file, symbol, resource }) => ({
        operation,
        file,
        symbol,
        resource: content.externalResources.find(each => each.id === resource),
      }));
  /** The repository on the workflow, at the revision it is pinned at. */
  const pinned = () => ({
    id: expect.stringMatching(/^external-resource-/),
    rid: utils,
    name: "brainglobe-utils",
    revision: commit,
    position: expect.any(Object),
  });

  test("puts the resource on the workflow in its room, reads its file into the code port, and reads it back from there", async () => {
    const state = services();
    let agent!: TexeraAgent;
    /** A batch that writes the UDF, which the workflow knows by the id it gave it. */
    const changing = (change: Record<string, unknown>) => () => ({
      tool: "edit_workflow",
      input: { operations: [{ id: udfIn(agent.getWorkflowState().getWorkflowContent())!.id, ...change }] },
    });
    const model = scripted(
      counting(utils),
      { tool: "get_workflow", input: {} },
      changing({ name: "Count cells per region" }),
      changing({ name: "Count cells", reads: { code: [] } }),
      "Done."
    );
    agent = chatAgent(model).agent;

    await agent.sendMessage("Count the spots by region", "chat", alice);

    const udf = udfIn(agent.getWorkflowState().getWorkflowContent())!.id;
    const read = {
      operation: udf,
      file: analysis,
      symbol: "count_points_per_brain_region",
      resource: pinned(),
    };
    // The resource was read at the catalog once, in the name of the person the agent answered.
    expect(catalog.requests).toEqual([
      { method: "GET", path: `/external-resources/${utils}`, by: "Alice", body: undefined },
    ]);
    const changes = changesIn(state.asked);
    expect(changes).toHaveLength(3);
    // Added: the resource is on the workflow, and a read of its file goes into the UDF's code port, beside its own
    // code, which the settings hold.
    expect(changes[0].base.externalResources).toEqual([]);
    expect(changes[0].content.externalResources).toEqual([pinned()]);
    expect(codeOf(changes[0].content)).toEqual([read]);
    expect(udfIn(changes[0].content)!.settings).toEqual({ code });
    // Renamed: the read stays, in what the room gave back and in what it is given.
    expect(codeOf(changes[1].base)).toEqual([read]);
    expect(codeOf(changes[1].content)).toEqual([read]);
    expect(udfIn(changes[1].content)!.name).toBe("Count cells per region");
    // Cleared with an empty list: the UDF reads no code any more, and the resource nothing reads is off the workflow,
    // in the room as in the agent's copy.
    expect(codeOf(changes[2].content)).toEqual([]);
    expect(changes[2].content.externalResources).toEqual([]);
    expect(agent.getWorkflowState().getWorkflowContent().externalResources).toEqual([]);
    // The model read what was written when it added the UDF, and again in the workflow as the room held it.
    const [, added, listed, , cleared] = agent.getAllSteps();
    const resourceId = changes[0].content.externalResources[0].id;
    expect((added.toolResults?.[0]?.output as { text: string }).text).toBe(
      `Changed the workflow:\n- op2 (PythonUDFV2): added as ${udf}, makes ${udf}:output-0\n` +
        "  input-0 reads op1:output-0\n" +
        `  code reads rid ${utils} (brainglobe-utils, revision ${commit}), file ${analysis}, ` +
        "symbol count_points_per_brain_region\n\n" +
        "Not executed. No computing unit is chosen for this chat's executions. Call list_computing_units, then " +
        "choose one with use_computing_unit, or make one with create_computing_unit."
    );
    expect((cleared.toolResults?.[0]?.output as { text: string }).text).toBe(
      `Changed the workflow:\n- ${udf} (PythonUDFV2): changed\n  code reads nothing\n` +
        `- ${resourceId} (the code of brainglobe-utils): taken off the workflow, as nothing reads it now\n\n` +
        "Not executed. No computing unit is chosen for this chat's executions. Call list_computing_units, then " +
        "choose one with use_computing_unit, or make one with create_computing_unit."
    );
    expect(String(listed.toolResults?.[0]?.output)).toContain(
      `### Operation \`${udf}\` (PythonUDFV2)\nName: Count points per region\nReads:\n` +
        "  input-0 ← op1:output-0\n" +
        `  code ← rid ${utils} (brainglobe-utils, revision ${commit}), file ${analysis}, ` +
        "symbol count_points_per_brain_region\n"
    );
  });

  test("refuses code of a resource the person may not read, and the room is not changed", async () => {
    const state = services();
    const bobs = catalog.addExternalResource(bob.token, {
      name: "private-tools",
      url: "https://github.com/bob/private-tools",
      revision: commit,
    });
    const model = scripted(counting(bobs), "I could not.");
    const { agent } = chatAgent(model);

    await agent.sendMessage("Count the spots with Bob's tools", "chat", alice);

    expect(changesIn(state.asked)).toEqual([]);
    expect(agent.getWorkflowState().getWorkflowContent()).toEqual(contentWith("op1"));
    expect(wordsIn(requestsTo(model)[1].at(-1))).toBe(
      "[ERROR] Nothing was changed: the batch has 1 mistake.\n" +
        `- op2: reads the code of resource ${bobs}, which could not be read as an external resource: ` +
        `No resource ${bobs}. The rid is an external resource's, as adding it gave back.\n` +
        "Fix it and send the whole batch again."
    );
  });

  test("keeps the code it read in its own copy where there are no rooms: saved with the workflow, and read back with it", async () => {
    settings.SHARED_EDITING_ENDPOINT = undefined;
    const state = services();
    const spots = catalog.addVersioned(alice.token, { kind: "dataset", name: "spots", versions: 2 });
    const building = {
      tool: "edit_workflow",
      input: {
        operations: [
          {
            id: "op1",
            operatorType: "CSVFileScan",
            name: "Spots",
            reads: { "setting:fileName": [{ rid: spots, vno: 2, file: "spots.csv" }] },
          },
          counter(utils),
        ],
      },
    };
    const { agent } = chatAgent(scripted(building, "Added."));

    await agent.sendMessage("Count the spots by region", "chat", alice);
    // The agent saves what it changed once the changes stop coming.
    await new Promise(resolve => setTimeout(resolve, 700));

    const kept = agent.getWorkflowState().getWorkflowContent();
    const [scanning, counted] = idsOf(kept);
    const read = { operation: counted, file: analysis, symbol: "count_points_per_brain_region", resource: pinned() };
    expect(codeOf(kept)).toEqual([read]);
    expect(state.saved).toEqual(kept);
    expect(state.asked.some(each => each.path.startsWith("/rooms/"))).toBe(false);

    // Another agent for the workflow, as after a restart, reads it from where it was saved, code reads and all.
    const model = scripted({ tool: "get_workflow", input: {} }, "Read it.");
    const { agent: another } = chatAgent(model);
    await another.sendMessage("What is there?", "chat", bob);

    expect(String(another.getAllSteps()[1].toolResults?.[0]?.output)).toContain(
      `Name: Count points per region\nReads:\n  input-0 ← ${scanning}:output-0\n` +
        `  code ← rid ${utils} (brainglobe-utils, revision ${commit}), file ${analysis}, ` +
        "symbol count_points_per_brain_region\n"
    );
  });
});
