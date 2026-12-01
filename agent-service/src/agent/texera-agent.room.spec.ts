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
import { env } from "../config/env";
import type { WorkflowContent } from "../types/workflow";
import { AgentState } from "../types/agent";
import type { ChatMessage } from "../chat/chat-store";
import type { Conversation } from "./conversation";
import { TexeraAgent, type TurnOptions } from "./texera-agent";
import { WorkflowSystemMetadata } from "./util/workflow-system-metadata";

const WORKFLOW = 7;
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

const scan = (id: string) => ({
  operatorID: id,
  operatorType: "CSVFileScan",
  operatorVersion: "1.0",
  operatorProperties: { fileName: "/dataset/alice@example.com/Cohort/v1/cohort.csv" },
  inputPorts: [],
  outputPorts: [{ portID: "output-0" }],
  showAdvanced: false,
});
const contentWith = (...ids: string[]): WorkflowContent =>
  ({
    operators: ids.map(scan),
    operatorPositions: Object.fromEntries(ids.map((id, index) => [id, { x: 80 + index * 320, y: 80 }])),
    links: [],
    commentBoxes: [],
    settings: { dataTransferBatchSize: 400 },
  }) as unknown as WorkflowContent;

/** A model that calls the tools it is told to, one a step, and then says the last thing. */
function scripted(...steps: ({ tool: string; input: unknown } | string)[]) {
  let step = 0;
  const finish = (unified: "stop" | "tool-calls") => ({ unified, raw: undefined });
  const usage = {
    inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
    outputTokens: { total: 1, text: 1, reasoning: 0 },
  };
  return new MockLanguageModelV4({
    doGenerate: async () => {
      const next = steps[Math.min(step++, steps.length - 1)];
      return typeof next === "string"
        ? ({ content: [{ type: "text", text: next }], finishReason: finish("stop"), usage, warnings: [] } as any)
        : ({
            content: [
              { type: "tool-call", toolCallId: `call-${step}`, toolName: next.tool, input: JSON.stringify(next.input) },
            ],
            finishReason: finish("tool-calls"),
            usage,
            warnings: [],
          } as any);
    },
  });
}

/**
 * What the model was asked with, in each of its requests, reduced to what these tests compare: the system prompt,
 * each person's message, what the agent said and called, and each tool's result as the model reads it.
 */
function requestsTo(model: MockLanguageModelV4): any[][] {
  return (model as any).doGenerateCalls.map((call: any) =>
    call.prompt.map((message: any) => {
      switch (message.role) {
        case "system":
          return { system: message.content };
        case "user":
          return { user: message.content.map((part: any) => part.text).join("") };
        case "assistant":
          return {
            assistant: message.content.map((part: any) =>
              part.type === "text" ? part.text : { call: part.toolName, input: part.input }
            ),
          };
        default:
          return { tool: message.content.map((part: any) => ({ result: part.toolName, output: part.output })) };
      }
    })
  );
}

/** A conversation kept outside the agent, as a chat's is in the chat store: what it was given, in order. */
function keptConversation(): Conversation & { kept: ChatMessage[] } {
  const kept: ChatMessage[] = [];
  return {
    kept,
    messages: async () => structuredClone(kept),
    append: async message => void kept.push(structuredClone(message)),
  };
}

/** The services the agent asks, faked: the room, the computing units of each person, and the rest. */
function services({ refuseChanges = false } = {}) {
  const state = {
    room: contentWith("op1"),
    asked: [] as { method: string; path: string; token: string; body?: any }[],
    /** The units each person's token lists. */
    units: { [alice.token]: [4], [bob.token]: [9] } as Record<string, number[]>,
    /** What a unit answers whoever waits for an execution. */
    execution: { success: true, state: "Completed", operators: {} } as Record<string, unknown>,
    /** The models the File Service lists for anyone. */
    models: [] as unknown[],
  };
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
  spy = spyOn(globalThis, "fetch").mockImplementation((async (url: URL | string, init: RequestInit = {}) => {
    const { pathname } = new URL(String(url));
    const headers = (init.headers ?? {}) as Record<string, string>;
    const token = (headers.Authorization ?? "").replace("Bearer ", "");
    const body = typeof init.body === "string" ? JSON.parse(init.body) : undefined;
    state.asked.push({ method: init.method ?? "GET", path: pathname, token, body });
    if (pathname === `/rooms/${WORKFLOW}`) return json({ content: state.room, readonly: false });
    if (pathname === `/rooms/${WORKFLOW}/changes`) {
      if (refuseChanges) return json({ error: "This user may only look at the workflow." }, 403);
      // Someone added an operator of their own meanwhile: the room gives back both.
      state.room = { ...body.content, operators: [...body.content.operators, scan("theirs")] };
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
    if (pathname === "/api/execution/21/wait") return json(state.execution);
    // A workflow the agent starts, which the room then holds.
    if (pathname === "/api/workflow/create") {
      return json({ workflow: { wid: WORKFLOW, name: body.name, content: JSON.stringify(state.room) } });
    }
    // Compiling, and anything else: the agent goes on without.
    return new Response("not here", { status: 404 });
  }) as any);
  return state;
}

let spy: ReturnType<typeof spyOn> | undefined;
const settings = env as { SHARED_EDITING_ENDPOINT?: string };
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
  test("reads the room before each step, makes its change in the room, and never saves the workflow itself", async () => {
    const state = services();
    const { agent } = chatAgent(scripted({ tool: "delete_operator", input: { operatorId: "op1" } }, "Removed it."));

    const result = await agent.sendMessage("Remove the scan", "chat", alice);
    await settled();

    expect(result.response).toBe("Removed it.");
    const changes = state.asked.filter(each => each.path.endsWith("/changes"));
    expect(changes).toHaveLength(1);
    // What it started from, and what it made of it: the room makes only the difference.
    expect(changes[0].body.base.operators.map((each: any) => each.operatorID)).toEqual(["op1"]);
    expect(changes[0].body.content.operators).toEqual([]);
    expect(changes[0].token).toBe(alice.token);
    // What the room holds then is the agent's workflow, with what someone else added meanwhile.
    expect(
      agent
        .getWorkflowState()
        .getAllOperators()
        .map(each => each.operatorID)
    ).toEqual(["theirs"]);
    // The room was read at the start of the turn and before each of the two steps.
    expect(state.asked.filter(each => each.method === "GET" && each.path === `/rooms/${WORKFLOW}`)).toHaveLength(3);
    expect(state.asked.some(each => each.path.includes("/workflow/persist"))).toBe(false);
  });

  test("shows itself among the people in the room while it works, on what it changed, and leaves when it is done", async () => {
    const state = services();
    const { agent } = chatAgent(
      scripted({ tool: "delete_operator", input: { operatorId: "ghost" } }, "Nothing to remove.")
    );

    await agent.sendMessage("Remove it", "chat", alice);
    await settled();

    const shown = state.asked.filter(each => each.path.endsWith("/presence")).map(each => each.body);
    expect(shown.at(0)).toEqual({ name: "Texera Agent", selection: [] });
    expect(shown.at(-1)).toBeNull();
  });

  test("undoes a change the room refuses, and tells the model so in place of the tool's word", async () => {
    services({ refuseChanges: true });
    const model = scripted({ tool: "delete_operator", input: { operatorId: "op1" } }, "I could not.");
    const { agent } = chatAgent(model);

    await agent.sendMessage("Remove the scan", "chat", alice);

    const [, tried] = agent.getAllSteps();
    // The refusal is the call's result: the model reads it where it would have read that the operator was deleted.
    expect(requestsTo(model)[1].at(-1)).toEqual({
      tool: [
        {
          result: "delete_operator",
          output: {
            type: "text",
            value:
              "[ERROR] The workflow was not changed: The shared editing service answered 403: " +
              "This user may only look at the workflow.",
          },
        },
      ],
    });
    expect(tried.toolResults).toEqual([
      {
        toolCallId: "call-1",
        output: expect.stringContaining("[ERROR] The workflow was not changed:"),
        isError: true,
      },
    ]);
    expect(String(tried.toolResults![0].output)).toContain("may only look at the workflow");
    expect(
      agent
        .getWorkflowState()
        .getAllOperators()
        .map(each => each.operatorID)
    ).toEqual(["op1"]);
  });
});

describe("an agent in a chat that starts with no workflow", () => {
  test("changes nothing before it starts one, then makes it as the person and builds it in its room", async () => {
    const state = services();
    const model = scripted(
      { tool: "delete_operator", input: { operatorId: "op1" } },
      { tool: "start_workflow", input: { name: "Screening" } },
      { tool: "delete_operator", input: { operatorId: "op1" } },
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
          result: "delete_operator",
          output: {
            type: "text",
            value:
              "[ERROR] This chat has no workflow yet. Call start_workflow with a short name for it first, then add its operators.",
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
            value: `Started the workflow Screening (id ${WORKFLOW}). It is empty: add its operators.`,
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
    expect(agent.getDelegateConfig()).toMatchObject({ workflowId: WORKFLOW, workflowName: "Screening" });
    // What it changes after starting the workflow is made in that workflow's room, and nothing before.
    const changes = state.asked.filter(each => each.path.endsWith("/changes"));
    expect(changes).toHaveLength(1);
    expect(changes[0].body.content.operators).toEqual([]);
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
        path: "/model/alice@example.com/Onset-risk/v1 - fitted",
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
    // The model reads the message under its writer's name, with what he picked to go with it.
    expect(requestsTo(model)[0]).toEqual([
      { system: "SYS" },
      {
        user:
          "Bob: Apply this model\n\n" +
          "Picked to go with this message:\n" +
          "- model Onset-risk (owner: alice@example.com), newest version: /model/alice@example.com/Onset-risk/v1 - fitted\n" +
          "- dataset Cohort (owner: bob@example.com)",
      },
    ]);
    // Who sent it is kept with the message, and so is the message as he wrote it, which is what the chat shows.
    expect(conversation.kept[0]).toMatchObject({
      message: { role: "user" },
      sender: { uid: 4, name: "Bob" },
      shown: { text: "Apply this model", references: picked },
    });
    expect(conversation.kept[1]).toMatchObject({ message: { role: "assistant" } });
    expect(conversation.kept[1].sender).toBeUndefined();
  });

  test("has each request begin with the one before it, across steps and turns, whoever writes and whatever the room holds", async () => {
    const state = services();
    const model = scripted(
      { tool: "get_workflow", input: {} },
      { tool: "delete_operator", input: { operatorId: "op1" } },
      "Removed it.",
      { tool: "get_workflow", input: {} },
      "It holds one operator now."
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
    // The first holds the person's message alone, though the workflow has an operator: nothing describes the
    // workflow, the chat or what holds now unless the model asks a tool.
    expect(requests[0]).toEqual([{ system: "SYS" }, { user: "Alice: Remove the scan" }]);
    // The model can tell who is speaking: each message is under its writer's name.
    expect(requests[4].filter(each => "user" in each).map(each => each.user)).toEqual([
      "Alice: Remove the scan",
      "Bob: What is in it now?",
    ]);
    // What the room holds reaches the model as the answer of the tool it asked, each time as the room is then.
    const listings = requests[4]
      .flatMap(each => ("tool" in each ? each.tool : []))
      .filter(each => each.result === "get_workflow");
    expect(listings.map(each => each.output.value.split("\n")[2])).toEqual([
      "### Operator `op1` (CSVFileScan)",
      "### Operator `op9` (CSVFileScan)",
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
    const model = scripted({ tool: "execute_operator", input: { operatorId: "op1" } }, "I need a unit.");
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
      { assistant: [{ call: "execute_operator", input: { operatorId: "op1" } }] },
      {
        tool: [
          {
            result: "execute_operator",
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
  const operatorType = (type: string, inputs: number, required: string[] = []) => ({
    operatorType: type,
    operatorVersion: "1.0",
    jsonSchema: {
      type: "object",
      properties: Object.fromEntries(required.map(name => [name, { type: "integer" }])),
      required,
    },
    additionalMetadata: {
      userFriendlyName: type,
      operatorGroupName: "Test",
      operatorDescription: type,
      inputPorts: Array.from({ length: inputs }, () => ({})),
      outputPorts: [{}],
    },
  });
  /** What the unit answers whoever waits for the execution of op2: one row. */
  const oneRow = {
    success: true,
    state: "Completed",
    operators: {
      op2: {
        state: "Completed",
        inputTuples: 1,
        outputTuples: 1,
        resultMode: "table",
        totalRowCount: 1,
        result: [{ z: 9 }],
      },
    },
  };
  const addLimit = {
    tool: "add_operator",
    input: {
      operatorId: "op2",
      operatorType: "Limit",
      properties: { limit: 1 },
      inputOperatorIds: { "0": ["op1"] },
      summary: "First row",
    },
  };
  let saved: unknown;

  beforeEach(() => {
    saved = (WorkflowSystemMetadata as any).instance;
    (WorkflowSystemMetadata as any).instance = undefined;
    WorkflowSystemMetadata.getInstance().loadFromMetadata({
      operators: [operatorType("CSVFileScan", 0), operatorType("Limit", 1, ["limit"])],
    } as any);
  });
  afterEach(() => {
    (WorkflowSystemMetadata as any).instance = saved;
  });

  test("makes the change in the room first, then executes, and the call's result ends with the execution's", async () => {
    const state = services();
    state.execution = oneRow;
    const model = scripted({ tool: "use_computing_unit", input: { computingUnitId: 4 } }, addLimit, "It has one row.");
    const { agent } = chatAgent(model);

    await agent.sendMessage("Take the first row", "chat", alice);
    await settled();

    // The people in the room see the operator before its execution starts, and it is executed once, in the call.
    const did = state.asked.filter(each => each.method === "POST").map(each => each.path);
    expect(did).toEqual([`/rooms/${WORKFLOW}/changes`, "/api/executions", "/api/execution/21/wait"]);
    expect(state.asked.find(each => each.path.endsWith("/changes"))!.body.content.operators).toHaveLength(2);
    // The execution's result is in the call's result, so that it stays in the conversation.
    const added = "Added operator op2, input ports: 1, output ports: 1, created links: [op1 --> op2]";
    const result = `${added}\nExecuted operator op2\nOutput table shape: (1, 1)\n\tz\n0\t9`;
    expect(agent.getAllSteps()[2].toolResults).toEqual([{ toolCallId: "call-2", output: result, isError: false }]);
    expect(requestsTo(model)[2].at(-1)).toEqual({
      tool: [{ result: "add_operator", output: { type: "text", value: result } }],
    });
    // The agent shows the people in the room the operator it added.
    const shown = state.asked.filter(each => each.path.endsWith("/presence")).map(each => each.body?.selection);
    expect(shown).toContainEqual(["op2"]);
  });

  test("makes the change and executes nothing while no computing unit is chosen, and the call's result says so", async () => {
    const state = services();
    const model = scripted(addLimit, "I need a unit.");
    const { agent } = chatAgent(model);

    await agent.sendMessage("Take the first row", "chat", alice);

    expect(state.asked.filter(each => each.path.endsWith("/changes"))).toHaveLength(1);
    expect(state.asked.some(each => each.path === "/api/executions")).toBe(false);
    expect(agent.getAllSteps()[1].toolResults).toEqual([
      {
        toolCallId: "call-1",
        output:
          "Added operator op2, input ports: 1, output ports: 1, created links: [op1 --> op2]\n" +
          "Not executed. No computing unit is chosen for this chat's executions. Call list_computing_units, then " +
          "choose one with use_computing_unit, or make one with create_computing_unit.",
        isError: false,
      },
    ]);
  });

  test("executes nothing when the room refuses the change, which is undone", async () => {
    const state = services({ refuseChanges: true });
    const model = scripted({ tool: "use_computing_unit", input: { computingUnitId: 4 } }, addLimit, "I could not.");
    const { agent } = chatAgent(model);

    await agent.sendMessage("Take the first row", "chat", alice);

    expect(state.asked.some(each => each.path === "/api/executions")).toBe(false);
    expect(agent.getAllSteps()[2].toolResults?.[0]).toMatchObject({
      output: expect.stringContaining("[ERROR] The workflow was not changed:"),
      isError: true,
    });
    expect(
      agent
        .getWorkflowState()
        .getAllOperators()
        .map(each => each.operatorID)
    ).toEqual(["op1"]);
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

    const given = (model as any).doGenerateCalls.map((call: any) => call.tools.map((tool: any) => tool.name));
    expect(given[0]).toEqual([
      // The loop's own.
      "load_skill",
      // The workflow: reading it, the operator types, changing it, executing it.
      "get_workflow",
      "get_operator_result",
      "list_operator_types",
      "get_operator_schema",
      "delete_operator",
      "add_operator",
      "modify_operator",
      "execute_operator",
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
    expect(given[0].every((name: string) => /^[a-z]+(_[a-z]+)*$/.test(name))).toBe(true);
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
        model: { mid: 26, name: "Onset-risk", description: "Who develops diabetes", repositoryName: "model-26" },
        ownerEmail: "alice@example.com",
      },
    ];

    await agent.sendMessage("Which models are there?", "chat", alice);

    const words = "1 model:\n- Onset-risk (owner: alice@example.com)\n  Who develops diabetes\n  no version yet";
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
    expect(String(loaded?.output)).toContain("With exactly one Running unit, choose it with `use_computing_unit`");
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
        '[ERROR] There is no skill named "cooking". Your skills are: computing-units, exploring-resources, ' +
        "importing-data, python-udf, r-udf, reading-results, texera-workflows, using-models.",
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

  test("ends an answer that was cut off, and gives the calls it left without a result one", async () => {
    services();
    const conversation = keptConversation();
    const cut = scripted({ tool: "delete_operator", input: { operatorId: "ghost" } }, "never said");
    const before = chatAgent(cut, { conversation }).agent;
    await before.sendMessage("Remove it", "chat", alice);
    before.destroy();
    // As the store holds it when the service stops between a step's message and its results.
    conversation.kept.splice(2);
    expect(conversation.kept.map(each => each.message.role)).toEqual(["user", "assistant"]);

    const model = scripted("Shall I try again?");
    const { agent } = chatAgent(model, { conversation });
    await agent.resume();

    expect(conversation.kept.slice(2)).toMatchObject([
      {
        message: {
          role: "tool",
          content: [
            {
              toolCallId: "call-1",
              toolName: "delete_operator",
              output: {
                type: "error-text",
                value: "This call was not executed: the answer it was part of was cut off before it had a result.",
              },
            },
          ],
        },
        step: conversation.kept[1].step,
        turn: conversation.kept[0].turn,
        modelOnly: true,
      },
      {
        message: {
          role: "assistant",
          content: "This answer was cut off before it ended. Send another message to continue.",
        },
        turn: conversation.kept[0].turn,
      },
    ]);
    // Taking it up again adds nothing more, and the next turn is answered.
    await agent.resume();
    expect(conversation.kept).toHaveLength(4);
    expect((await agent.sendMessage("Go on", "chat", alice)).response).toBe("Shall I try again?");
    expect(requestsTo(model)[0].map(each => Object.keys(each)[0])).toEqual([
      "system",
      "user",
      "assistant",
      "tool",
      "assistant",
      "user",
    ]);
  });

  test("ends an answer that never began, so that the person is not left waiting for it", async () => {
    services();
    const conversation = keptConversation();
    const before = chatAgent(scripted("Hello."), { conversation }).agent;
    await before.sendMessage("Hello", "chat", alice);
    before.destroy();
    conversation.kept.splice(1);

    const { agent } = chatAgent(scripted("Hello again."), { conversation });
    await agent.resume();

    expect(conversation.kept.map(each => [each.message.role, each.turn === conversation.kept[0].turn])).toEqual([
      ["user", true],
      ["assistant", true],
    ]);
    expect(conversation.kept[1].message.content).toBe(
      "This answer was cut off before it ended. Send another message to continue."
    );
  });
});

describe("an agent whose conversation cannot be kept for a moment", () => {
  test("says nothing after a call whose result was not kept before the call has one, so the next turn is answered", async () => {
    services();
    const conversation = keptConversation();
    // Where the conversation is kept fails once: as the results of the first step's call are added.
    let appends = 0;
    const flaky: Conversation = {
      messages: conversation.messages,
      append: async message => {
        if (++appends === 3) throw new Error("the store is away");
        await conversation.append(message);
      },
    };
    const model = scripted({ tool: "delete_operator", input: { operatorId: "ghost" } }, "Done.", "Here again.");
    const { agent } = chatAgent(model, { conversation: flaky });

    const failed = await agent.sendMessage("Remove it", "chat", alice);

    expect(failed.error).toBe("the store is away");
    expect(agent.getState()).toBe(AgentState.AVAILABLE);
    // The call is given a result before the turn's end is said after it.
    expect(conversation.kept.map(each => [each.message.role, each.modelOnly ?? false])).toEqual([
      ["user", false],
      ["assistant", false],
      ["tool", true],
      ["assistant", false],
    ]);
    expect(conversation.kept[3].message.content).toBe("Error: the store is away");

    expect((await agent.sendMessage("Again", "chat", alice)).response).toBe("Done.");
    expect(requestsTo(model)[1]).toEqual([
      { system: "SYS" },
      { user: "Alice: Remove it" },
      { assistant: [{ call: "delete_operator", input: { operatorId: "ghost" } }] },
      {
        tool: [
          {
            result: "delete_operator",
            output: {
              type: "error-text",
              value: "This call was not executed: the answer it was part of was cut off before it had a result.",
            },
          },
        ],
      },
      { assistant: ["Error: the store is away"] },
      { user: "Alice: Again" },
    ]);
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

    expect(agent.sendMessage("Hello", "chat", alice)).rejects.toThrow("the store is away");
    await settled();

    expect(conversation.kept).toEqual([]);
    expect(agent.getState()).toBe(AgentState.AVAILABLE);
    away = false;
    expect((await agent.sendMessage("Hello", "chat", alice)).response).toBe("Hello.");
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
