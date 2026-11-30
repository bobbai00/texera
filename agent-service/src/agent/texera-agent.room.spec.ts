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
import { TexeraAgent, type TurnOptions } from "./texera-agent";

const WORKFLOW = 7;
const alice: TurnOptions = {
  token: "alice-token",
  author: { uid: 3, name: "Alice", email: "alice@example.com", role: "REGULAR" },
};
const bob: TurnOptions = {
  token: "bob-token",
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

/** The services the agent asks, faked: the room, the computing units of each person, and the rest. */
function services({ refuseChanges = false } = {}) {
  const state = {
    room: contentWith("op1"),
    asked: [] as { method: string; path: string; token: string; body?: any }[],
    /** The units each person's token lists. */
    units: { "alice-token": [4], "bob-token": [9] } as Record<string, number[]>,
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
function chatAgent(model: MockLanguageModelV4, { workflow = true } = {}) {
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
    const { agent } = chatAgent(scripted({ tool: "deleteOperator", input: { operatorId: "op1" } }, "Removed it."));

    const result = await agent.sendMessage("Remove the scan", "chat", alice);
    await settled();

    expect(result.response).toBe("Removed it.");
    const changes = state.asked.filter(each => each.path.endsWith("/changes"));
    expect(changes).toHaveLength(1);
    // What it started from, and what it made of it: the room makes only the difference.
    expect(changes[0].body.base.operators.map((each: any) => each.operatorID)).toEqual(["op1"]);
    expect(changes[0].body.content.operators).toEqual([]);
    expect(changes[0].token).toBe("alice-token");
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
      scripted({ tool: "deleteOperator", input: { operatorId: "ghost" } }, "Nothing to remove.")
    );

    await agent.sendMessage("Remove it", "chat", alice);
    await settled();

    const shown = state.asked.filter(each => each.path.endsWith("/presence")).map(each => each.body);
    expect(shown.at(0)).toEqual({ name: "Texera Agent", selection: [] });
    expect(shown.at(-1)).toBeNull();
  });

  test("undoes a change the room refuses, and tells the model so in place of the tool's word", async () => {
    services({ refuseChanges: true });
    const { agent } = chatAgent(scripted({ tool: "deleteOperator", input: { operatorId: "op1" } }, "I could not."));

    await agent.sendMessage("Remove the scan", "chat", alice);

    const [, tried] = agent.getAllSteps();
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
    const { agent } = chatAgent(
      scripted(
        { tool: "deleteOperator", input: { operatorId: "op1" } },
        { tool: "start_workflow", input: { name: "Screening" } },
        { tool: "deleteOperator", input: { operatorId: "op1" } },
        "Built it."
      ),
      { workflow: false }
    );

    const result = await agent.sendMessage("Build it", "chat", alice);
    await settled();

    expect(result.response).toBe("Built it.");
    const [refused, started, removed] = agent.getAllSteps().slice(1, 4);
    expect(refused.toolResults?.[0]).toMatchObject({
      output: expect.stringContaining("no workflow yet"),
      isError: true,
    });
    expect(refused.inputMessages?.[0]?.content).toContain(
      "# Now\n- This chat has no workflow yet. When the person asks you to build one, call start_workflow first."
    );
    expect(started.toolResults?.[0]).toMatchObject({ isError: false });
    expect(removed.toolResults?.[0]?.isError).toBe(false);
    // The workflow is made in the name of the person the agent answers, and is the agent's from then on.
    const made = state.asked.filter(each => each.path === "/api/workflow/create");
    expect(made).toMatchObject([{ method: "POST", token: "alice-token", body: { name: "Screening" } }]);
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
    const { agent, modelsFor } = chatAgent(scripted("Hello."));
    const picked = [{ kind: "model" as const, id: 1, name: "Onset-risk", ownerEmail: "alice@example.com" }];

    await agent.sendMessage("Apply this model", "chat", { ...bob, references: picked });

    expect(modelsFor).toEqual(["bob-token"]);
    expect(agent.getDelegateConfig()).toMatchObject({ userToken: "bob-token", userInfo: bob.author });
    expect(new Set(state.asked.filter(each => each.path.startsWith("/rooms/")).map(each => each.token))).toEqual(
      new Set(["bob-token"])
    );
    expect(agent.getAllSteps()[0]).toMatchObject({ role: "user", author: bob.author, references: picked });
    expect(agent.getAllSteps()[1].inputMessages?.[0]?.content).toContain("### User request (from Bob)");
  });

  test("ends its answer on a question: asking is not run, and the person's choice is their next message", async () => {
    services();
    const question = { question: "Where should this run?", options: [{ label: "Unit 4" }, { label: "A new unit" }] };
    const { agent } = chatAgent(scripted({ tool: "askUser", input: question }, "never said"));

    const result = await agent.sendMessage("Run it", "chat", alice);

    const steps = agent.getAllSteps();
    expect(steps).toHaveLength(2);
    expect(steps[1]).toMatchObject({
      isEnd: true,
      toolCalls: [{ toolName: "askUser", input: question }],
      toolResults: [],
    });
    expect(result.response).toBe("");
  });

  test("executes nothing before a computing unit is chosen, and says what to do about it", async () => {
    const state = services();
    const { agent } = chatAgent(scripted({ tool: "executeOperator", input: { operatorId: "op1" } }, "I need a unit."));

    await agent.sendMessage("Run it", "chat", alice);

    expect(agent.getAllSteps()[1].toolResults?.[0]).toMatchObject({
      output: expect.stringContaining("No computing unit is chosen"),
      isError: true,
    });
    expect(state.asked.some(each => each.path === "/api/executions")).toBe(false);
    expect(agent.getAllSteps()[2].inputMessages?.[0]?.content).toContain(
      `# Now\n- This chat builds the workflow with id ${WORKFLOW}.\n- No computing unit is chosen for this chat's executions yet.`
    );
  });

  test("executes for each person on a unit of theirs: one person's choice is not another's", async () => {
    services();
    const { agent } = chatAgent(
      scripted({ tool: "useComputingUnit", input: { computingUnitId: 4 } }, "Chosen.", "Hello.", "Hello again.")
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
    state.units["bob-token"] = [4, 9];
    const { agent } = chatAgent(
      scripted({ tool: "useComputingUnit", input: { computingUnitId: 4 } }, "Chosen.", "Hello.")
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
