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

// The agent of a chat: it answers each person in their own name, with the tools of the Texera MCP Server and its own,
// and keeps the conversation. The model is scripted, the MCP server is the stand-in, and the conversation is a list
// here, so that what is tested is what the agent asks of them, and in whose name.

import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import type { MockLanguageModelV4 } from "ai/test";
import type { ChatMessage } from "../chat/chat-store";
import { env } from "../config/env";
import { generated, modelOf, promptsTo, requestsTo, scripted, toolsTo } from "../testing/scripted-model";
import { tokenOf } from "../testing/stub-catalog";
import { type StubAnswer, type StubCall, StubMcpServer } from "../testing/stub-mcp-server";
import { AgentState, CHAT_MAX_STEPS } from "../types/agent";
import { ConversationMovedOn, CUT_OFF, cutOffStep, type Conversation } from "./conversation";
import { shippedSkills } from "./skills";
import { TexeraAgent, type TurnOptions } from "./texera-agent";

const CONVERSATION = 41;
const WORKFLOW = 7;
const alice: TurnOptions = {
  token: tokenOf(3, "Alice"),
  author: { uid: 3, name: "Alice", email: "alice@example.com", role: "REGULAR" },
};
const bob: TurnOptions = {
  token: tokenOf(4, "Bob"),
  author: { uid: 4, name: "Bob", email: "bob@example.com", role: "REGULAR" },
};

/** A conversation kept outside the agent, as a chat's is in the catalog: what it was given, in order. */
interface Kept extends Conversation {
  kept: ChatMessage[];
  /** What each append added. */
  appends: ChatMessage[][];
  workflows: number[];
  reads: number[];
}

function keptConversation(): Kept {
  const kept: ChatMessage[] = [];
  const conversation: Kept = {
    rid: CONVERSATION,
    kept,
    appends: [],
    workflows: [],
    reads: [],
    messages: async () => structuredClone(kept),
    append: async messages => {
      const added = structuredClone(messages).map((message, at) => ({ ...message, seq: kept.length + at + 1 }));
      conversation.appends.push(added);
      kept.push(...added);
      return structuredClone(added);
    },
    setWorkflow: async workflowId => void conversation.workflows.push(workflowId),
    recordRead: async resourceId => void conversation.reads.push(resourceId),
  };
  return conversation;
}

/** What a kept message says, in words, where it says any. */
const wordsOf = ({ message: { content } }: ChatMessage): string => (typeof content === "string" ? content : "");
const rolesOf = (messages: ChatMessage[]) => messages.map(({ message }) => message.role);

const settings = env as { TEXERA_MCP_ENDPOINT: string; AGENT_EXTERNAL_RESOURCES: boolean };
const deployed = { ...settings };
const servers: StubMcpServer[] = [];
const agents: TexeraAgent[] = [];
let network: ReturnType<typeof spyOn> | undefined;

/** The Texera MCP Server of a test: it answers the tools that are given here so, and any other with that it did it. */
function texera(answers: Record<string, (call: StubCall) => StubAnswer | Promise<StubAnswer>> = {}): StubMcpServer {
  const server = new StubMcpServer(undefined, call => answers[call.name]?.(call) ?? { text: `${call.name} done` });
  servers.push(server);
  settings.TEXERA_MCP_ENDPOINT = server.url;
  return server;
}

/** The services the agent's own tools ask, each by its path. Everything else reaches the network. */
function services(answers: Record<string, (init: RequestInit) => unknown>): void {
  const reach = globalThis.fetch;
  const answer = async (url: string | URL | Request, init: RequestInit = {}): Promise<Response> => {
    const found = answers[new URL(url instanceof Request ? url.url : String(url)).pathname];
    return found ? Response.json(found(init)) : reach(url, init);
  };
  network = spyOn(globalThis, "fetch").mockImplementation(answer as typeof fetch);
}

/** An agent in a chat, of the workflow or, with `workflow` false, of a chat started with no workflow. */
function chatAgent(
  model: MockLanguageModelV4,
  {
    workflow = true,
    conversation = keptConversation(),
    ...more
  }: { workflow?: boolean; conversation?: Conversation; maxSteps?: number } = {}
): TexeraAgent {
  const agent = new TexeraAgent({
    agentId: "chat-1",
    agentName: "Texera Agent",
    modelFor: () => model,
    conversation,
    delegate: { userToken: "creator-token", ...(workflow && { workflowId: WORKFLOW }) },
    ...more,
  });
  agents.push(agent);
  return agent;
}

beforeEach(() => {
  texera();
});
afterEach(() => {
  for (const agent of agents.splice(0)) agent.destroy();
  for (const server of servers.splice(0)) server.stop();
  Object.assign(settings, deployed);
  network?.mockRestore();
  network = undefined;
});

describe("an answer", () => {
  test("is given in the name of whoever wrote the message, who it reads the message as from", async () => {
    const model = scripted("Hello.");
    const conversation = keptConversation();
    const modelsFor: string[] = [];
    const agent = new TexeraAgent({
      agentId: "chat-1",
      agentName: "Texera Agent",
      modelFor: token => {
        modelsFor.push(token);
        return model;
      },
      conversation,
      delegate: { userToken: "creator-token", workflowId: WORKFLOW },
    });
    agents.push(agent);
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

    await agent.sendMessage("Apply this model", { ...bob, references: picked });

    expect(modelsFor).toEqual([bob.token]);
    expect(agent.getDelegateConfig()).toEqual({ userToken: bob.token, workflowId: WORKFLOW });
    expect(requestsTo(model)[0]).toEqual([
      {
        user:
          "Bob: Apply this model\n\n" +
          "Picked to go with this message:\n" +
          '- model Onset-risk (rid 1, owner: alice@example.com), newest version: vno 1 "v1 - fitted"\n' +
          "- dataset Cohort (rid 2, owner: bob@example.com)",
      },
    ]);
    // What is kept is the message as it was written, with who sent it and what they picked: the model's reading of it
    // is made from these.
    expect(conversation.kept).toEqual([
      {
        message: { role: "user", content: "Apply this model" },
        sender: { uid: 4, name: "Bob" },
        shown: { references: picked },
        sentAt: expect.any(Number),
        step: expect.any(String),
        turn: expect.any(String),
        seq: 1,
      },
      {
        message: { role: "assistant", content: [expect.objectContaining({ type: "text", text: "Hello." })] },
        sentAt: expect.any(Number),
        step: expect.any(String),
        turn: conversation.kept[0].turn,
        seq: 2,
      },
    ]);
    // What they picked is what the conversation read.
    expect(conversation.reads).toEqual([1, 2]);
  });

  test("to a message about an operation reads it as about that operation, which is no read of the conversation", async () => {
    const model = scripted("I will change it.");
    const conversation = keptConversation();
    const densities = {
      kind: "operator" as const,
      workflowId: WORKFLOW,
      operatorId: "op6",
      name: "Calculate densities",
      operatorType: "PythonUDFV2",
    };

    await chatAgent(model, { conversation }).sendMessage("Also give the density of both sides together.", {
      ...bob,
      references: [densities],
    });

    expect(requestsTo(model)[0]).toEqual([
      {
        user:
          "Bob: Also give the density of both sides together.\n\n" +
          'This message is about the operation "Calculate densities" (id op6, type PythonUDFV2) of this chat\'s workflow.',
      },
    ]);
    expect(conversation.reads).toEqual([]);
  });

  test("begins each request with the one before it, across steps and turns, whoever writes", async () => {
    const workflowRead = JSON.stringify({ workflow: WORKFLOW, resources: [], operations: [] });
    texera({ get_workflow: () => ({ text: workflowRead }) });
    const readIt = { tool: "get_workflow", input: { rid: WORKFLOW } };
    const deleteIt = { tool: "edit_workflow", input: { rid: WORKFLOW, delete: ["op1"] } };
    const model = scripted(readIt, deleteIt, "Removed it.", readIt, "It is empty now.");
    const conversation = keptConversation();
    const agent = chatAgent(model, { conversation });

    await agent.sendMessage("Remove the scan", alice);
    await agent.sendMessage("What is in it now?", bob);

    const requests = requestsTo(model);
    expect(requests).toHaveLength(5);
    // Nothing that was sent is changed or left out: a provider's cache of one request serves the next.
    for (let at = 1; at < requests.length; at++) {
      expect(requests[at].slice(0, requests[at - 1].length)).toEqual(requests[at - 1]);
    }
    expect(new Set(model.doGenerateCalls.map(({ tools }) => JSON.stringify(tools))).size).toBe(1);
    expect(new Set(promptsTo(model)).size).toBe(1);

    // The last holds the whole conversation as native messages, and nothing besides.
    expect(requests[4]).toEqual([
      { user: "Alice: Remove the scan" },
      { assistant: [{ call: "get_workflow", input: { rid: WORKFLOW } }] },
      { tool: [{ result: "get_workflow", output: workflowRead }] },
      { assistant: [{ call: "edit_workflow", input: { rid: WORKFLOW, delete: ["op1"] } }] },
      { tool: [{ result: "edit_workflow", output: "edit_workflow done" }] },
      { assistant: ["Removed it."] },
      { user: "Bob: What is in it now?" },
      { assistant: [{ call: "get_workflow", input: { rid: WORKFLOW } }] },
      { tool: [{ result: "get_workflow", output: workflowRead }] },
    ]);
    // A step's messages are kept together, and a person's message and every step of the answer to it are one turn.
    expect(conversation.appends.map(rolesOf)).toEqual([
      ["user"],
      ["assistant", "tool"],
      ["assistant", "tool"],
      ["assistant"],
      ["user"],
      ["assistant", "tool"],
      ["assistant"],
    ]);
    expect(new Set(conversation.kept.slice(0, 6).map(({ turn }) => turn)).size).toBe(1);
    expect(new Set(conversation.kept.map(({ turn }) => turn)).size).toBe(2);
    expect(new Set(conversation.kept.map(({ step }) => step)).size).toBe(conversation.appends.length);
  });

  test("lets the model write several calls in a step", async () => {
    const model = scripted("Hello.");

    await chatAgent(model).sendMessage("Hi", alice);

    expect(model.doGenerateCalls[0]).toMatchObject({
      temperature: 0.2,
      providerOptions: { openai: { parallelToolCalls: true } },
    });
  });

  test("tells each step once it is kept, with the turn that is under way", async () => {
    const conversation = keptConversation();
    const agent = chatAgent(scripted({ tool: "get_workflow", input: { rid: 7 } }, "Done."), { conversation });
    const told: { roles: string[]; kept: number; turn?: string }[] = [];
    agent.setStepCallback(messages =>
      told.push({ roles: rolesOf(messages), kept: conversation.kept.length, turn: agent.getTurnInProgress() })
    );

    await agent.sendMessage("Read it", alice);

    const { turn } = conversation.kept[0];
    expect(told).toEqual([
      { roles: ["user"], kept: 1, turn },
      { roles: ["assistant", "tool"], kept: 3, turn },
      { roles: ["assistant"], kept: 4, turn },
    ]);
    expect(agent.getTurnInProgress()).toBeUndefined();
  });

  test("ends on a question: asking is not executed, and the person's choice is their next message", async () => {
    const question = { question: "Which cohort?", options: [{ label: "2023" }, { label: "2024" }] };
    const model = scripted({ tool: "ask_user", input: question }, "2024, then.");
    const agent = chatAgent(model);

    await agent.sendMessage("Load the cohort", alice);
    // The model was asked once: the question ended its answer.
    expect(requestsTo(model)).toHaveLength(1);
    expect(agent.getState()).toBe(AgentState.AVAILABLE);

    await agent.sendMessage("2024", alice);
    // The model then reads its question as asked, with its choices, and not as a call that failed.
    expect(requestsTo(model)[1]).toEqual([
      { user: "Alice: Load the cohort" },
      { assistant: [{ call: "ask_user", input: question }] },
      {
        tool: [{ result: "ask_user", output: "The person was asked. Their answer is their next message." }],
      },
      { user: "Alice: 2024" },
    ]);
  });
});

describe("the tools of an agent", () => {
  /** The tools the model of an answer was given, by name. */
  const toolsGiven = async (options: { workflow?: boolean } = {}) => {
    const model = scripted("Hello.");
    await chatAgent(model, options).sendMessage("Hi", alice);
    return toolsTo(model)[0];
  };
  const own = [
    // The loop's own.
    "load_skill",
    "ask_user",
    // The person's datasets and models.
    "list_resources",
    "describe_resource",
    "read_file",
    "keep_as_dataset",
    // The chat's workflow, to start where it has none, and where it is executed.
    "start_workflow",
    "list_computing_units",
    "use_computing_unit",
    "create_computing_unit",
  ];
  const externalResources = ["add_external_resource", "list_external_resource_files", "read_external_resource_file"];
  /** Those of the Texera MCP Server, but for the ones of the external resources. */
  const texeras = [
    "get_workflow",
    "edit_workflow",
    "list_operator_types",
    "get_operator_schemas",
    "execute_workflow",
    "get_execution",
    "read_execution_result",
    "list_operator_executions",
    "get_operator_execution_history",
    "list_versions",
    "list_access",
    "share_resource",
    "unshare_resource",
    "find_user",
    "get_conversation_resources",
    "list_environments",
    "get_environment_version",
    "create_environment",
  ];

  test("are its own and those of the Texera MCP Server, but for starting a workflow in a chat that has one", async () => {
    settings.AGENT_EXTERNAL_RESOURCES = false;

    const given = await toolsGiven({ workflow: false });

    expect(given.slice(0, own.length)).toEqual(own);
    expect(given.slice(own.length).sort()).toEqual([...texeras].sort());
    expect(await toolsGiven()).toEqual(given.filter(name => name !== "start_workflow"));
  });

  test("are those of the external resources too, on a deployment that has them", async () => {
    settings.AGENT_EXTERNAL_RESOURCES = true;

    expect((await toolsGiven({ workflow: false })).sort()).toEqual([...own, ...texeras, ...externalResources].sort());
  });

  test("go with a prompt that says which chat and which workflow it is in, and which skills it has", async () => {
    settings.AGENT_EXTERNAL_RESOURCES = false;
    const model = scripted("Hello.");

    await chatAgent(model).sendMessage("Hi", alice);

    const [prompt] = promptsTo(model);
    expect(prompt).toContain(`the conversation with rid ${CONVERSATION}`);
    expect(prompt).toContain(`This chat builds the workflow with rid ${WORKFLOW}`);
    // The skills it has the tools for: none on repositories, nor on the literature, on this deployment.
    for (const { name, description } of shippedSkills()) {
      const has = !["repositories", "literature-review"].includes(name);
      expect([name, prompt.includes(`- ${name}: ${description}`)]).toEqual([name, has]);
    }
  });

  test("answer with words, beside which the chat is told what it draws from", async () => {
    const edited = {
      workflow: WORKFLOW,
      version: 12,
      operations: [
        { id: "op2", operatorType: "Filter", name: "Adults", reads: {}, results: [] },
        { id: "op3", operatorType: "Limit", reads: {}, results: [] },
      ],
      takenOff: [],
    };
    texera({ edit_workflow: () => ({ text: JSON.stringify(edited) }) });
    const model = scripted({ tool: "edit_workflow", input: { rid: WORKFLOW, delete: ["op1"] } }, "Removed it.");
    const conversation = keptConversation();

    await chatAgent(model, { conversation }).sendMessage("Remove the scan", alice);

    const text = JSON.stringify(edited);
    expect(requestsTo(model)[1].at(-1)).toEqual({ tool: [{ result: "edit_workflow", output: text }] });
    // It is kept beside the message the model reads, and is not in it.
    const results = conversation.kept[2];
    const operations = [
      { id: "op2", name: "Adults" },
      { id: "op3", name: "Limit" },
    ];
    expect(results.shown).toEqual({
      outputs: { "call-1": { workflow: { id: WORKFLOW, version: 12 }, operations, text } },
    });
    expect(JSON.stringify(results.message)).not.toContain('"id":7');
  });

  test("load a skill once, whose instructions the model reads from then on", async () => {
    const model = scripted({ tool: "load_skill", input: { name: "computing-units" } }, "I know how.", "Still do.");
    const agent = chatAgent(model);

    await agent.sendMessage("Where can this be executed?", alice);
    await agent.sendMessage("And now?", alice);

    const { instructions } = shippedSkills().find(({ name }) => name === "computing-units")!;
    expect(requestsTo(model)[2]).toContainEqual({ tool: [{ result: "load_skill", output: instructions }] });
  });

  test("say which skills there are to a model that asks for one that is not", async () => {
    settings.AGENT_EXTERNAL_RESOURCES = false;
    const model = scripted({ tool: "load_skill", input: { name: "cooking" } }, "No such skill.");

    await chatAgent(model).sendMessage("Cook something", alice);

    expect(requestsTo(model)[1].at(-1)!.tool![0].output).toBe(
      '[ERROR] There is no skill named "cooking". Your skills are: charts, computing-units, exploring-resources, ' +
        "importing-data, operator-feedback, python-udf, r-udf, reading-results, sharing, texera-workflows, using-models."
    );
  });

  test("are missing while the Texera MCP Server is away: the answer says so, and the next message tries again", async () => {
    servers[0].stop();
    const conversation = keptConversation();
    const model = scripted("Hello.");
    const agent = chatAgent(model, { conversation });

    await agent.sendMessage("Hi", alice);
    expect(conversation.kept.map(wordsOf)).toEqual([
      "Hi",
      "Error: The Texera MCP Server could not be reached, which the agent works on workflows with.",
    ]);
    expect(model.doGenerateCalls).toHaveLength(0);

    texera();
    await agent.sendMessage("Hi again", alice);
    expect(model.doGenerateCalls).toHaveLength(1);
    expect(conversation.kept).toHaveLength(4);
  });
});

describe("a request to the Texera MCP Server", () => {
  test("says whose message it is made for, in which chat, by which agent, and how it goes about it", async () => {
    const server = texera();
    const readIt = { tool: "get_workflow", input: { rid: WORKFLOW } };
    const agent = chatAgent(scripted(readIt, "Read it.", readIt, "Read it again."));

    await agent.sendMessage("Read it", { ...alice, mode: "manual" });
    await agent.sendMessage("Again", bob);

    const from = { agent: "Texera Agent", conversation: String(CONVERSATION) };
    expect(server.calls).toEqual([
      {
        name: "get_workflow",
        arguments: { rid: WORKFLOW },
        authorization: `Bearer ${alice.token}`,
        mode: "manual",
        message: "1",
        ...from,
      },
      // The second message is the fifth of the conversation: the first answer is a call, its result and words.
      {
        name: "get_workflow",
        arguments: { rid: WORKFLOW },
        authorization: `Bearer ${bob.token}`,
        mode: "auto",
        message: "5",
        ...from,
      },
    ]);
  });

  test("is made anew in the mode the person turns to while the answer is under way", async () => {
    const server = texera();
    const agent = chatAgent(
      modelOf(step => {
        if (step === 2) agent.setMode("auto");
        return generated(step, step < 3 ? { tool: "get_workflow", input: { rid: WORKFLOW } } : "Done.");
      })
    );

    await agent.sendMessage("Read it twice", { ...alice, mode: "manual" });

    expect(server.calls.map(({ mode }) => mode)).toEqual(["manual", "auto"]);
  });
});

describe("where the person approves what the agent does", () => {
  const share = { tool: "share_resource", input: { kind: "workflows", rid: WORKFLOW, uid: 4, privilege: "READ" } };

  test("sharing something waits for them, and goes on or not as they say", async () => {
    const server = texera();
    const model = scripted(share, "Shared.", share, "Not shared.");
    const agent = chatAgent(model);
    const asked: (string | undefined)[] = [];
    let pick = 0;
    agent.setAskingCallback(() => {
      const asking = agent.getAsking();
      asked.push(asking?.question);
      if (asking) expect(agent.decide(asking.id, pick)).toBe(true);
    });

    await agent.sendMessage("Share it with Bob", { ...alice, mode: "manual" });
    expect(server.calls).toHaveLength(1);
    // The question is told as it is asked, and once it is answered.
    expect(asked).toEqual(['Go on with "share resource"?', undefined]);

    pick = 1;
    await agent.sendMessage("Share it again", { ...alice, mode: "manual" });
    expect(server.calls).toHaveLength(1);
    expect(requestsTo(model)[3].at(-1)!.tool![0].output).toStartWith("[ERROR] Nothing was done");
  });

  test("an execution is waited for until it is approved and over, and nothing is asked in the chat for it", async () => {
    const states = ["waiting", "waiting", "completed"];
    const execution = () => ({ text: JSON.stringify({ eid: 57, workflow: WORKFLOW, state: states.shift() }) });
    const server = texera({ execute_workflow: execution, get_execution: execution });
    const model = scripted({ tool: "execute_workflow", input: { rid: WORKFLOW, computingUnit: 4 } }, "Executed it.");
    const conversation = keptConversation();
    const agent = chatAgent(model, { conversation });
    let asked = false;
    agent.setAskingCallback(() => (asked = true));

    await agent.sendMessage("Execute it", { ...alice, mode: "manual" });

    expect(asked).toBe(false);
    expect(server.calls.map(({ name }) => name)).toEqual(["execute_workflow", "get_execution", "get_execution"]);
    const text = JSON.stringify({ eid: 57, workflow: WORKFLOW, state: "completed" });
    expect(requestsTo(model)[1].at(-1)).toEqual({ tool: [{ result: "execute_workflow", output: text }] });
    expect(conversation.kept[2].shown).toEqual({
      outputs: { "call-1": { execution: { id: 57, state: "completed" }, text } },
    });
  });

  test("a stop ends the wait for an execution, which stays as it is", async () => {
    const waiting = { text: JSON.stringify({ eid: 57, workflow: WORKFLOW, state: "waiting" }) };
    const conversation = keptConversation();
    const agent = chatAgent(scripted({ tool: "execute_workflow", input: { rid: WORKFLOW, computingUnit: 4 } }), {
      conversation,
    });
    const server = texera({
      execute_workflow: () => waiting,
      get_execution: async () => {
        agent.stop();
        await new Promise(resolve => setTimeout(resolve, 20));
        return waiting;
      },
    });

    await agent.sendMessage("Execute it", { ...alice, mode: "manual" });

    expect(server.calls.map(({ name }) => name)).toEqual(["execute_workflow", "get_execution"]);
    expect(conversation.kept.map(wordsOf).at(-1)).toBe("Generation stopped by user.");
    expect(agent.getState()).toBe(AgentState.AVAILABLE);
  });
});

describe("several tool calls in one step", () => {
  const readIt = { tool: "get_workflow", input: { rid: WORKFLOW } };
  const editIt = { tool: "edit_workflow", input: { rid: WORKFLOW, delete: ["op1"] } };

  /** A server that takes a moment for each call, and says how many were under way at once at the most. */
  function slowly() {
    let underWay = 0;
    let most = 0;
    const answer = async ({ name }: StubCall) => {
      most = Math.max(most, ++underWay);
      await new Promise(resolve => setTimeout(resolve, 5));
      underWay--;
      return { text: `${name} done` };
    };
    const server = texera({ get_workflow: answer, edit_workflow: answer });
    return { server, most: () => most };
  }

  test("are executed at the same time where they only look something up", async () => {
    const { server, most } = slowly();

    await chatAgent(scripted([readIt, readIt, readIt], "Done.")).sendMessage("Read it three times", alice);

    expect(server.calls).toHaveLength(3);
    expect(most()).toBe(3);
  });

  test("are executed one after another around one that changes something", async () => {
    const { server, most } = slowly();
    const model = scripted([readIt, editIt, readIt], "Done.");

    await chatAgent(model).sendMessage("Read, change, read", alice);

    expect(server.calls.map(({ name }) => name)).toEqual(["get_workflow", "edit_workflow", "get_workflow"]);
    expect(most()).toBe(1);
    // The model reads the results in the order of its calls.
    expect(
      requestsTo(model)[1]
        .at(-1)!
        .tool!.map(({ result }) => result)
    ).toEqual(["get_workflow", "edit_workflow", "get_workflow"]);
  });

  test("go on after one of them failed", async () => {
    const server = texera({ edit_workflow: () => ({ text: "The workflow has no op1. (400)", isError: true }) });
    const model = scripted([editIt, readIt], "Done.");

    await chatAgent(model).sendMessage("Change, read", alice);

    expect(server.calls).toHaveLength(2);
    expect(
      requestsTo(model)[1]
        .at(-1)!
        .tool!.map(({ output }) => output)
    ).toEqual(["[ERROR] The workflow has no op1. (400)", "get_workflow done"]);
  });

  test("are not kept waiting by a call of an earlier answer that was never executed", async () => {
    // The first response is cut off at the output limit: the SDK tells the agent of its call, and executes none.
    const server = texera();
    const model = modelOf(step =>
      step === 1 ? generated(step, editIt, "length") : generated(step, step === 2 ? editIt : "Done.")
    );
    const agent = chatAgent(model);

    await agent.sendMessage("Change it", alice);
    expect(server.calls).toEqual([]);
    await agent.sendMessage("Again", alice);

    expect(server.calls).toHaveLength(1);
    // The call has no result, which a conversation is refused for: the model reads that it was not executed.
    expect(requestsTo(model)[1].slice(-2)).toEqual([
      {
        tool: [
          {
            result: "edit_workflow",
            output: 'This call was not executed: the response that made it ended with finish reason "length".',
          },
        ],
      },
      { user: "Alice: Again" },
    ]);
  });
});

describe("the step limit", () => {
  const readIt = { tool: "get_workflow", input: { rid: WORKFLOW } };
  const notice = (limit: string) =>
    `I stopped because I reached the limit of ${limit} for one message, so the task may be unfinished. ` +
    "Send another message to continue.";
  /** What the conversation says in words, after an answer of this model with this limit. */
  const saidWith = async (maxSteps: number | undefined, model: MockLanguageModelV4) => {
    const conversation = keptConversation();
    await chatAgent(model, { conversation, maxSteps }).sendMessage("go", alice);
    return conversation.kept.map(wordsOf).filter(Boolean);
  };

  test("closes an answer that it cut short with a step that says so, which the next one reads", async () => {
    const model = scripted(readIt);
    const agent = chatAgent(model, { maxSteps: 3 });

    await agent.sendMessage("go", alice);
    await agent.sendMessage("continue", alice);

    expect(requestsTo(model)[3].slice(-2)).toEqual([{ assistant: [notice("3 steps")] }, { user: "Alice: continue" }]);
  });

  test("is a whole task's where none is given, and is said in the singular for one step", async () => {
    const model = scripted(readIt);

    expect(await saidWith(undefined, model)).toEqual(["go", notice(`${CHAT_MAX_STEPS} steps`)]);
    expect(model.doGenerateCalls).toHaveLength(CHAT_MAX_STEPS);
    expect(await saidWith(1, scripted(readIt))).toEqual(["go", notice("1 step")]);
  });

  test("says nothing of an answer that ended by itself on the last step it had", async () => {
    expect(await saidWith(3, scripted(readIt, readIt, "Done."))).toEqual(["go"]);
    // Nor of one whose last call was cut off: it would have ended there under any limit.
    expect(
      await saidWith(
        1,
        modelOf(step => generated(step, readIt, "length"))
      )
    ).toEqual(["go"]);
  });

  test("holds for a provider that calls a tool call's end a plain stop", async () => {
    // The AI SDK goes on whenever a step's calls were executed, whatever finish reason the provider gave.
    expect(
      await saidWith(
        2,
        modelOf(step => generated(step, readIt, "stop"))
      )
    ).toEqual(["go", notice("2 steps")]);
  });
});

describe("a stop", () => {
  const readIt = { tool: "get_workflow", input: { rid: WORKFLOW } };
  const stopped = "Generation stopped by user.";

  test.each([
    ["before the limit", 1],
    // The AI SDK then returns normally, since no further call of the model sees the abort.
    ["on the last step the answer has", 2],
  ])("%s ends the answer there, and the next one reads that it was stopped", async (_when, at) => {
    const server = texera();
    const conversation = keptConversation();
    const model = modelOf(step => {
      if (step === at) agent.stop();
      return generated(step, step <= at ? readIt : "ok");
    });
    const agent = chatAgent(model, { conversation, maxSteps: 2 });

    await agent.sendMessage("go", alice);

    expect(model.doGenerateCalls).toHaveLength(at);
    // The call of the step that was stopped is not made, and what the steps before it did stays.
    expect(server.calls).toHaveLength(at - 1);
    expect(conversation.kept.map(wordsOf).at(-1)).toBe(stopped);
    expect(agent.getState()).toBe(AgentState.AVAILABLE);

    await agent.sendMessage("next", alice);
    expect(requestsTo(model)[at].slice(-3)).toEqual([
      {
        tool: [
          {
            result: "get_workflow",
            output: "AbortError: This call was not executed: the answer was stopped before its turn came.",
          },
        ],
      },
      { assistant: [stopped] },
      { user: "Alice: next" },
    ]);
  });

  test("is what an answer ended with, whatever failed as it was stopped", async () => {
    const conversation = keptConversation();
    const agent = chatAgent(
      modelOf(() => {
        agent.stop();
        throw new Error("the provider hung up");
      }),
      { conversation }
    );

    await agent.sendMessage("hi", alice);

    expect(conversation.kept.map(wordsOf)).toEqual(["hi", stopped]);
  });

  test("is what a provider's error named AbortError says", async () => {
    // Providers signal cancellation by name rather than by type, so the name is what has to be read.
    const conversation = keptConversation();
    const model = modelOf(() => {
      throw Object.assign(new Error("boom"), { name: "AbortError" });
    });

    await chatAgent(model, { conversation }).sendMessage("hi", alice);

    expect(conversation.kept.map(wordsOf)).toEqual(["hi", stopped]);
  });

  test("of an agent that answers nothing does nothing", async () => {
    const conversation = keptConversation();
    const agent = chatAgent(scripted("Hello."), { conversation });

    agent.stop();
    expect(agent.getState()).toBe(AgentState.AVAILABLE);
    await agent.sendMessage("hi", alice);

    expect(rolesOf(conversation.kept)).toEqual(["user", "assistant"]);
    expect(conversation.kept.map(wordsOf)).not.toContain(stopped);
  });

  test("comes with the end of the agent, which tells nobody of its steps any more", async () => {
    const server = texera();
    const model = modelOf(step => {
      agent.destroy();
      return generated(step, readIt);
    });
    const agent = chatAgent(model);
    const told: string[] = [];
    agent.setStepCallback(messages => told.push(...rolesOf(messages)));

    await agent.sendMessage("go", alice);

    expect(model.doGenerateCalls).toHaveLength(1);
    expect(server.calls).toEqual([]);
    expect(told).toEqual(["user"]);
  });
});

describe("an answer that fails", () => {
  test.each([
    ["an error", new Error("model exploded"), "model exploded"],
    ["a string", "just a string", "just a string"],
    ["nothing", undefined, "undefined"],
  ])("with %s says so in the conversation, which the next answer reads", async (_what, thrown, said) => {
    const model = modelOf(step => {
      if (step === 1) throw thrown;
      return generated(step, "ok");
    });
    const agent = chatAgent(model);

    await agent.sendMessage("one", alice);
    expect(agent.getState()).toBe(AgentState.AVAILABLE);
    await agent.sendMessage("two", alice);

    expect(requestsTo(model)[1]).toEqual([
      { user: "Alice: one" },
      { assistant: [`Error: ${said}`] },
      { user: "Alice: two" },
    ]);
  });

  test("before its model is there leaves the agent there for the next message", async () => {
    const conversation = keptConversation();
    const model = scripted("Hello.");
    let away = true;
    const agent = new TexeraAgent({
      agentId: "chat-2",
      agentName: "Texera Agent",
      modelFor: () => {
        if (away) throw new Error("no model for this key");
        return model;
      },
      conversation,
      delegate: { userToken: "creator-token" },
    });
    agents.push(agent);

    await agent.sendMessage("Hi", alice);
    away = false;
    await agent.sendMessage("Hi again", alice);

    expect(conversation.kept.map(wordsOf).slice(0, 3)).toEqual(["Hi", "Error: no model for this key", "Hi again"]);
    expect(model.doGenerateCalls).toHaveLength(1);
  });
});

test("a second message while one is answered is refused, and not interleaved with it", async () => {
  let release = () => {};
  const gate = new Promise<void>(resolve => (release = resolve));
  const conversation = keptConversation();
  const agent = chatAgent(
    modelOf(async step => {
      await gate;
      return generated(step, "Hello.");
    }),
    { conversation }
  );
  expect(agent.getState()).toBe(AgentState.AVAILABLE);

  const first = agent.sendMessage("first", alice);
  expect(agent.getState()).toBe(AgentState.GENERATING);
  await expect(agent.sendMessage("second", bob)).rejects.toThrow("busy");

  release();
  await first;
  expect(agent.getState()).toBe(AgentState.AVAILABLE);
  expect(rolesOf(conversation.kept)).toEqual(["user", "assistant"]);
});

describe("an agent that takes up a conversation another one left", () => {
  /** A conversation whose answer stopped after its first messages, as when the service stops under it. */
  async function cutOffAfter(messages: number): Promise<Kept> {
    const conversation = keptConversation();
    const before = chatAgent(scripted({ tool: "get_workflow", input: { rid: WORKFLOW } }, "never said"), {
      conversation,
    });
    await before.sendMessage("Read it", alice);
    before.destroy();
    conversation.kept.splice(messages);
    conversation.appends.splice(0);
    return conversation;
  }

  test("goes on from the same messages", async () => {
    const conversation = keptConversation();
    const first = scripted({ tool: "get_workflow", input: { rid: WORKFLOW } }, "Read it.");
    const before = chatAgent(first, { conversation });
    await before.sendMessage("Read it", alice);
    before.destroy();

    const second = scripted("Hello again.");
    await chatAgent(second, { conversation }).sendMessage("Are you there?", alice);

    expect(requestsTo(second)[0]).toEqual([
      ...requestsTo(first)[1],
      { assistant: ["Read it."] },
      { user: "Alice: Are you there?" },
    ]);
  });

  test("ends an answer that was cut off before the next message, and gives the calls it left without a result one", async () => {
    const conversation = await cutOffAfter(2);
    const [asked, called] = conversation.kept;
    const model = scripted("Shall I try again?", "Yes?");
    const agent = chatAgent(model, { conversation });
    // Nothing is added by taking it up, so that someone who may only read the chat can open it.
    expect(conversation.appends).toEqual([]);

    await agent.sendMessage("Go on", alice);

    expect(conversation.appends.map(rolesOf)).toEqual([["tool", "assistant"], ["user"], ["assistant"]]);
    expect(conversation.kept.slice(2, 4)).toMatchObject([
      {
        message: {
          role: "tool",
          content: [
            {
              toolCallId: "call-1",
              toolName: "get_workflow",
              output: {
                type: "error-text",
                value: "This call was not executed: the answer it was part of was cut off before it had a result.",
              },
            },
          ],
        },
        // The call's result is part of the step that made the call, and only the model reads it.
        step: called.step,
        turn: asked.turn,
        modelOnly: true,
      },
      // How the answer ended is a step of its own, the one the chat showed before anything wrote it.
      { message: { role: "assistant", content: CUT_OFF }, step: cutOffStep(asked.turn), turn: asked.turn },
    ]);
    expect(conversation.kept[4].turn).not.toBe(asked.turn);
    // An answer that ended is not ended again by the turn after it.
    await agent.sendMessage("And again", alice);
    expect(conversation.kept.map(wordsOf).filter(words => words === CUT_OFF)).toHaveLength(1);
  });

  test("ends an answer that never began before the next message, so that it does not read as answered by it", async () => {
    const conversation = await cutOffAfter(1);
    const [asked] = conversation.kept;

    await chatAgent(scripted("Hello."), { conversation }).sendMessage("Are you there?", bob);

    expect(conversation.kept.map(each => [each.message.role, each.turn === asked.turn])).toEqual([
      ["user", true],
      ["assistant", true],
      ["user", false],
      ["assistant", false],
    ]);
    expect(wordsOf(conversation.kept[1])).toBe(CUT_OFF);
  });
});

describe("an agent whose conversation cannot be kept for a moment", () => {
  /** A conversation the `at`-th append to which fails with this. */
  const failingAt = (at: number, error: Error) => {
    const conversation = keptConversation();
    const { append } = conversation;
    let appends = 0;
    conversation.append = async messages => {
      if (++appends === at) throw error;
      return append(messages);
    };
    return conversation;
  };
  const readIt = { tool: "get_workflow", input: { rid: WORKFLOW } };

  test("keeps none of a step whose messages could not be kept, says how the answer ended, and answers the next", async () => {
    // It fails as the first step of the answer, its call and the result, is added.
    const conversation = failingAt(2, new Error("the store is away"));
    const model = scripted(readIt, "Here again.");
    const agent = chatAgent(model, { conversation });

    await agent.sendMessage("Read it", alice);

    // The model was asked once: the step that could not be kept ended the answer. A step's messages are kept together
    // or not at all, so no call is left without its result.
    expect(model.doGenerateCalls).toHaveLength(1);
    expect(conversation.kept.map(wordsOf)).toEqual(["Read it", "Error: the store is away"]);

    await agent.sendMessage("Again", alice);
    expect(rolesOf(conversation.kept)).toEqual(["user", "assistant", "user", "assistant"]);
  });

  test("stops where it is when someone else added to the conversation meanwhile, and adds nothing after theirs", async () => {
    // The second step of the answer finds that the conversation holds more than the agent knew of.
    const conversation = failingAt(3, new ConversationMovedOn());
    const agent = chatAgent(scripted(readIt, "Done.", "Here again."), { conversation });
    const told: string[] = [];
    agent.setStepCallback(messages => told.push(...rolesOf(messages)));

    await expect(agent.sendMessage("Read it", alice)).rejects.toBeInstanceOf(ConversationMovedOn);

    // What it had added stays, and nothing is added after: neither the step that came too late, nor how the answer
    // ended. No one is told a step that is not kept.
    expect(rolesOf(conversation.kept)).toEqual(["user", "assistant", "tool"]);
    expect(told).toEqual(["user", "assistant", "tool"]);
    expect(agent.getState()).toBe(AgentState.AVAILABLE);
    // The next message first ends the answer that stopped.
    await agent.sendMessage("Again", alice);
    expect(wordsOf(conversation.kept[3])).toBe(CUT_OFF);
    expect(rolesOf(conversation.kept).slice(3)).toEqual(["assistant", "user", "assistant"]);
  });

  test("adds nothing to a conversation it cannot read, and is there for the next message", async () => {
    const conversation = keptConversation();
    const { messages } = conversation;
    conversation.messages = async () => {
      throw new Error("the store is away");
    };
    const agent = chatAgent(scripted("Hello."), { conversation });

    await expect(agent.sendMessage("Hello", alice)).rejects.toThrow("the store is away");
    expect(conversation.kept).toEqual([]);
    expect(agent.getState()).toBe(AgentState.AVAILABLE);

    conversation.messages = messages;
    await agent.sendMessage("Hello", alice);
    expect(rolesOf(conversation.kept)).toEqual(["user", "assistant"]);
  });
});

describe("what an agent does for its conversation", () => {
  const start = { tool: "start_workflow", input: { name: "Screening" } };

  test("a workflow it starts is made as the person, and is the conversation's before the agent builds on it", async () => {
    const made: RequestInit[] = [];
    services({
      "/api/workflow/create": init => {
        made.push(init);
        return { workflow: { wid: WORKFLOW, name: "Screening" } };
      },
    });
    const conversation = keptConversation();
    const model = scripted(start, "Started.", start, "It is there already.");
    const agent = chatAgent(model, { workflow: false, conversation });

    await agent.sendMessage("Build it", alice);

    expect(made).toHaveLength(1);
    expect(made[0].headers).toMatchObject({
      Authorization: `Bearer ${alice.token}`,
      "Texera-Conversation": String(CONVERSATION),
    });
    expect(conversation.workflows).toEqual([WORKFLOW]);
    expect(agent.getDelegateConfig()).toMatchObject({ workflowId: WORKFLOW, workflowName: "Screening" });
    expect(requestsTo(model)[1].at(-1)!.tool![0].output).toBe(
      "Started the workflow Screening (rid 7). It is empty: add its operations."
    );
    // The chat has its workflow from then on.
    await agent.sendMessage("Build another", alice);
    expect(made).toHaveLength(1);
  });

  test("a workflow the conversation could not be given is not built on", async () => {
    services({ "/api/workflow/create": () => ({ workflow: { wid: WORKFLOW, name: "Screening" } }) });
    const conversation = keptConversation();
    conversation.setWorkflow = async () => {
      throw new Error("the catalog is away");
    };
    const model = scripted(start, "It did not work.");
    const agent = chatAgent(model, { workflow: false, conversation });

    await agent.sendMessage("Build it", alice);

    expect(requestsTo(model)[1].at(-1)!.tool![0].output).toBe("[ERROR] the catalog is away");
    expect(agent.getDelegateConfig().workflowId).toBeUndefined();
  });

  const describeIt = (name: string) => ({ tool: "describe_resource", input: { kind: "model", name } });
  const models = {
    "/api/model/list": () => [
      {
        model: { mid: 26, name: "Onset-risk", description: "Who develops diabetes" },
        ownerEmail: "alice@example.com",
      },
    ],
    "/api/model/26/version/list": () => [],
  };

  test("what it opens is recorded as read by it, and what it only lists is not", async () => {
    services(models);
    const conversation = keptConversation();
    const model = scripted(
      { tool: "list_resources", input: { kind: "model" } },
      describeIt("Onset-risk"),
      describeIt("No-such-model"),
      "It reads Glucose."
    );

    await chatAgent(model, { conversation }).sendMessage("What does the model read?", alice);

    expect(conversation.reads).toEqual([26]);
  });

  test("a read that could not be recorded fails nothing", async () => {
    services(models);
    const conversation = keptConversation();
    conversation.recordRead = async () => {
      throw new Error("the catalog is away");
    };
    const model = scripted(describeIt("Onset-risk"), "Described.");
    const picked = [{ kind: "dataset" as const, id: 2, name: "Cohort", ownerEmail: "bob@example.com" }];

    await chatAgent(model, { conversation }).sendMessage("Describe it", { ...alice, references: picked });

    expect(requestsTo(model)[1].at(-1)!.tool![0].output).toContain("- Onset-risk (rid 26, owner: alice@example.com)");
    expect(rolesOf(conversation.kept)).toEqual(["user", "assistant", "tool", "assistant"]);
  });
});
