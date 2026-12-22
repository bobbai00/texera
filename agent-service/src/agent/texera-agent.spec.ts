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

import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { TexeraAgent } from "./texera-agent";
import { AgentState, CHAT_MAX_STEPS, INITIAL_STEP_ID, type ReActStep } from "../types/agent";
import { MockLanguageModelV4 } from "ai/test";
import { WorkflowSystemMetadata } from "./util/workflow-system-metadata";
import { OperatorState, type OperatorExecutionSummary, type Tuple } from "../types/execution";
import type { OperationNode, WorkflowContent } from "../types/workflow";
import { externalResource, operation, read, testMetadata, version, workflowOf } from "../testing/workflow.fixture";

/**
 * These tests cover the agent's bookkeeping — the ReAct step tree, settings, and client set — which
 * `sendMessage` maintains but which is entirely separate from talking to a model. The constructor
 * only stores the model reference, so a placeholder is enough to build a real agent.
 */
function makeAgent(): TexeraAgent {
  return new TexeraAgent({
    model: {} as any,
    modelType: "test-model",
    agentId: "agent-1",
    agentName: "Agent 1",
    userToken: "user-token",
  });
}

function makeStep(id: string, parentId: string | undefined, extra: Partial<ReActStep> = {}): ReActStep {
  return {
    id,
    parentId,
    messageId: "msg-1",
    stepId: 0,
    timestamp: 0,
    role: "agent",
    content: "",
    isBegin: false,
    isEnd: false,
    ...extra,
  };
}

/** `addStep` and `head` are the agent's own internals; sendMessage is the only public writer. */
function addStep(agent: TexeraAgent, step: ReActStep): void {
  (agent as any).addStep(step);
}

function setHead(agent: TexeraAgent, id: string): void {
  (agent as any).head = id;
}

/** A step whose tool call reported a result, as the LLM loop would record it. */
function toolStep(id: string, toolName: string, input: unknown, output: unknown, isError = false): ReActStep {
  return makeStep(id, INITIAL_STEP_ID, {
    toolCalls: [{ toolName, toolCallId: "call-1", input }],
    toolResults: [{ toolCallId: "call-1", output, isError }],
  });
}

/**
 * A step whose batch wrote the operations `written`, and deleted `deleted`. The result of a batch that changed the
 * workflow names the operations it wrote by the ids they have on the workflow.
 */
function editStep(id: string, written: string[], deleted: string[] = [], isError = false): ReActStep {
  return toolStep(
    id,
    "edit_workflow",
    { operations: written.map(each => ({ id: each })), delete: deleted },
    isError
      ? "[ERROR] Nothing was changed: the batch has 1 mistake."
      : { text: "Changed the workflow:", operations: written },
    isError
  );
}

/** What a batch that deletes something the workflow does not have is answered with. */
const GHOST_NOT_DELETED =
  "[ERROR] Nothing was changed: the batch has 1 mistake.\n" +
  "- ghost: cannot be deleted: the workflow has nothing of this id.\n" +
  "Fix it and send the whole batch again.";

/** A tool of the agent, as the SDK calls it. */
interface CallableTool {
  execute: (input: unknown, options: object) => Promise<unknown>;
}

/** The agent's own tools, which the model calls by name. */
const toolsOf = (agent: TexeraAgent): Record<string, CallableTool> =>
  (agent as unknown as { tools: Record<string, CallableTool> }).tools;

/** Puts a workflow on the agent, as one read from where it is kept: nothing was changed to tell of. */
function holding(agent: TexeraAgent, content: WorkflowContent): void {
  agent.getWorkflowState().setWorkflowContent(content);
}

/** Changes the agent's workflow as a tool does: `edit` changes a copy of it, which the agent then holds. */
function changing(agent: TexeraAgent, edit: (content: WorkflowContent) => void): void {
  const content = agent.getWorkflowState().getWorkflowContent();
  edit(content);
  agent.getWorkflowState().changeWorkflowContent(content);
}

/** An operation of a workflow, by its id. */
const operationIn = (content: WorkflowContent, id: string): OperationNode =>
  content.operations.find(each => each.id === id)!;

/** The ids of the operations the agent's workflow has now. */
const operationIdsOf = (agent: TexeraAgent): string[] =>
  agent
    .getWorkflowState()
    .getWorkflowContent()
    .operations.map(each => each.id);

/** Where the agent finds the deployment's operator types: the process's one store of them. */
const metadataSlot = WorkflowSystemMetadata as unknown as { instance: WorkflowSystemMetadata | null };

/**
 * Has the tests of a describe find the test operator types (workflow.fixture.ts) where the agent finds a
 * deployment's, and puts back what was there after each.
 */
function withTestTypes(): void {
  let saved: WorkflowSystemMetadata | null = null;
  beforeEach(() => {
    saved = metadataSlot.instance;
    metadataSlot.instance = testMetadata();
  });
  afterEach(() => {
    metadataSlot.instance = saved;
  });
}

/** An engine-style Tuple (all-string schema) built from a column->value record. */
function recordToTuple(row: Record<string, unknown>): Tuple {
  return {
    schema: { attributes: Object.keys(row).map(name => ({ attributeName: name, attributeType: "string" })) },
    fields: Object.values(row),
  };
}

/** A completed operator whose sampled rows are `rows`, indexed from 0 — the shape the execution
 *  adapter produces, so a cached result can be seeded without a backend call. */
function completedSummary(rows: Record<string, unknown>[]): OperatorExecutionSummary {
  return {
    state: OperatorState.COMPLETED,
    errorMessages: [],
    resultSummary: {
      resultMode: { type: "PaginationMode" },
      sampleTuples: rows.map((row, i) => [i, recordToTuple(row)] as const),
      totalTuplesCount: rows.length,
    },
  };
}

describe("TexeraAgent", () => {
  let agent: TexeraAgent;

  beforeEach(() => {
    agent = makeAgent();
  });

  describe("construction", () => {
    test("starts available, at the initial step, with no steps of its own", () => {
      expect(agent.getState()).toBe(AgentState.AVAILABLE);
      expect(agent.getHead()).toBe(INITIAL_STEP_ID);
      expect(agent.getAllSteps()).toEqual([]);
      expect(agent.getVisibleReActSteps()).toEqual([]);
    });
  });

  describe("getAncestorPath", () => {
    test("walks from the root down to the requested step", () => {
      addStep(agent, makeStep("a", INITIAL_STEP_ID));
      addStep(agent, makeStep("b", "a"));

      expect(agent.getAncestorPath("b")).toEqual([INITIAL_STEP_ID, "a", "b"]);
    });

    test("defaults to the current head", () => {
      addStep(agent, makeStep("a", INITIAL_STEP_ID));
      setHead(agent, "a");

      expect(agent.getAncestorPath()).toEqual([INITIAL_STEP_ID, "a"]);
    });

    test("returns an unknown id on its own rather than an empty path", () => {
      expect(agent.getAncestorPath("ghost")).toEqual(["ghost"]);
    });
  });

  describe("getVisibleReActSteps", () => {
    test("shows only the branch the head sits on", () => {
      // Two branches off the same parent: regenerating an answer leaves the abandoned branch in
      // stepsById, and it must not reappear in the conversation the user sees.
      addStep(agent, makeStep("a", INITIAL_STEP_ID));
      addStep(agent, makeStep("b", "a"));
      addStep(agent, makeStep("c", "a"));

      setHead(agent, "b");
      expect(agent.getVisibleReActSteps().map(s => s.id)).toEqual(["a", "b"]);

      setHead(agent, "c");
      expect(agent.getVisibleReActSteps().map(s => s.id)).toEqual(["a", "c"]);
    });

    test("hides the synthetic initial step", () => {
      addStep(agent, makeStep("a", INITIAL_STEP_ID));
      setHead(agent, "a");

      expect(agent.getVisibleReActSteps().map(s => s.id)).not.toContain(INITIAL_STEP_ID);
    });

    test("getAllSteps keeps the abandoned branch that getVisibleReActSteps drops", () => {
      addStep(agent, makeStep("a", INITIAL_STEP_ID));
      addStep(agent, makeStep("b", "a"));
      addStep(agent, makeStep("c", "a"));
      setHead(agent, "b");

      expect(
        agent
          .getAllSteps()
          .map(s => s.id)
          .sort()
      ).toEqual(["a", "b", "c"]);
    });
  });

  describe("getReActStepsByOperatorIds", () => {
    const stepsFor = (...operatorIds: string[]) => agent.getReActStepsByOperatorIds(operatorIds).map(s => s.id);

    test("returns every step when no operator is named", () => {
      // An empty filter means "no filter", not "match nothing" — the opposite reading would make
      // the UI show an empty history whenever no operator is selected.
      addStep(agent, editStep("s1", ["op-7"]));

      expect(stepsFor()).toEqual(["s1"]);
    });

    test("matches the steps whose batch wrote the operation, a new one or a change to one that is there", () => {
      addStep(agent, editStep("s1", ["op-7", "op-8"]));
      addStep(agent, editStep("s2", ["op-9"]));
      addStep(agent, editStep("s3", ["op-8"]));

      expect(stepsFor("op-7")).toEqual(["s1"]);
      expect(stepsFor("op-8")).toEqual(["s1", "s3"]);
      expect(stepsFor("op-9", "op-7")).toEqual(["s1", "s2"]);
    });

    test("names an operation a batch added by the id it has on the workflow, as the batch's result gives it", () => {
      // The batch names a new operation op1, and the workflow gives it an id of its own.
      addStep(
        agent,
        toolStep(
          "s1",
          "edit_workflow",
          { operations: [{ id: "op1", operatorType: "TestScan" }] },
          { text: "Changed the workflow:", operations: ["TestScan-operator-1"] }
        )
      );

      expect(stepsFor("TestScan-operator-1")).toEqual(["s1"]);
      expect(stepsFor("op1")).toEqual([]);
    });

    test("ignores a batch that was refused", () => {
      addStep(agent, editStep("s1", ["op-7"], [], true));

      expect(stepsFor("op-7")).toEqual([]);
    });

    test("ignores an operation a batch only deleted", () => {
      addStep(agent, editStep("s1", ["op-7"], ["op-8"]));

      expect(stepsFor("op-8")).toEqual([]);
    });

    test("ignores an operation another tool named", () => {
      // Only a batch writes operations: executing up to one or reading its result names it and changes nothing.
      addStep(
        agent,
        toolStep("s1", "execute_workflow", { result: "op-7" }, "Executed 1 operation, up to op-7:output-0:")
      );
      addStep(agent, toolStep("s2", "get_operator_result", { operatorId: "op-7" }, "Latest result"));

      expect(stepsFor("op-7")).toEqual([]);
    });

    test("skips a step with no tool results at all", () => {
      addStep(agent, makeStep("s1", INITIAL_STEP_ID, { content: "just talking" }));

      expect(stepsFor("op-7")).toEqual([]);
    });
  });

  describe("settings", () => {
    test("applies only the fields given and leaves the rest alone", () => {
      const before = agent.getSettings();

      agent.updateSettings({ maxSteps: 99 });

      const after = agent.getSettings();
      expect(after.maxSteps).toBe(99);
      expect(after.toolTimeoutMs).toBe(before.toolTimeoutMs);
      expect(after.maxOperatorResultCharLimit).toBe(before.maxOperatorResultCharLimit);
    });

    test("clamps maxSteps to a minimum of 1 and truncates fractions", () => {
      agent.updateSettings({ maxSteps: 0 });
      expect(agent.getSettings().maxSteps).toBe(1);

      agent.updateSettings({ maxSteps: -5 });
      expect(agent.getSettings().maxSteps).toBe(1);

      agent.updateSettings({ maxSteps: 2.5 });
      expect(agent.getSettings().maxSteps).toBe(2);
    });

    test("returns a new settings object (mutating primitive fields does not stick)", () => {
      agent.getSettings().maxSteps = 12345;

      expect(agent.getSettings().maxSteps).not.toBe(12345);
    });

    test("a disabled tool is reported as disabled in the system info", () => {
      agent.updateSettings({ disabledTools: new Set(["edit_workflow"]) });

      const info = agent.getSystemInfo().tools.find(t => t.name === "edit_workflow");
      expect(info?.enabled).toBe(false);
    });

    test("the two read tools cannot be disabled, since nothing else shows the workflow", () => {
      agent.updateSettings({ disabledTools: new Set(["get_workflow", "get_operator_result"]) });

      const enabled = Object.fromEntries(agent.getSystemInfo().tools.map(t => [t.name, t.enabled]));
      expect(enabled.get_workflow).toBe(true);
      expect(enabled.get_operator_result).toBe(true);
    });

    test("the tool that loads a skill cannot be disabled, since nothing else says how to do a task", () => {
      agent.updateSettings({ disabledTools: new Set(["load_skill"]) });

      expect(agent.getSystemInfo().tools.find(t => t.name === "load_skill")?.enabled).toBe(true);
    });
  });

  describe("clients", () => {
    test("tracks and drops subscribers", () => {
      const ws = { id: 1 };

      agent.addClient(ws);
      expect(agent.getClients().has(ws)).toBe(true);

      agent.removeClient(ws);
      expect(agent.getClients().has(ws)).toBe(false);
    });
  });

  describe("lifecycle", () => {
    test("a new step is announced to the registered callback", () => {
      const seen: string[] = [];
      agent.setStepCallback(step => seen.push(step.id));

      addStep(agent, makeStep("a", INITIAL_STEP_ID));

      expect(seen).toEqual(["a"]);
    });

    test("clearHistory rewinds to the initial step but keeps the agent usable", () => {
      addStep(agent, makeStep("a", INITIAL_STEP_ID));
      setHead(agent, "a");

      agent.clearHistory();

      expect(agent.getHead()).toBe(INITIAL_STEP_ID);
      expect(agent.getAllSteps()).toEqual([]);
      expect(agent.getAncestorPath()).toEqual([INITIAL_STEP_ID]);
    });

    test("stop on an idle agent is a no-op", () => {
      agent.stop();

      expect(agent.getState()).toBe(AgentState.AVAILABLE);
    });

    test("stop moves a generating agent into the stopping state", () => {
      (agent as any).state = AgentState.GENERATING;

      agent.stop();

      expect(agent.getState()).toBe(AgentState.STOPPING);
    });

    test("destroy drops the steps, the results and the subscribers", () => {
      addStep(agent, makeStep("a", INITIAL_STEP_ID));
      agent.getWorkflowResultState().set("op-1", INITIAL_STEP_ID, completedSummary([{ a: 1 }]));
      agent.addClient({ id: 1 });

      agent.destroy();

      expect(agent.getAllSteps()).toEqual([]);
      expect(agent.getReActSteps()).toEqual([]);
      expect(agent.getWorkflowResultState().getAllVisible().size).toBe(0);
      expect(agent.getClients().size).toBe(0);
    });

    test("destroy on an idle agent leaves it available", () => {
      agent.destroy();

      expect(agent.getState()).toBe(AgentState.AVAILABLE);
    });
  });
});

/** What the agent's get_operator_result tool returns for an operation. */
async function operatorResultOf(agent: TexeraAgent, operationId: string): Promise<string> {
  return String(await toolsOf(agent).get_operator_result.execute({ operatorId: operationId }, {}));
}

/** Files a result as an execution files it: with what the result depended on. */
function recordResult(agent: TexeraAgent, operationId: string, summary: OperatorExecutionSummary): void {
  (
    agent as unknown as { recordResult: (id: string, step: string, info: OperatorExecutionSummary) => void }
  ).recordResult(operationId, INITIAL_STEP_ID, summary);
}

describe("TexeraAgent result lookup", () => {
  test("get_operator_result reads the result visible from the current step", async () => {
    const agent = makeAgent();
    holding(agent, workflowOf({ operations: [operation("op-1", "TestScan")] }));
    agent.getWorkflowResultState().set("op-1", INITIAL_STEP_ID, completedSummary([{ a: 1 }, { a: 2 }]));

    expect(await operatorResultOf(agent, "op-1")).toBe(
      "Latest result of operation op-1:\nOutput table shape: (2, 1)\n\ta\n0\t1\n1\t2"
    );
  });

  test("get_operator_result ignores a result outside the current step's ancestry", async () => {
    const agent = makeAgent();
    holding(agent, workflowOf({ operations: [operation("op-1", "TestScan")] }));
    agent.getWorkflowResultState().set("op-1", "unrelated-step", completedSummary([{ a: 1 }]));

    expect(await operatorResultOf(agent, "op-1")).toBe(
      "No result of operation op-1 is at hand: execute up to its result for one."
    );
  });

  test("a result goes out of date when its operation, one it reads from or a version read changes, not one after it", async () => {
    const agent = makeAgent();
    // A scan of a file of version 3 of dataset 12, which mid reads, which out reads.
    holding(
      agent,
      workflowOf({
        operations: [operation("src", "TestFileScan"), operation("mid"), operation("out")],
        versions: [version("v", 12, 3)],
        reads: [
          read("v", "src", "setting:fileName", { file: "a.csv" }),
          read("src:output-0", "mid"),
          read("mid:output-0", "out"),
        ],
      })
    );
    recordResult(agent, "mid", completedSummary([{ a: 1 }]));
    const current = "Latest result of operation mid:";
    const outdated =
      "Operation mid's latest result is outdated: it or an operation it reads from changed after that execution. " +
      "Execute it again for a current result.";

    // What comes after it, its name, and the code it does the work of change nothing it was made from.
    changing(agent, content => {
      operationIn(content, "out").settings = { title: "anything" };
      operationIn(content, "mid").name = "renamed";
      content.externalResources.push(externalResource("x", 40));
      content.reads.push(read("x", "mid", "code", { file: "fit.py", symbol: "fit" }));
    });
    expect(await operatorResultOf(agent, "mid")).toStartWith(current);

    // Another file of the version the scan reads does.
    changing(agent, content => {
      content.reads.find(each => each.port === "setting:fileName")!.file = "b.csv";
    });
    expect(await operatorResultOf(agent, "mid")).toBe(outdated);
  });

  test("a result goes out of date when the scan reads another version, by its ids", async () => {
    const agent = makeAgent();
    holding(
      agent,
      workflowOf({
        operations: [operation("src", "TestFileScan")],
        versions: [version("v", 12, 3)],
        reads: [read("v", "src", "setting:fileName", { file: "a.csv" })],
      })
    );
    recordResult(agent, "src", completedSummary([{ a: 1 }]));

    // The version node stays, and names version 4 now.
    changing(agent, content => {
      content.versions[0].vno = 4;
    });

    expect(await operatorResultOf(agent, "src")).toStartWith("Operation src's latest result is outdated");
  });
});

/**
 * LanguageModelV4FinishReason is an object, not a string: a bare `finishReason: "stop"` runs fine
 * under `bun test` but fails `tsc --noEmit`, so the mocks below build it through here.
 */
const finish = (unified: "stop" | "tool-calls" | "length") => ({ unified, raw: undefined });

/**
 * LanguageModelV4Usage is nested. A flat `{ inputTokens: 11 }` is silently discarded, and every
 * usage assertion then passes against a gutted mapping — so usage is always built through here.
 * `totalTokens` is deliberately absent: the SDK derives it.
 */
const usage = (i: number, o: number) => ({
  inputTokens: { total: i, noCache: i, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: o, text: o, reasoning: 0 },
});

const textModel = (text: string, i = 11, o = 7) =>
  new MockLanguageModelV4({
    doGenerate: async () => ({
      content: [{ type: "text" as const, text }],
      // `as const` on both: without it these widen to `string` and the mock no longer satisfies
      // LanguageModelV4GenerateResult, which `bun test` accepts but `tsc --noEmit` rejects.
      finishReason: finish("stop"),
      usage: usage(i, o),
      warnings: [],
    }),
  });

/**
 * The prompt one model call received, reduced to what these tests compare: the system text, each
 * user message's text, the assistant's text and tool calls, and each tool result with its tool.
 */
function promptOf(call: any): any[] {
  return call.prompt.map((m: any) => {
    switch (m.role) {
      case "system":
        return { system: m.content };
      case "user":
        return { user: m.content.map((p: any) => p.text).join("") };
      case "assistant":
        return {
          assistant: m.content.map((p: any) => (p.type === "text" ? p.text : { call: p.toolName, input: p.input })),
        };
      case "tool":
        return { tool: m.content.map((p: any) => ({ result: p.toolName, output: p.output })) };
      default:
        return m;
    }
  });
}

/** The last of a list of model messages. */
function lastOf(messages: any[] | undefined): any {
  return messages?.[messages.length - 1];
}

/** The tool results in a list of model messages, each as its tool's name and what the model reads. */
function toolOutputsOf(messages: any[] | undefined): any[] {
  return (messages ?? [])
    .filter(m => m.role === "tool")
    .flatMap(m => m.content.map((p: any) => [p.toolName, p.output]));
}

/** A model that answers each call in turn from the given list: a tool call, or a final text. */
function scriptedModel(replies: Array<{ call: string; input: Record<string, unknown> } | string>) {
  let n = 0;
  return new MockLanguageModelV4({
    doGenerate: async () => {
      const reply = replies[Math.min(n++, replies.length - 1)];
      if (typeof reply === "string")
        return {
          content: [{ type: "text", text: reply }],
          finishReason: finish("stop"),
          usage: usage(1, 1),
          warnings: [],
        } as any;
      return {
        content: [{ type: "tool-call", toolCallId: "c" + n, toolName: reply.call, input: JSON.stringify(reply.input) }],
        finishReason: finish("tool-calls"),
        usage: usage(1, 1),
        warnings: [],
      } as any;
    },
  });
}

/** What the agent asks with: a URL, or a request of the generated client's. */
type Asked = string | URL | Request;

/** Answers each request the agent makes with what `answer` gives, and records its URL. */
function answering(answer: (url: string, init?: RequestInit) => Response | Promise<Response>): void {
  fetchSpy.mockImplementation(async (asked: Asked, init?: RequestInit) => {
    const url = asked instanceof Request ? asked.url : String(asked);
    urls.push(url);
    return answer(url, init);
  });
}

/** What the compiling service answers of a workflow it compiled, without the columns of any result. */
const compiled = () => Response.json({ resultSchemas: {}, operatorErrors: {} });

/** Lets the compile request succeed with no columns, so a workflow with operations compiles. */
function compileOk() {
  answering(compiled);
}

/** Sibling of makeAgent() that takes a stand-in model, so sendMessage runs with no network.
 *  Every agent built here is tracked and destroyed from `afterEach` rather than per test: a
 *  failing assertion would skip an in-test `destroy()`, and a pending auto-persist debounce
 *  could then fire after the fetch spy is restored and issue a real request. */
const liveAgents: TexeraAgent[] = [];
function makeAgentWith(model: any): TexeraAgent {
  const agent = new TexeraAgent({
    model,
    modelType: "test-model",
    agentId: "agent-1",
    agentName: "Agent 1",
    systemPrompt: "SYS-XYZ",
    userToken: "user-token",
  });
  liveAgents.push(agent);
  return agent;
}

/**
 * A scan, of a type that reads nothing: a workflow of scans alone can be executed as it is, without an input port
 * that reads nothing to stop it.
 */
const scanOp = (id: string, settings: Record<string, unknown> = {}): OperationNode =>
  operation(id, "TestScan", { settings });

/** A workflow of these scans, each with its result. */
const scans = (...ids: string[]): WorkflowContent => workflowOf({ operations: ids.map(id => scanOp(id)) });

/**
 * A tripwire rather than a stub: with an empty workflow and no delegate config, sendMessage makes
 * no network calls at all, and the tests below assert that. Tests that do need I/O install their
 * own implementation over it.
 */
let fetchSpy: any;
let urls: string[];

beforeEach(() => {
  urls = [];
  fetchSpy = spyOn(globalThis, "fetch").mockImplementation((async (u: any) => {
    urls.push(String(u));
    throw new Error("unexpected fetch");
  }) as any);
});
afterEach(() => {
  // Destroy before restoring the spy — destruction is what cancels a pending auto-persist.
  for (const agent of liveAgents.splice(0)) agent.destroy();
  fetchSpy.mockRestore();
});

/**
 * sendMessage was the largest untested region in the file. Everything it needs is in-process:
 * `ai/test` supplies a model that never reaches the network, so the ReAct loop, its usage
 * accounting, its branch bookkeeping and its failure paths can all be driven directly.
 *
 * One shape to know when adding tests here: a tool call's `input` must be a JSON *string*, e.g.
 * `{ type: "tool-call", toolCallId: "c1", toolName: "edit_workflow", input: JSON.stringify(...) }`.
 */
describe("sendMessage", () => {
  withTestTypes();

  test("records the turn as a linear two-step branch", async () => {
    const model = textModel("hello there");
    const agent = makeAgentWith(model);
    const res = await agent.sendMessage("12345678", "feedback");
    const steps = agent.getAllSteps();
    expect(res.response).toBe("hello there");
    expect(res.stopped).toBe(false);
    expect(res.error).toBeUndefined();
    expect(res.messages).toEqual([{ role: "assistant", content: [{ type: "text", text: "hello there" }] }]);
    expect(res.usage).toEqual({ inputTokens: 11, outputTokens: 7, totalTokens: 18 });
    expect(steps.map(s => [s.role, s.stepId, s.content, s.isBegin, s.isEnd])).toEqual([
      ["user", 0, "12345678", true, true],
      ["agent", 1, "hello there", true, true],
    ]);
    expect(steps[0].usage).toEqual({ inputTokens: 2, outputTokens: 0, totalTokens: 2 });
    expect(steps[0].messageSource).toBe("feedback");
    expect(steps[0].parentId).toBe(INITIAL_STEP_ID);
    expect(steps[1].parentId).toBe(steps[0].id);
    expect(agent.getHead()).toBe(steps[1].id);
    expect(agent.getAncestorPath()).toEqual([INITIAL_STEP_ID, steps[0].id, steps[1].id]);
    expect(steps[0].id).toMatch(/^step-agent-1-1-\d+$/);
    expect(steps[1].id).toMatch(/^step-agent-1-2-\d+$/);
    expect(steps[0].messageId).toMatch(/^msg-agent-1-1-\d+$/);
    expect(agent.getState()).toBe(AgentState.AVAILABLE);
    expect((agent as any).abortController).toBeNull();
    expect(urls).toEqual([]);
  });

  test("pins the call options and sends the user's message as it is", async () => {
    const model = textModel("ok");
    const agent = makeAgentWith(model);
    await agent.sendMessage("raw-user-text");
    const call = (model as any).doGenerateCalls[0];
    expect(call.temperature).toBe(0.2);
    // The model may write several tool calls in one step: it is reached as an OpenAI chat model, through the proxy.
    expect(call.providerOptions).toEqual({ openai: { parallelToolCalls: true } });
    expect(call.abortSignal).toBeInstanceOf(AbortSignal);
    expect(call.abortSignal.aborted).toBe(false);
    expect(call.tools.map((t: any) => t.name)).toEqual([
      "load_skill",
      "get_workflow",
      "get_operator_result",
      "list_operator_types",
      "get_operator_schema",
      "edit_workflow",
    ]);
    expect(promptOf(call)).toEqual([{ system: "SYS-XYZ" }, { user: "raw-user-text" }]);
    expect(agent.getAllSteps()[1].inputMessages).toEqual([{ role: "user", content: "raw-user-text" }]);
  });

  test("keeps a tool call and its whole result as native messages for the next step", async () => {
    const model = scriptedModel([{ call: "edit_workflow", input: { delete: ["ghost"] } }, "done"]);
    const agent = makeAgentWith(model);
    await agent.sendMessage("delete it");
    expect(promptOf((model as any).doGenerateCalls[1])).toEqual([
      { system: "SYS-XYZ" },
      { user: "delete it" },
      { assistant: [{ call: "edit_workflow", input: { delete: ["ghost"] } }] },
      {
        tool: [{ result: "edit_workflow", output: { type: "text", value: GHOST_NOT_DELETED } }],
      },
    ]);
    // What the step detail shows is what the model received.
    expect(agent.getAllSteps()[2].inputMessages).toEqual([
      { role: "user", content: "delete it" },
      {
        role: "assistant",
        content: [{ type: "tool-call", toolCallId: "c1", toolName: "edit_workflow", input: { delete: ["ghost"] } }],
      },
      {
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: "c1",
            toolName: "edit_workflow",
            output: { type: "text", value: GHOST_NOT_DELETED },
          },
        ],
      },
    ]);
  });

  test("sends only the conversation's own messages, each call beginning with the previous call's input", async () => {
    const model = scriptedModel([
      { call: "get_workflow", input: {} },
      { call: "edit_workflow", input: { operations: [{ id: "op1", name: "renamed" }] } },
      "done",
      "again",
    ]);
    const agent = makeAgentWith(model);
    holding(agent, scans("op1"));
    compileOk();
    await agent.sendMessage("first");
    await agent.sendMessage("second");
    const calls = model.doGenerateCalls.map(promptOf);
    expect(calls).toHaveLength(4);
    // The workflow has an operation, yet nothing but the user's words starts the conversation.
    expect(calls[0]).toEqual([{ system: "SYS-XYZ" }, { user: "first" }]);
    // The model sees the workflow because it asked for it.
    const listing = calls[1][3].tool[0].output.value;
    expect(calls[1]).toEqual([
      { system: "SYS-XYZ" },
      { user: "first" },
      { assistant: [{ call: "get_workflow", input: {} }] },
      { tool: [{ result: "get_workflow", output: { type: "text", value: listing } }] },
    ]);
    expect(listing).toStartWith(
      "## Operations\n\n### Operation `op1` (TestScan)\nMakes:\n  `op1:output-0`: columns not known\n"
    );
    expect(listing).toContain("Result: none at hand");
    // Nothing already sent changes, so a provider's prompt cache can reuse each call's input as the
    // start of the next one, across steps and across turns.
    for (let i = 1; i < calls.length; i++) expect(calls[i].slice(0, calls[i - 1].length)).toEqual(calls[i - 1]);
    // The same holds of the requests as the provider is given them, with everything each message carries.
    const sent = model.doGenerateCalls.map(call => call.prompt);
    for (let i = 1; i < sent.length; i++) expect(sent[i].slice(0, sent[i - 1].length)).toEqual(sent[i - 1]);
    expect(calls[3].slice(calls[2].length)).toEqual([{ assistant: ["done"] }, { user: "second" }]);
    // Every user message is one the user sent.
    const userMessages = calls[3].filter(m => "user" in m).map(m => m.user);
    expect(userMessages).toEqual(["first", "second"]);
    // What the step detail shows is what the model received.
    expect(lastOf(agent.getAllSteps()[2].inputMessages)).toEqual({
      role: "tool",
      content: [
        {
          type: "tool-result",
          toolCallId: "c1",
          toolName: "get_workflow",
          output: { type: "text", value: listing },
        },
      ],
    });
  });

  test("two-step tool run: per-step + summed usage, tool projection, rolling snapshots", async () => {
    let n = 0;
    const model = new MockLanguageModelV4({
      doGenerate: async () => {
        n++;
        if (n === 1)
          return {
            content: [
              {
                type: "tool-call",
                toolCallId: "c1",
                toolName: "edit_workflow",
                input: JSON.stringify({ delete: ["ghost"] }),
              },
            ],
            finishReason: finish("tool-calls"),
            usage: usage(100, 10),
            warnings: [],
          } as any;
        return {
          content: [{ type: "text", text: "done" }],
          finishReason: finish("stop"),
          usage: usage(200, 20),
          warnings: [],
        } as any;
      },
    });
    const agent = makeAgentWith(model);
    const res = await agent.sendMessage("delete it");
    const steps = agent.getAllSteps();
    expect(res.usage).toEqual({ inputTokens: 300, outputTokens: 30, totalTokens: 330 });
    expect(res.response).toBe("done");
    expect(steps[1].usage).toEqual({ inputTokens: 100, outputTokens: 10, totalTokens: 110 });
    expect(steps[2].usage).toEqual({ inputTokens: 200, outputTokens: 20, totalTokens: 220 });
    expect(steps[1].toolCalls).toEqual([{ toolName: "edit_workflow", toolCallId: "c1", input: { delete: ["ghost"] } }]);
    expect(steps[1].toolResults).toEqual([{ toolCallId: "c1", output: GHOST_NOT_DELETED, isError: true }]);
    expect(steps[1].content).toBe("");
    expect(steps.map(s => [s.stepId, s.isBegin, s.isEnd])).toEqual([
      [0, true, true],
      [1, true, false],
      [2, false, true],
    ]);
    expect(steps[2].parentId).toBe(steps[1].id);
    expect(toolOutputsOf(steps[2].inputMessages)).toEqual([
      ["edit_workflow", { type: "text", value: GHOST_NOT_DELETED }],
    ]);
    expect(urls).toEqual([]);
  });

  test("rolling before/after snapshots across a mutating step", async () => {
    let n = 0;
    const model = new MockLanguageModelV4({
      doGenerate: async () => {
        n++;
        if (n === 1)
          return {
            content: [
              {
                type: "tool-call",
                toolCallId: "c1",
                toolName: "edit_workflow",
                input: JSON.stringify({ delete: ["op1"] }),
              },
            ],
            finishReason: finish("tool-calls"),
            usage: usage(1, 1),
            warnings: [],
          } as any;
        return {
          content: [{ type: "text", text: "x" }],
          finishReason: finish("stop"),
          usage: usage(1, 1),
          warnings: [],
        } as any;
      },
    });
    const agent = makeAgentWith(model);
    holding(agent, scans("op1"));
    compileOk();
    await agent.sendMessage("del");
    const steps = agent.getAllSteps();
    const counts = steps.map(s => [
      s.role,
      s.beforeWorkflowContent?.operations.length,
      s.afterWorkflowContent?.operations.length,
    ]);
    expect(counts).toEqual([
      ["user", 1, 1],
      ["agent", 1, 0],
      ["agent", 0, 0],
    ]);
    // The operation went with its result.
    expect(steps[1].afterWorkflowContent?.results).toEqual([]);
    const deleted = "Changed the workflow:\n- op1: deleted, with 1 result";
    // The chat is told the operations the batch wrote beside its words, which are all the model reads.
    expect(steps[1].toolResults).toEqual([
      { toolCallId: "c1", output: { text: deleted, operations: [] }, isError: false },
    ]);
    expect(toolOutputsOf(steps[2].inputMessages)).toEqual([["edit_workflow", { type: "text", value: deleted }]]);
  });

  // Each thrown value, with the SDK's own wording of it, which is what the model reads.
  test.each([
    [new Error("The operation was aborted."), "Error: The operation was aborted."],
    ["tool failed", "tool failed"],
    [null, "unknown error"],
  ])("preserves a thrown tool error in stored JSON and subsequent context: %p", async (thrown, readByModel) => {
    let n = 0;
    const model = new MockLanguageModelV4({
      doGenerate: async () => {
        n++;
        return {
          content:
            n === 1
              ? [
                  {
                    type: "tool-call",
                    toolCallId: "c1",
                    toolName: "edit_workflow",
                    input: JSON.stringify({ delete: ["ghost"] }),
                  },
                ]
              : [{ type: "text", text: "done" }],
          finishReason: finish(n === 1 ? "tool-calls" : "stop"),
          usage: usage(1, 1),
          warnings: [],
        } as any;
      },
    });
    const agent = makeAgentWith(model);
    const throwingTool = spyOn((agent as any).tools.edit_workflow, "execute").mockImplementation(async () => {
      throw thrown;
    });
    try {
      await agent.sendMessage("delete it");
      const steps = agent.getAllSteps();
      const expected = thrown instanceof Error ? thrown.message : String(thrown);
      expect(steps[1].toolResults).toEqual([{ toolCallId: "c1", output: expected, isError: true }]);
      expect(JSON.parse(JSON.stringify(steps))[1].toolResults[0].output).toBe(expected);
      expect(toolOutputsOf(steps[2].inputMessages)).toEqual([
        ["edit_workflow", { type: "error-text", value: readByModel }],
      ]);
    } finally {
      throwingTool.mockRestore();
    }
  });

  test("a length-limited tool call is not executed and appears as failed on the next turn", async () => {
    let n = 0;
    const model = new MockLanguageModelV4({
      doGenerate: async () => {
        n++;
        return {
          content:
            n === 1
              ? [
                  {
                    type: "tool-call",
                    toolCallId: "c1",
                    toolName: "edit_workflow",
                    input: JSON.stringify({ delete: ["ghost"] }),
                  },
                ]
              : [{ type: "text", text: "done" }],
          finishReason: finish(n === 1 ? "length" : "stop"),
          usage: usage(1, 1),
          warnings: [],
        } as any;
      },
    });
    const agent = makeAgentWith(model);
    const execute = spyOn((agent as any).tools.edit_workflow, "execute");
    try {
      await agent.sendMessage("delete it");
      expect(execute).not.toHaveBeenCalled();
      expect(agent.getAllSteps()[1].toolResults).toEqual([]);
      // The SDK refuses a conversation in which a call has no result, so the step is kept with a
      // failed one, and the next turn is answered.
      const res = await agent.sendMessage("continue");
      expect(res.error).toBeUndefined();
      expect(promptOf((model as any).doGenerateCalls[1])).toEqual([
        { system: "SYS-XYZ" },
        { user: "delete it" },
        { assistant: [{ call: "edit_workflow", input: { delete: ["ghost"] } }] },
        {
          tool: [
            {
              result: "edit_workflow",
              output: {
                type: "error-text",
                value: 'This call was not executed: the response that made it ended with finish reason "length".',
              },
            },
          ],
        },
        { user: "continue" },
      ]);
    } finally {
      execute.mockRestore();
    }
  });

  test("leaves disabled tools out of the model call but still lists them", async () => {
    const model = textModel("ok");
    const agent = makeAgentWith(model);
    agent.updateSettings({ disabledTools: new Set(["edit_workflow", "get_workflow", "get_operator_result"]) });
    await agent.sendMessage("go");
    const call = (model as any).doGenerateCalls[0];
    expect(call.tools.map((t: any) => t.name)).toEqual([
      "load_skill",
      "get_workflow",
      "get_operator_result",
      "list_operator_types",
      "get_operator_schema",
    ]);
    expect(agent.getSystemInfo().tools.map(t => [t.name, t.enabled])).toEqual([
      ["load_skill", true],
      ["get_workflow", true],
      ["get_operator_result", true],
      ["list_operator_types", true],
      ["get_operator_schema", true],
      ["edit_workflow", false],
    ]);
  });

  test("a disabled tool does not run when the model calls it anyway", async () => {
    let n = 0;
    const model = new MockLanguageModelV4({
      doGenerate: async () => {
        n++;
        if (n === 1)
          return {
            content: [
              {
                type: "tool-call",
                toolCallId: "c1",
                toolName: "edit_workflow",
                input: JSON.stringify({ delete: ["op1"] }),
              },
            ],
            finishReason: finish("tool-calls"),
            usage: usage(1, 1),
            warnings: [],
          } as any;
        return {
          content: [{ type: "text", text: "x" }],
          finishReason: finish("stop"),
          usage: usage(1, 1),
          warnings: [],
        } as any;
      },
    });
    const agent = makeAgentWith(model);
    agent.updateSettings({ disabledTools: new Set(["edit_workflow"]) });
    holding(agent, scans("op1"));
    compileOk();
    await agent.sendMessage("del");
    expect(
      agent
        .getWorkflowState()
        .getWorkflowContent()
        .operations.find(each => each.id === "op1")
    ).toBeDefined();
  });

  /**
   * A turn the step limit cuts short ends on a tool call, with no answer from the model. The agent
   * then closes the turn itself, with a step that says why it stopped and what the user can do.
   */
  describe("step limit notice", () => {
    const notice = (limit: string) =>
      `I stopped because I reached the limit of ${limit} for one message, so the task may be unfinished. ` +
      "Send another message to continue, or raise the limit in the agent's settings.";

    /**
     * A model that calls a tool on each of its first `toolCalls` calls and then answers "done".
     * `reason` is the finish reason it reports along with a tool call, and `onCall` is called at
     * the start of every call with the call's number.
     */
    const toolCallingModel = (
      toolCalls: number,
      options: { reason?: "tool-calls" | "stop" | "length"; onCall?: (n: number) => void } = {}
    ) => {
      let n = 0;
      return new MockLanguageModelV4({
        doGenerate: async () => {
          n++;
          if (n > 50) throw new Error("runaway");
          options.onCall?.(n);
          const callsTool = n <= toolCalls;
          return {
            content: callsTool
              ? [
                  {
                    type: "tool-call",
                    toolCallId: "c" + n,
                    toolName: "edit_workflow",
                    input: JSON.stringify({ delete: ["ghost"] }),
                  },
                ]
              : [{ type: "text", text: "done" }],
            finishReason: finish(callsTool ? (options.reason ?? "tool-calls") : "stop"),
            usage: usage(1, 1),
            warnings: [],
          } as any;
        },
      });
    };

    test("closes a turn the limit cut short with a step that says so", async () => {
      const agent = makeAgentWith(toolCallingModel(Infinity));
      agent.updateSettings({ maxSteps: 3 });
      // The server streams a step to the chat as it is announced, so what is announced is what
      // the user sees.
      const announced: ReActStep[] = [];
      agent.setStepCallback(step => announced.push({ ...step }));
      const res = await agent.sendMessage("go");
      const steps = agent.getAllSteps();
      expect(steps.map(s => [s.role, s.stepId, s.content, s.isBegin, s.isEnd])).toEqual([
        ["user", 0, "go", true, true],
        ["agent", 1, "", true, false],
        ["agent", 2, "", false, false],
        ["agent", 3, "", false, false],
        ["agent", 4, notice("3 steps"), false, true],
      ]);
      expect(steps[4].toolCalls).toBeUndefined();
      expect(steps[4].parentId).toBe(steps[3].id);
      expect(steps[4].messageId).toBe(steps[0].messageId);
      expect(agent.getHead()).toBe(steps[4].id);
      expect(announced.at(-1)).toEqual(steps[4]);
      expect(res.stopped).toBe(false);
      expect(res.error).toBeUndefined();
      expect(agent.getState()).toBe(AgentState.AVAILABLE);
    });

    test("stops a looping model at the default step limit", async () => {
      // Nothing sets maxSteps here, so the default is all that bounds a model that never stops
      // calling tools.
      const model = toolCallingModel(Infinity);
      const agent = makeAgentWith(model);
      expect(agent.getSettings().maxSteps).toBe(25);
      await agent.sendMessage("go");
      expect(model.doGenerateCalls).toHaveLength(25);
      expect(agent.getAllSteps().at(-1)?.content).toBe(notice("25 steps"));
    });

    test("a chat's agent keeps the higher limit a whole task takes", () => {
      const agent = new TexeraAgent({
        model: textModel("x"),
        modelType: "test-model",
        agentId: "chat-1",
        agentName: "Agent 1",
        conversational: true,
      });
      liveAgents.push(agent);
      expect(agent.getSettings().maxSteps).toBe(CHAT_MAX_STEPS);
    });

    test("adds nothing when the model answers on the last allowed step", async () => {
      const agent = makeAgentWith(toolCallingModel(2));
      agent.updateSettings({ maxSteps: 3 });
      await agent.sendMessage("go");
      expect(agent.getAllSteps().map(s => [s.stepId, s.content, s.isEnd])).toEqual([
        [0, "go", true],
        [1, "", false],
        [2, "", false],
        [3, "done", true],
      ]);
    });

    test("names the limit the turn started with, in the singular for one step", async () => {
      let agent!: TexeraAgent;
      // A limit saved while the turn is in flight applies from the next message on.
      const model = toolCallingModel(Infinity, { onCall: () => agent.updateSettings({ maxSteps: 7 }) });
      agent = makeAgentWith(model);
      agent.updateSettings({ maxSteps: 1 });
      await agent.sendMessage("go");
      expect(agent.getAllSteps().map(s => s.content)).toEqual(["go", "", notice("1 step")]);
      await agent.sendMessage("go on");
      expect(agent.getAllSteps().at(-1)?.content).toBe(notice("7 steps"));
    });

    test("still appears when the provider reports a tool call as a plain stop", async () => {
      // The AI SDK goes on whenever a step's tool calls were executed, whatever finish reason the
      // provider gave, so the limit is what ends this turn too.
      const agent = makeAgentWith(toolCallingModel(Infinity, { reason: "stop" }));
      agent.updateSettings({ maxSteps: 2 });
      await agent.sendMessage("go");
      expect(agent.getAllSteps().at(-1)?.content).toBe(notice("2 steps"));
    });

    test("adds nothing when a cut-off tool call ends the turn on the last allowed step", async () => {
      // The call was never executed, so the turn would have ended here under any limit.
      const agent = makeAgentWith(toolCallingModel(Infinity, { reason: "length" }));
      agent.updateSettings({ maxSteps: 1 });
      await agent.sendMessage("go");
      expect(agent.getAllSteps().map(s => [s.stepId, s.content, s.isEnd])).toEqual([
        [0, "go", true],
        [1, "", true],
      ]);
    });

    test.each([
      ["before the limit", 1, ["go", "", "Generation stopped by user."]],
      ["on the last allowed step", 2, ["go", "", "", "Generation stopped by user."]],
    ])("ends a turn the user stops %s as stopped, without the notice", async (_when, stopAtCall, contents) => {
      // On the last allowed step the AI SDK returns normally rather than throwing, since no further
      // model call sees the abort. The turn still has to end as stopped.
      let agent!: TexeraAgent;
      const model = toolCallingModel(Infinity, {
        onCall: n => {
          if (n === stopAtCall) agent.stop();
        },
      });
      agent = makeAgentWith(model);
      agent.updateSettings({ maxSteps: 2 });
      const res = await agent.sendMessage("go");
      expect(agent.getAllSteps().map(s => s.content)).toEqual(contents);
      expect(res.stopped).toBe(true);
      expect(agent.getHead()).toBe(agent.getAllSteps().at(-1)!.id);
    });

    test("the next turn reads the notice as the last assistant message of the turn it closed", async () => {
      const model = toolCallingModel(Infinity);
      const agent = makeAgentWith(model);
      agent.updateSettings({ maxSteps: 2 });
      await agent.sendMessage("go");
      await agent.sendMessage("continue");
      const prompt = promptOf((model as any).doGenerateCalls[2]);
      expect(prompt.slice(-2)).toEqual([{ assistant: [notice("2 steps")] }, { user: "continue" }]);
      expect(JSON.stringify(prompt).split(notice("2 steps")).length).toBe(2);
    });
  });

  test("the two operator tools cannot be switched off", async () => {
    // The prompt sends the model to them, and nothing else describes an operator type.
    const model = textModel("ok");
    const agent = makeAgentWith(model);
    agent.updateSettings({ disabledTools: new Set(["list_operator_types", "get_operator_schema", "edit_workflow"]) });
    await agent.sendMessage("go");
    const call = (model as any).doGenerateCalls[0];
    expect(call.tools.map((t: any) => t.name)).toEqual([
      "load_skill",
      "get_workflow",
      "get_operator_result",
      "list_operator_types",
      "get_operator_schema",
    ]);
    expect(
      agent
        .getSystemInfo()
        .tools.filter(t => !t.enabled)
        .map(t => t.name)
    ).toEqual(["edit_workflow"]);
  });

  describe("operator types", () => {
    const op = (operatorType: string, description: string) => ({
      operatorType,
      jsonSchema: { type: "object", properties: {} },
      additionalMetadata: {
        userFriendlyName: operatorType,
        operatorDescription: description,
        inputPorts: [],
        outputPorts: [{}],
      },
    });
    let saved: unknown;

    beforeEach(() => {
      saved = (WorkflowSystemMetadata as any).instance;
      (WorkflowSystemMetadata as any).instance = undefined;
      WorkflowSystemMetadata.getInstance().loadFromMetadata({
        operators: [op("Split", "Split data to two different ports"), op("CSVFileScan", "Read a CSV file")],
      } as any);
    });

    afterEach(() => {
      (WorkflowSystemMetadata as any).instance = saved;
    });

    test("an agent with default settings lists the types, then looks up and writes any of them", async () => {
      // No list of allowed types stands between the agent and the metadata.
      const agent = makeAgentWith(
        scriptedModel([
          { call: "list_operator_types", input: {} },
          { call: "get_operator_schema", input: { operatorTypes: ["Split"] } },
          {
            call: "edit_workflow",
            input: { operations: [{ id: "op1", operatorType: "Split", settings: {}, name: "s" }] },
          },
          "done",
        ])
      );
      compileOk();
      await agent.sendMessage("split the data");
      const [listed, lookedUp, added] = agent.getAllSteps().slice(1, 4);
      expect(listed.toolResults?.[0]?.output).toBe(
        "CSVFileScan: Read a CSV file\nSplit: Split data to two different ports"
      );
      // A type that reads nothing has no port to read into.
      expect(JSON.parse(String(lookedUp.toolResults?.[0]?.output))).toEqual({
        Split: { description: "Split data to two different ports", properties: {}, required: [], ports: {} },
      });
      expect(added.toolResults?.[0]?.isError).toBeFalsy();
      expect(
        agent
          .getWorkflowState()
          .getWorkflowContent()
          .operations.map(o => o.operatorType)
      ).toEqual(["Split"]);
    });

    test("the lookup and a batch refuse a type that does not exist", async () => {
      const agent = makeAgentWith(
        scriptedModel([
          { call: "get_operator_schema", input: { operatorTypes: ["Pivot"] } },
          {
            call: "edit_workflow",
            input: { operations: [{ id: "op1", operatorType: "Pivot", settings: {}, name: "s" }] },
          },
          "done",
        ])
      );
      await agent.sendMessage("pivot the data");
      const [lookedUp, added] = agent.getAllSteps().slice(1, 3);
      // Both answer in the same shape, as every tool does.
      expect(lookedUp.toolResults?.[0]).toMatchObject({
        isError: true,
        output: "[ERROR] No such operator types: Pivot. list_operator_types names the types that exist.",
      });
      expect(added.toolResults?.[0]?.isError).toBe(true);
      expect(String(added.toolResults?.[0]?.output)).toContain(
        '- op1: unknown operator type "Pivot". list_operator_types names the types that exist.'
      );
      expect(agent.getWorkflowState().getWorkflowContent().operations).toEqual([]);
    });

    test("a lookup of more than 20 types is refused with a hint to ask again", async () => {
      const model = scriptedModel([
        { call: "get_operator_schema", input: { operatorTypes: Array.from({ length: 21 }, () => "Split") } },
        "done",
      ]);
      const agent = makeAgentWith(model);
      await agent.sendMessage("look up everything");
      const lookedUp = agent.getAllSteps()[1];
      expect(lookedUp.toolResults?.[0]?.isError).toBe(true);
      expect(String(lookedUp.toolResults?.[0]?.output)).toContain(
        "Ask for at most 20 operator types in one call, then call again for the rest."
      );
      // The model reads the hint in the next call, and no schema came back.
      const nextPrompt = JSON.stringify(promptOf((model as any).doGenerateCalls[1]));
      expect(nextPrompt).toContain("Ask for at most 20 operator types in one call, then call again for the rest.");
      expect(nextPrompt).not.toContain("Split data to two different ports");
    });
  });

  // The model may write several tool calls in one step. The SDK starts them together, and the agent executes each
  // in its turn: lookups at the same time, a change alone and in the place it was written.
  describe("several tool calls in one step", () => {
    const type = (operatorType: string) => ({
      operatorType,
      jsonSchema: { type: "object", properties: {} },
      additionalMetadata: {
        userFriendlyName: operatorType,
        operatorDescription: operatorType,
        inputPorts: [],
        outputPorts: [{}],
      },
    });
    let saved: unknown;

    beforeEach(() => {
      saved = (WorkflowSystemMetadata as any).instance;
      (WorkflowSystemMetadata as any).instance = undefined;
      WorkflowSystemMetadata.getInstance().loadFromMetadata({ operators: [type("CSVFileScan")] } as any);
    });

    afterEach(() => {
      (WorkflowSystemMetadata as any).instance = saved;
    });

    /** A model whose first answer writes the given calls in one step, and whose second is a text. */
    function writingAtOnce(calls: Array<{ call: string; input: Record<string, unknown> }>) {
      let n = 0;
      return new MockLanguageModelV4({
        doGenerate: async () =>
          ({
            content:
              n++ === 0
                ? calls.map((each, index) => ({
                    type: "tool-call",
                    toolCallId: `c${index + 1}`,
                    toolName: each.call,
                    input: JSON.stringify(each.input),
                  }))
                : [{ type: "text", text: "done" }],
            finishReason: finish(n === 1 ? "tool-calls" : "stop"),
            usage: usage(1, 1),
            warnings: [],
          }) as any,
      });
    }

    /**
     * Lets the workflow compile, as reading it asks, slowly enough that requests made at the same time overlap, and
     * says how many were under way at once at the most.
     */
    function compilingSlowly(): { most: () => number } {
      let underWay = 0;
      let most = 0;
      answering(async () => {
        most = Math.max(most, ++underWay);
        await new Promise(resolve => setTimeout(resolve, 5));
        underWay--;
        return compiled();
      });
      return { most: () => most };
    }

    /** A scan of the one type these tests have. */
    const csvScan = (id: string) => workflowOf({ operations: [operation(id, "CSVFileScan", { inputs: 0 })] });
    /** A batch that adds a scan, named in the batch by `id`. */
    const write = (id: string, name: string) => ({
      call: "edit_workflow",
      input: { operations: [{ id, operatorType: "CSVFileScan", name }] },
    });
    const read = { call: "get_workflow", input: {} };
    const operationsListed = (listing: unknown) =>
      [...String(listing).matchAll(/### Operation `([^`]+)`/g)].map(match => match[1]);
    /** The words of a call's result, which the model reads. */
    const wordsOf = (output: unknown) => (typeof output === "string" ? output : (output as { text: string }).text);

    test("allows the model several calls in a step, and limits how many are executed at once by nothing but their order", async () => {
      const model = writingAtOnce([read]);
      const agent = makeAgentWith(model);
      holding(agent, csvScan("op1"));
      compilingSlowly();

      await agent.sendMessage("go");

      expect(model.doGenerateCalls[0].providerOptions).toEqual({ openai: { parallelToolCalls: true } });
    });

    test("executes the lookups of a step at the same time", async () => {
      const agent = makeAgentWith(writingAtOnce([read, read, read]));
      holding(agent, csvScan("op1"));
      const compiles = compilingSlowly();

      await agent.sendMessage("read it three times");

      const step = agent.getAllSteps()[1];
      expect(step.toolResults?.map(result => [result.toolCallId, result.isError])).toEqual([
        ["c1", false],
        ["c2", false],
        ["c3", false],
      ]);
      // Three compilations were under way together: none of the lookups waited for another.
      expect(compiles.most()).toBe(3);
    });

    test("executes a change alone and in its place: a lookup after it reads what it made, one before it does not", async () => {
      const model = writingAtOnce([read, write("op2", "Load sales"), read]);
      const agent = makeAgentWith(model);
      holding(agent, csvScan("op1"));
      const compiles = compilingSlowly();

      await agent.sendMessage("read, write, read");

      const [before, written, after] = agent.getAllSteps()[1].toolResults!;
      // The batch named its operation op2, and the workflow gave it an id of its own.
      const [, added] = operationIdsOf(agent);
      expect(added).toMatch(/^CSVFileScan-operator-[0-9a-f-]{36}$/);
      expect(operationsListed(before.output)).toEqual(["op1"]);
      expect(written.output).toEqual({
        text: `Changed the workflow:\n- op2 (CSVFileScan): added as ${added}, makes ${added}:output-0`,
        operations: [added],
      });
      expect(operationsListed(after.output)).toEqual(["op1", added]);
      // The change waited for the lookup before it, and the lookup after it for the change.
      expect(compiles.most()).toBe(1);
      // The conversation holds the results in the order of their calls.
      expect(toolOutputsOf(agent.getAllSteps()[2].inputMessages).map(([name]) => name)).toEqual([
        "get_workflow",
        "edit_workflow",
        "get_workflow",
      ]);
    });

    test("makes two batches of a step one after the other, in the order they were written", async () => {
      const agent = makeAgentWith(
        writingAtOnce([
          { call: "edit_workflow", input: { operations: [{ id: "op1", name: "Load sales" }] } },
          // A batch made from the workflow as it was before the first would put back the name the first changed.
          { call: "edit_workflow", input: { operations: [{ id: "op1", settings: { title: "fruit" } }] } },
        ])
      );
      holding(agent, csvScan("op1"));
      compilingSlowly();

      await agent.sendMessage("rename, then change");

      expect(agent.getAllSteps()[1].toolResults?.map(result => wordsOf(result.output))).toEqual([
        "Changed the workflow:\n- op1 (CSVFileScan): changed",
        "Changed the workflow:\n- op1 (CSVFileScan): changed",
      ]);
      expect(
        agent
          .getWorkflowState()
          .getWorkflowContent()
          .operations.find(each => each.id === "op1")
      ).toMatchObject({
        name: "Load sales",
        settings: { title: "fruit" },
      });
    });

    test("goes on after a call of the step failed", async () => {
      const agent = makeAgentWith(
        writingAtOnce([{ call: "edit_workflow", input: { delete: ["ghost"] } }, write("op1", "Load sales"), read])
      );
      compilingSlowly();

      await agent.sendMessage("delete, write, read");

      const [refused, written, listed] = agent.getAllSteps()[1].toolResults!;
      expect(refused).toMatchObject({ output: GHOST_NOT_DELETED, isError: true });
      expect(written.isError).toBe(false);
      expect(operationsListed(listed.output)).toEqual(operationIdsOf(agent));
      expect(operationIdsOf(agent)).toHaveLength(1);
    });

    test("is not kept waiting by the calls of a step before it that were never executed", async () => {
      // The first response is cut off at the output limit: the SDK tells the agent of its call, and executes none.
      let n = 0;
      const model = new MockLanguageModelV4({
        doGenerate: async () => {
          n++;
          const calling = (toolCallId: string) => [
            {
              type: "tool-call",
              toolCallId,
              toolName: "edit_workflow",
              input: JSON.stringify(write("op1", "x").input),
            },
          ];
          return {
            content: n === 1 ? calling("cut-off") : n === 2 ? calling("c2") : [{ type: "text", text: "done" }],
            finishReason: finish(n === 1 ? "length" : n === 2 ? "tool-calls" : "stop"),
            usage: usage(1, 1),
            warnings: [],
          } as any;
        },
      });
      const agent = makeAgentWith(model);
      compilingSlowly();

      await agent.sendMessage("write it");
      expect(agent.getWorkflowState().getWorkflowContent().operations).toEqual([]);
      const res = await agent.sendMessage("again");

      // The call of the next turn had its turn at once: the one that was cut off holds no place.
      expect(res.error).toBeUndefined();
      expect(
        agent
          .getWorkflowState()
          .getWorkflowContent()
          .operations.map(each => [each.operatorType, each.name])
      ).toEqual([["CSVFileScan", "x"]]);
    });
  });

  describe("the system prompt and the skills", () => {
    const pythonUdf = {
      operatorType: "PythonUDFV2",
      jsonSchema: {
        type: "object",
        properties: { code: { type: "string" }, retainInputColumns: { type: "boolean" } },
        required: ["code"],
      },
      additionalMetadata: {
        userFriendlyName: "Python UDF",
        operatorDescription: "User-defined function operator in Python script",
        inputPorts: [{}],
        outputPorts: [{}],
      },
    };
    let saved: unknown;

    beforeEach(() => {
      saved = (WorkflowSystemMetadata as any).instance;
      (WorkflowSystemMetadata as any).instance = undefined;
    });
    afterEach(() => {
      (WorkflowSystemMetadata as any).instance = saved;
    });

    /** An agent made as the service makes one: with the prompt it builds itself. */
    function initializedAgent(model: any): TexeraAgent {
      const made = new TexeraAgent({
        model,
        modelType: "test-model",
        agentId: "agent-1",
        agentName: "Agent 1",
        userToken: "user-token",
      });
      liveAgents.push(made);
      return made;
    }

    test("the prompt an agent builds holds no operator schema and no UDF guide, and names its skills", async () => {
      fetchSpy.mockImplementation((async (u: any) => {
        urls.push(String(u));
        return { ok: true, json: async () => ({ operators: [pythonUdf], groups: [] }) } as any;
      }) as any);
      const model = textModel("ok");
      const agent = initializedAgent(model);
      await agent.initialize();
      await agent.sendMessage("hello");

      const prompt = agent.getSystemInfo().systemPrompt;
      // The operator types were read, and none of what was read is in the prompt.
      expect(urls.filter(u => u.endsWith("/api/resources/operator-metadata"))).toHaveLength(1);
      expect(prompt).not.toContain("PythonUDFV2");
      expect(prompt).not.toContain("retainInputColumns");
      expect(prompt).not.toContain("User-defined function operator");
      // Nor is how to write a UDF: that is a skill, named with what it covers.
      expect(prompt).not.toContain("ProcessTupleOperator");
      expect(prompt).not.toContain("coro::generator");
      expect(prompt).toContain("- python-udf: Write the code of a Python UDF operator");
      expect(prompt).toContain("- r-udf: Write the code of an R UDF operator");
      // An agent that only builds a workflow is offered no skill for tools it has not got.
      expect(prompt).not.toContain("- computing-units:");
      expect(prompt).not.toContain("- exploring-resources:");
      // The rules now say how a version is named, by its rid and vno, and that no path is written.
      expect(new TextEncoder().encode(prompt).length).toBeLessThan(4_000);
      // It is what the model is given as its system prompt, whole.
      expect(promptOf((model as any).doGenerateCalls[0])).toEqual([{ system: prompt }, { user: "hello" }]);
    });

    test("the prompt is built all the same when the operator types cannot be read", async () => {
      const agent = initializedAgent(textModel("ok"));
      await agent.initialize();

      expect(urls.some(u => u.endsWith("/api/resources/operator-metadata"))).toBe(true);
      expect(agent.getSystemInfo().systemPrompt).toStartWith("You are the Texera Agent.");
      expect(agent.getSystemInfo().systemPrompt).toContain("## Skills");
    });

    test("load_skill gives the model a guide that ships with the service, as the result of its call", async () => {
      const model = scriptedModel([{ call: "load_skill", input: { name: "python-udf" } }, "done"]);
      const agent = makeAgentWith(model);
      await agent.sendMessage("write a UDF");

      const guide = String(agent.getAllSteps()[1].toolResults?.[0]?.output);
      expect(agent.getAllSteps()[1].toolResults?.[0]?.isError).toBe(false);
      expect(guide).toStartWith("# Python UDF operators\n");
      expect(guide).toContain("class ProcessTupleOperator(UDFOperatorV2):");
      expect(guide).toContain("class ProcessTableOperator(UDFTableOperator):");
      expect(promptOf((model as any).doGenerateCalls[1])).toEqual([
        { system: "SYS-XYZ" },
        { user: "write a UDF" },
        { assistant: [{ call: "load_skill", input: { name: "python-udf" } }] },
        { tool: [{ result: "load_skill", output: { type: "text", value: guide } }] },
      ]);
    });
  });

  test("caps the loop at maxSteps", async () => {
    // The cap is the only thing standing between a looping model and an unbounded run.
    let n = 0;
    const model = new MockLanguageModelV4({
      doGenerate: async () => {
        n++;
        if (n > 20) throw new Error("runaway");
        return {
          content: [
            {
              type: "tool-call",
              toolCallId: "c" + n,
              toolName: "edit_workflow",
              input: JSON.stringify({ delete: ["ghost"] }),
            },
          ],
          finishReason: finish("tool-calls"),
          usage: usage(1, 1),
          warnings: [],
        } as any;
      },
    });
    const agent = makeAgentWith(model);
    agent.updateSettings({ maxSteps: 2 });
    await agent.sendMessage("go");
    expect(n).toBe(2);
    // The user's message, the two model steps the limit allows, and the notice that it was reached.
    expect(agent.getAllSteps().map(s => s.stepId)).toEqual([0, 1, 2, 3]);
  });

  test("second turn chains on and reads turn 1 as native messages", async () => {
    const model = textModel("a", 1, 1);
    const agent = makeAgentWith(model);
    await agent.sendMessage("one");
    const headAfter1 = agent.getHead();
    await agent.sendMessage("two");
    const steps = agent.getAllSteps();
    expect(steps.map(s => s.stepId)).toEqual([0, 1, 0, 1]);
    expect(steps[2].parentId).toBe(headAfter1);
    expect(steps[0].messageId).not.toBe(steps[2].messageId);
    expect(steps[2].messageId).toMatch(/^msg-agent-1-2-\d+$/);
    expect(steps[3].id).toMatch(/^step-agent-1-4-\d+$/);
    expect(promptOf((model as any).doGenerateCalls[1])).toEqual([
      { system: "SYS-XYZ" },
      { user: "one" },
      { assistant: ["a"] },
      { user: "two" },
    ]);
  });

  test("abandoned branch is invisible to the model", async () => {
    // Branches are how a retried turn discards its predecessor; if the abandoned one still reached
    // the prompt the model would answer against history the user already rejected.
    const model = textModel("a", 1, 1);
    const agent = makeAgentWith(model);
    await agent.sendMessage("first");
    (agent as any).head = agent.getAllSteps()[0].id;
    await agent.sendMessage("second");
    expect(promptOf((model as any).doGenerateCalls[1])).toEqual([
      { system: "SYS-XYZ" },
      { user: "first" },
      { user: "second" },
    ]);
    expect(agent.getAllSteps().length).toBe(4);
    expect(agent.getVisibleReActSteps().length).toBe(3);
  });

  test("a stopped turn keeps its finished steps and tells the next turn it was stopped", async () => {
    let agent!: TexeraAgent;
    let n = 0;
    const model = new MockLanguageModelV4({
      doGenerate: async () => {
        n++;
        if (n === 1) {
          agent.stop();
          return {
            content: [
              {
                type: "tool-call",
                toolCallId: "c1",
                toolName: "edit_workflow",
                input: JSON.stringify({ delete: ["ghost"] }),
              },
            ],
            finishReason: finish("tool-calls"),
            usage: usage(1, 1),
            warnings: [],
          } as any;
        }
        return {
          content: [{ type: "text", text: "ok" }],
          finishReason: finish("stop"),
          usage: usage(1, 1),
          warnings: [],
        } as any;
      },
    });
    agent = makeAgentWith(model);
    await agent.sendMessage("go");
    await agent.sendMessage("next");
    expect(promptOf((model as any).doGenerateCalls[1])).toEqual([
      { system: "SYS-XYZ" },
      { user: "go" },
      { assistant: [{ call: "edit_workflow", input: { delete: ["ghost"] } }] },
      {
        // The stop came before the call's turn: it was not executed, and the next turn reads that it was not.
        tool: [
          {
            result: "edit_workflow",
            output: {
              type: "error-text",
              value: "AbortError: This call was not executed: the answer was stopped before its turn came.",
            },
          },
        ],
      },
      { assistant: ["Generation stopped by user."] },
      { user: "next" },
    ]);
  });

  test("a failed turn's error is part of the next turn's history", async () => {
    let n = 0;
    const model = new MockLanguageModelV4({
      doGenerate: async () => {
        if (n++ === 0) throw new Error("nope");
        return {
          content: [{ type: "text", text: "ok" }],
          finishReason: finish("stop"),
          usage: usage(1, 1),
          warnings: [],
        } as any;
      },
    });
    const agent = makeAgentWith(model);
    await agent.sendMessage("one");
    await agent.sendMessage("two");
    expect(promptOf((model as any).doGenerateCalls[1])).toEqual([
      { system: "SYS-XYZ" },
      { user: "one" },
      { assistant: ["Error: nope"] },
      { user: "two" },
    ]);
  });

  test("clearHistory leaves nothing of the earlier turns for the model", async () => {
    const model = textModel("a", 1, 1);
    const agent = makeAgentWith(model);
    await agent.sendMessage("one");
    agent.clearHistory();
    await agent.sendMessage("two");
    expect(promptOf((model as any).doGenerateCalls[1])).toEqual([{ system: "SYS-XYZ" }, { user: "two" }]);
  });

  test("compiles nothing until the model asks; get_workflow then compiles with the user's token", async () => {
    const model = scriptedModel([{ call: "get_workflow", input: {} }, "ok"]);
    const agent = makeAgentWith(model);
    holding(agent, workflowOf({ operations: [scanOp("op-1", { title: "f" })] }));
    agent.getWorkflowResultState().set("op-1", INITIAL_STEP_ID, completedSummary([{ a: 1 }, { a: 2 }]));
    let compileHeaders: RequestInit["headers"];
    let compiledWorkflow: unknown;
    answering((_url, init) => {
      compileHeaders = init?.headers;
      compiledWorkflow = JSON.parse(String(init?.body));
      return Response.json({
        resultSchemas: { "op-1:output-0": [{ attributeName: "a", attributeType: "integer" }] },
        operatorErrors: {},
      });
    });
    const res = await agent.sendMessage("look");
    expect(res.error).toBeUndefined();
    // One compile, made by the one get_workflow call, not one per model call.
    expect(urls).toEqual(["http://localhost:9090/api/compile"]);
    expect(compileHeaders).toMatchObject({ Authorization: "Bearer user-token" });
    // What is compiled is the workflow as the agent holds it, in the shape its room holds: nothing is made of it.
    expect(compiledWorkflow).toEqual(agent.getWorkflowState().getWorkflowContent());
    const listing = agent.getAllSteps()[1].toolResults?.[0].output as string;
    expect(listing).toContain("Settings:\n  title: f\nMakes:\n  `op-1:output-0`: [a: integer]");
    // The listing says the operation has a result and its size; the records are left to get_operator_result.
    expect(listing).toContain("Result: 2 rows, 1 column");
    expect(listing).not.toContain("Output table shape");
  });

  test("a workflow the compiling service refuses is still listed, with why, and the turn answers", async () => {
    const model = scriptedModel([{ call: "get_workflow", input: {} }, "still-here"]);
    const agent = makeAgentWith(model);
    holding(agent, workflowOf({ operations: [scanOp("src"), operation("dst")], reads: [read("src:output-0", "dst")] }));
    const refusal = "Operation dst reads version 9 of dataset 12, which does not exist.";
    answering(() => Response.json({ code: 400, message: refusal }, { status: 400 }));
    const res = await agent.sendMessage("hi");
    expect(res.response).toBe("still-here");
    expect(res.error).toBeUndefined();
    const listing = agent.getAllSteps()[1].toolResults?.[0].output as string;
    expect(listing).toContain("### Operation `src` (TestScan)");
    expect(listing).toContain("### Operation `dst` (TestOp)\nReads:\n  input-0 ← src:output-0\n");
    expect(listing).toEndWith(`No columns: compiling the workflow failed (${refusal}).`);
    expect(urls).toEqual(["http://localhost:9090/api/compile"]);
  });

  test("reports a model failure as an error step", async () => {
    const model = new MockLanguageModelV4({
      doGenerate: async () => {
        throw new Error("model exploded");
      },
    });
    const agent = makeAgentWith(model);
    const res = await agent.sendMessage("hi");
    const steps = agent.getAllSteps();
    expect(res).toEqual({
      response: "",
      messages: [],
      usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
      stopped: false,
      error: "model exploded",
    });
    expect(steps.map(s => [s.role, s.stepId, s.content, s.isBegin, s.isEnd])).toEqual([
      ["user", 0, "hi", true, true],
      ["agent", 1, "Error: model exploded", false, true],
    ]);
    expect(agent.getHead()).toBe(steps[1].id);
    expect(agent.getState()).toBe(AgentState.AVAILABLE);
    expect((agent as any).abortController).toBeNull();
    expect((agent as any).currentMessageId).toBeUndefined();
  });

  test("a non-Error throw is stringified", async () => {
    const model = new MockLanguageModelV4({
      doGenerate: async () => {
        throw "just-a-string";
      },
    });
    const agent = makeAgentWith(model);
    const res = await agent.sendMessage("hi");
    expect(res.error).toBe("just-a-string");
    expect(agent.getAllSteps()[1].content).toBe("Error: just-a-string");
  });

  test.each([null, undefined, false, 0, ""])("a falsy throw resolves as an error step: %p", async thrown => {
    const model = new MockLanguageModelV4({
      doGenerate: async () => {
        throw thrown;
      },
    });
    const agent = makeAgentWith(model);
    const res = await agent.sendMessage("hi");
    const expected = String(thrown);
    expect(res).toEqual({
      response: "",
      messages: [],
      usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
      stopped: false,
      error: expected,
    });
    expect(agent.getAllSteps()[1].content).toBe(`Error: ${expected}`);
  });

  test("a failed turn stays on the branch", async () => {
    const model = new MockLanguageModelV4({
      doGenerate: async () => {
        throw new Error("nope");
      },
    });
    const agent = makeAgentWith(model);
    await agent.sendMessage("one");
    const headAfter1 = agent.getHead();
    await agent.sendMessage("two");
    expect(agent.getAllSteps()[2].parentId).toBe(headAfter1);
    expect(agent.getVisibleReActSteps().length).toBe(4);
  });

  test("reports a cancelled run as stopped and swallows the real error", async () => {
    let agent!: TexeraAgent;
    const model = new MockLanguageModelV4({
      doGenerate: async () => {
        agent.stop();
        throw new Error("real-provider-failure");
      },
    });
    agent = makeAgentWith(model);
    const res = await agent.sendMessage("hi");
    const steps = agent.getAllSteps();
    expect(res).toEqual({
      response: "",
      messages: [],
      usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
      stopped: true,
    });
    expect(res.error).toBeUndefined();
    expect(steps.map(s => [s.role, s.stepId, s.content, s.isBegin, s.isEnd])).toEqual([
      ["user", 0, "hi", true, true],
      ["agent", 1, "Generation stopped by user.", false, true],
    ]);
    expect(JSON.stringify(steps)).not.toContain("real-provider-failure");
    expect(agent.getHead()).toBe(steps[1].id);
    expect(agent.getState()).toBe(AgentState.AVAILABLE);
  });

  test("an AbortError-named provider error reads as a user stop", async () => {
    // Providers signal cancellation by name rather than by type, so the name is what has to be read.
    const model = new MockLanguageModelV4({
      doGenerate: async () => {
        throw Object.assign(new Error("boom"), { name: "AbortError" });
      },
    });
    const agent = makeAgentWith(model);
    const res = await agent.sendMessage("hi");
    expect(res.stopped).toBe(true);
    expect(res.error).toBeUndefined();
    expect(agent.getAllSteps()[1].content).toBe("Generation stopped by user.");
  });

  test("stop() mid-run prevents the next model call and keeps the partial step", async () => {
    // Stopping has to be observable at the next step boundary, and the work already done has to
    // survive - otherwise pressing stop silently discards the turn.
    let agent!: TexeraAgent;
    let n = 0;
    const model = new MockLanguageModelV4({
      doGenerate: async () => {
        n++;
        agent.stop();
        return {
          content: [
            {
              type: "tool-call",
              toolCallId: "c" + n,
              toolName: "edit_workflow",
              input: JSON.stringify({ delete: ["ghost"] }),
            },
          ],
          finishReason: finish("tool-calls"),
          usage: usage(5, 5),
          warnings: [],
        } as any;
      },
    });
    agent = makeAgentWith(model);
    const res = await agent.sendMessage("go");
    expect(n).toBe(1);
    expect(res.stopped).toBe(true);
    expect(res.usage.totalTokens).toBe(0);
    expect(res.messages).toEqual([]);
    expect(agent.getAllSteps().map(s => [s.role, s.stepId, s.isEnd])).toEqual([
      ["user", 0, true],
      ["agent", 1, false],
      ["agent", 2, true],
    ]);
    expect(agent.getHead()).toBe(agent.getAllSteps()[2].id);
  });

  test("destroy() mid-run aborts the run and prevents the next model call", async () => {
    // Deleting an agent destroys it. A run still in flight must not go on calling the model and
    // executing operators with the user's token after the agent is gone.
    let agent!: TexeraAgent;
    let signal: AbortSignal | undefined;
    const announced: string[] = [];
    const model = new MockLanguageModelV4({
      doGenerate: async ({ abortSignal }) => {
        signal = abortSignal;
        agent.destroy();
        return {
          content: [{ type: "tool-call", toolCallId: "c1", toolName: "edit_workflow", input: '{"delete":["ghost"]}' }],
          finishReason: finish("tool-calls"),
          usage: usage(5, 5),
          warnings: [],
        } as any;
      },
    });
    agent = makeAgentWith(model);
    agent.setStepCallback(step => announced.push(step.content));
    const editExecute = spyOn((agent as any).tools.edit_workflow, "execute");
    const res = await agent.sendMessage("go");
    expect(signal?.aborted).toBe(true);
    expect(model.doGenerateCalls).toHaveLength(1);
    expect(res.stopped).toBe(true);
    expect(res.messages).toEqual([]);
    // The tool call in the answer that raced the destroy does not run.
    expect(editExecute).not.toHaveBeenCalled();
    // Steps the run records after the destroy reach no subscriber and are not kept.
    expect(announced).toEqual(["go"]);
    expect(agent.getAllSteps()).toEqual([]);
    expect(agent.getState()).toBe(AgentState.AVAILABLE);
  });

  test("mid-run state is GENERATING", async () => {
    let release!: () => void;
    const gate = new Promise<void>(r => (release = r));
    const observed: string[] = [];
    const model = new MockLanguageModelV4({
      doGenerate: async () => {
        await gate;
        return {
          content: [{ type: "text", text: "x" }],
          finishReason: finish("stop"),
          usage: usage(1, 1),
          warnings: [],
        } as any;
      },
    });
    const agent = makeAgentWith(model);
    const p = agent.sendMessage("hi");
    await new Promise(r => setTimeout(r, 5));
    observed.push(agent.getState());
    release();
    await p;
    expect(observed).toEqual([AgentState.GENERATING]);
    expect(agent.getState()).toBe(AgentState.AVAILABLE);
  });

  test("a second sendMessage while one is in flight is rejected, not interleaved (#8711)", async () => {
    let release!: () => void;
    const gate = new Promise<void>(r => (release = r));
    const model = new MockLanguageModelV4({
      doGenerate: async () => {
        await gate;
        return {
          content: [{ type: "text", text: "x" }],
          finishReason: finish("stop"),
          usage: usage(1, 1),
          warnings: [],
        } as any;
      },
    });
    const agent = makeAgentWith(model);
    const first = agent.sendMessage("first");

    expect(agent.getState()).toBe(AgentState.GENERATING);
    await expect(agent.sendMessage("second")).rejects.toThrow("busy");

    release();
    await first;
    expect(agent.getState()).toBe(AgentState.AVAILABLE);
  });

  test("a stop while idle does not wedge the next sendMessage", async () => {
    const model = new MockLanguageModelV4({
      doGenerate: async () =>
        ({
          content: [{ type: "text", text: "x" }],
          finishReason: finish("stop"),
          usage: usage(1, 1),
          warnings: [],
        }) as any,
    });
    const agent = makeAgentWith(model);

    agent.stop();
    expect(agent.getState()).toBe(AgentState.AVAILABLE);

    const res = await agent.sendMessage("after idle stop");
    expect(res.error).toBeUndefined();
    expect(agent.getState()).toBe(AgentState.AVAILABLE);
  });
});

/**
 * With a delegate config the agent talks to the backend, so these drive it through `fetch`.
 *
 * One trap. Setting a delegate config makes the first turn refresh from the backend, and that
 * refresh replaces the whole workflow — so operators have to arrive through `dispatch`'s stub
 * rather than being seeded on the agent. Destruction, which is what cancels the auto-persist
 * debounce, is centralized in the root `afterEach` so it runs even when a test fails mid-way.
 */
describe("delegate mode", () => {
  withTestTypes();

  /** A workflow as the Dashboard Service answers with one: its content saved as text. */
  const wfBody = (content: WorkflowContent) => ({ wid: 7, name: "w", content: JSON.stringify(content) });

  /** The execution the Dashboard creates and starts for each run; the unit is then asked to wait for it, by its id. */
  const created = { eid: 21 };

  /** A token that names its user, as the unit is told who asks it to wait: only the payload is read. */
  const userToken = `header.${Buffer.from(JSON.stringify({ userId: 9, sub: "ada" })).toString("base64")}.signature`;

  /** The paths of the execution calls made so far: a create, then a wait, per execution. */
  const executionPaths = () => urls.filter(u => u.includes("/api/execution")).map(u => new URL(u).pathname);

  /** What the agent asked to execute, and what it asked the unit to wait for: the bodies of its requests. */
  let executed: { created: unknown[]; waited: unknown[] };

  /** Routes each backend call the agent makes to a canned body, and records the URL. */
  function dispatch(execBody: unknown, seed: WorkflowContent = scans("op-1")) {
    executed = { created: [], waited: [] };
    answering((url, init) => {
      if (url.includes("/api/compile")) return compiled();
      // The catalog, asked for each version a batch reads: every dataset is there, with every version.
      const resource = /\/api\/v1\/resources\/(\d+)$/.exec(url);
      if (resource) return Response.json({ rid: Number(resource[1]), kind: "dataset", name: "sales" });
      const version = /\/api\/v1\/datasets\/(\d+)\/versions\/(\d+)$/.exec(url);
      if (version) return Response.json({ rid: Number(version[1]), vno: Number(version[2]), creationTime: "" });
      if (url.includes("/api/workflow/persist")) return Response.json(wfBody(scans()));
      if (url.includes("/api/workflow/")) return Response.json(wfBody(seed));
      if (url.endsWith("/api/executions")) {
        executed.created.push(JSON.parse(String(init?.body)));
        return Response.json(created, { status: 201 });
      }
      if (url.endsWith("/wait")) executed.waited.push(JSON.parse(String(init?.body)));
      return Response.json(execBody);
    });
  }

  /** A completed run in the backend's legacy sync-execution wire shape, which
   *  `adaptLegacySyncExecutionResult` validates and converts into OperatorExecutionSummary values.
   *  The field is `operators`, not `operatorResults`: a body the schema rejects is recorded as a
   *  FAILED result, so the tests below check the adapted state and not only the step key. */
  const okExec = {
    success: true,
    state: "Completed",
    operators: {
      "op-1": {
        state: "Completed",
        inputTuples: 0,
        outputTuples: 1,
        resultMode: "table",
        totalRowCount: 1,
        result: [{ z: 9 }],
      },
    },
  };

  test("compiles with the delegating user's token (compile service is JWT-protected)", async () => {
    dispatch(okExec);
    const compileHeaders: unknown[] = [];
    const routed = fetchSpy.getMockImplementation()!;
    fetchSpy.mockImplementation(async (u: Asked, init?: RequestInit) => {
      if (String(u).includes("/api/compile")) compileHeaders.push(init?.headers);
      return routed(u, init);
    });
    const agent = makeAgentWith(scriptedModel([{ call: "get_workflow", input: {} }, "ok"]));
    agent.setDelegateConfig({ userToken: "tok", workflowId: 7 });
    await agent.sendMessage("go");
    expect(compileHeaders).toEqual([{ Authorization: "Bearer tok", "Content-Type": "application/json" }]);
  });

  test("refreshes the workflow once, on the first turn only", async () => {
    dispatch(okExec);
    const model = textModel("ok", 1, 1);
    const agent = makeAgentWith(model);
    agent.setDelegateConfig({ userToken: "tok", workflowId: 7 });
    await agent.sendMessage("one");
    const retrieves = () => urls.filter(u => u.includes("/api/workflow/7")).length;
    expect(retrieves()).toBe(1);
    // The workflow is what was saved, in the shape it was saved in.
    expect(agent.getWorkflowState().getWorkflowContent()).toEqual(scans("op-1"));
    expect(agent.getAllSteps()[0].beforeWorkflowContent?.operations.length).toBe(1);
    await agent.sendMessage("two");
    expect(retrieves()).toBe(1);
  });

  test("reads a workflow that was never saved as the empty workflow", async () => {
    answering(url =>
      url.endsWith("/api/workflow/7") ? Response.json({ wid: 7, name: "w", content: "" }) : compiled()
    );
    const agent = makeAgentWith(textModel("ok", 1, 1));
    holding(agent, scans("stale"));
    agent.setDelegateConfig({ userToken: "tok", workflowId: 7 });

    await agent.sendMessage("one");

    expect(agent.getWorkflowState().getWorkflowContent()).toEqual(workflowOf({ operations: [] }));
  });

  test("a failed refresh is swallowed", async () => {
    answering(() => new Response("boom", { status: 500, statusText: "err" }));
    const model = textModel("still-ok", 1, 1);
    const agent = makeAgentWith(model);
    holding(agent, scans("local-op"));
    agent.setDelegateConfig({ userToken: "tok", workflowId: 7 });
    const res = await agent.sendMessage("hi");
    expect(res.response).toBe("still-ok");
    expect(operationIdsOf(agent)).toEqual(["local-op"]);
  });

  test("a batch executes what it wrote inside the call, so a later turn still reads the result", async () => {
    dispatch(okExec);
    const model = scriptedModel([
      { call: "edit_workflow", input: { operations: [{ id: "op-1", name: "renamed" }] } },
      "d",
    ]);
    const agent = makeAgentWith(model);
    agent.setDelegateConfig({ userToken, workflowId: 7, workflowName: "w" });
    await agent.sendMessage("modify it");
    const steps = agent.getAllSteps();
    // The tool call is the only thing that executes the operation, and nothing executes it again after the step:
    // one execution, created and started at the Dashboard, then waited for at the unit by its id.
    expect(executionPaths()).toEqual(["/api/executions", "/api/execution/21/wait"]);
    // What is executed is the workflow as the agent holds it, nothing made of it, up to the result of what the batch
    // wrote; the unit is asked for the operations that execution executes.
    expect(executed.created).toEqual([
      expect.objectContaining({
        wid: 7,
        workflow: agent.getWorkflowState().getWorkflowContent(),
        target: "op-1:output-0",
      }),
    ]);
    expect(executed.waited).toEqual([expect.objectContaining({ targetOperatorIds: ["op-1"] })]);
    // The call changed the workflow, so its result is filed under the step that made the call.
    const entry = agent.getWorkflowResultState().get("op-1");
    expect(entry?.stepId).toBe(steps[1].id);
    expect(entry?.operatorInfo.state).toBe(OperatorState.COMPLETED);
    expect(entry?.operatorInfo.resultSummary?.totalTuplesCount).toBe(1);
    // The execution's result is part of the tool result, and a later turn finds it there;
    // get_workflow only says that the operation has a result and how big it is.
    const result =
      "Changed the workflow:\n- op-1 (TestScan): changed\n\n" +
      "Executed 1 operation, up to op-1:output-0:\n- op-1 (renamed): 1 row, 1 column (z)\n\n" +
      "Records of op-1:\n\tz\n0\t9";
    // The chat is told what the batch wrote and which execution it was, beside the words, which are all the model
    // reads.
    expect(steps[1].toolResults).toEqual([
      { toolCallId: "c1", output: { text: result, operations: ["op-1"], execution: { id: 21 } }, isError: false },
    ]);
    await agent.sendMessage("and now?");
    expect(toolOutputsOf(agent.getAllSteps().at(-1)?.inputMessages)).toEqual([
      ["edit_workflow", { type: "text", value: result }],
    ]);
  });

  test("sends only native messages in delegate mode too, and get_workflow reports the filed result", async () => {
    dispatch(okExec);
    const model = scriptedModel([
      { call: "edit_workflow", input: { operations: [{ id: "op-1", name: "renamed" }] } },
      { call: "get_workflow", input: {} },
      "done",
      "again",
    ]);
    const agent = makeAgentWith(model);
    agent.setDelegateConfig({ userToken, workflowId: 7, workflowName: "w" });
    await agent.sendMessage("modify it");
    await agent.sendMessage("and now?");
    const calls = model.doGenerateCalls.map(promptOf);
    expect(calls).toHaveLength(4);
    for (let i = 1; i < calls.length; i++) expect(calls[i].slice(0, calls[i - 1].length)).toEqual(calls[i - 1]);
    expect(calls[3].filter(m => "user" in m).map(m => m.user)).toEqual(["modify it", "and now?"]);
    // The batch executed op-1, and renaming it does not make that result outdated.
    const listing = lastOf(calls[2]).tool[0].output.value;
    expect(listing).toContain("### Operation `op-1` (TestScan)\nName: renamed");
    expect(listing).toContain("Result: 1 row, 1 column");
  });

  test("get_operator_result returns a filed result without executing anything", async () => {
    dispatch(okExec);
    const model = scriptedModel([{ call: "get_operator_result", input: { operatorId: "op-1" } }, "ok"]);
    const agent = makeAgentWith(model);
    agent.setDelegateConfig({ userToken: "tok", workflowId: 7, workflowName: "w" });
    agent.getWorkflowResultState().set("op-1", INITIAL_STEP_ID, completedSummary([{ z: 9 }]));
    await agent.sendMessage("what was the result?");
    expect(urls.filter(u => u.includes("/api/execution/"))).toEqual([]);
    expect(agent.getAllSteps()[1].toolResults?.[0].output).toBe(
      "Latest result of operation op-1:\nOutput table shape: (1, 1)\n\tz\n0\t9"
    );
  });

  test("a turn stopped while what a batch wrote executes keeps the change and ends as stopped", async () => {
    let agent!: TexeraAgent;
    dispatch(okExec);
    const routed = fetchSpy.getMockImplementation()!;
    fetchSpy.mockImplementation(async (u: Asked, init?: RequestInit) => {
      if (!String(u).includes("/api/execution/")) return routed(u, init);
      agent.stop();
      throw Object.assign(new Error("The operation was aborted."), { name: "AbortError" });
    });
    agent = makeAgentWith(
      scriptedModel([{ call: "edit_workflow", input: { operations: [{ id: "op-1", name: "renamed" }] } }, "d"])
    );
    agent.setDelegateConfig({ userToken, workflowId: 7, workflowName: "w" });
    const res = await agent.sendMessage("modify it");
    const steps = agent.getAllSteps();
    expect(res.stopped).toBe(true);
    expect(steps.map(step => step.content)).toEqual(["modify it", "", "Generation stopped by user."]);
    expect(steps[1].toolResults).toEqual([
      {
        toolCallId: "c1",
        output: {
          text:
            "Changed the workflow:\n- op-1 (TestScan): changed\n\n" +
            "[ERROR] Execution did not finish: The operation was aborted.",
          operations: ["op-1"],
        },
        isError: false,
      },
    ]);
    expect(
      agent
        .getWorkflowState()
        .getWorkflowContent()
        .operations.find(each => each.id === "op-1")?.name
    ).toBe("renamed");
    expect(agent.getWorkflowResultState().get("op-1")).toBeUndefined();
  });

  test("destroying the agent while what a batch wrote executes aborts the execution", async () => {
    let agent!: TexeraAgent;
    dispatch(okExec);
    const routed = fetchSpy.getMockImplementation()!;
    // The execution request hangs until its signal aborts, so the turn ends only if destroy() reaches the request in
    // flight.
    fetchSpy.mockImplementation(async (u: Asked, init?: RequestInit) => {
      if (!String(u).includes("/api/execution/")) return routed(u, init);
      urls.push(String(u));
      setTimeout(() => agent.destroy(), 0);
      return new Promise((_, reject) =>
        init?.signal?.addEventListener("abort", () =>
          reject(Object.assign(new Error("The operation was aborted."), { name: "AbortError" }))
        )
      );
    });
    const model = scriptedModel([
      { call: "edit_workflow", input: { operations: [{ id: "op-1", name: "renamed" }] } },
      "d",
    ]);
    agent = makeAgentWith(model);
    agent.setDelegateConfig({ userToken, workflowId: 7, workflowName: "w" });
    const res = await agent.sendMessage("modify it");
    expect(res.stopped).toBe(true);
    expect(model.doGenerateCalls).toHaveLength(1);
    expect(urls.filter(u => u.includes("/api/execution/"))).toHaveLength(1);
  });

  test("destroying the agent during the first turn's workflow refresh ends the turn before any model call", async () => {
    let agent!: TexeraAgent;
    let refreshSignal: AbortSignal | undefined;
    dispatch(okExec);
    const routed = fetchSpy.getMockImplementation()!;
    // The refresh resolves after the destroy, as a backend that ignores the abort would.
    fetchSpy.mockImplementation((async (u: any, init?: RequestInit) => {
      if (String(u).endsWith("/api/workflow/7")) {
        refreshSignal = init?.signal ?? undefined;
        agent.destroy();
      }
      return routed(u, init);
    }) as any);
    const model = scriptedModel(["never"]);
    agent = makeAgentWith(model);
    agent.setDelegateConfig({ userToken: "tok", workflowId: 7, workflowName: "w" });
    const res = await agent.sendMessage("go");
    expect(refreshSignal?.aborted).toBe(true);
    expect(res.stopped).toBe(true);
    expect((model as any).doGenerateCalls).toHaveLength(0);
    expect(agent.getWorkflowState().getWorkflowContent().operations).toEqual([]);
    expect(agent.getAllSteps()).toEqual([]);
  });

  test("execute_workflow keys its results at the current head (the user step)", async () => {
    // The contrast with the batch above is the point: an explicit execute_workflow call changes nothing, so its
    // results already hold at the head the step started from.
    dispatch(okExec);
    const model = scriptedModel([{ call: "execute_workflow", input: { result: "op-1:output-0" } }, "d"]);
    const agent = makeAgentWith(model);
    agent.setDelegateConfig({ userToken, workflowId: 7, workflowName: "w" });
    await agent.sendMessage("run it");
    const steps = agent.getAllSteps();
    expect(executionPaths()).toEqual(["/api/executions", "/api/execution/21/wait"]);
    expect(executed.created).toEqual([expect.objectContaining({ target: "op-1:output-0" })]);
    expect(agent.getWorkflowResultState().get("op-1")?.stepId).toBe(steps[0].id);
  });

  test("execute_workflow names what it executes up to by a result's id, or by an operation's for its first result", async () => {
    dispatch(okExec);
    const model = scriptedModel([
      { call: "execute_workflow", input: { result: "op-1" } },
      { call: "execute_workflow", input: { result: "op-9" } },
      "d",
    ]);
    const agent = makeAgentWith(model);
    agent.setDelegateConfig({ userToken, workflowId: 7, workflowName: "w" });
    await agent.sendMessage("run it");
    const [, byOperation, unknown] = agent.getAllSteps();
    expect(byOperation.toolResults?.[0]?.isError).toBe(false);
    expect(executed.created).toEqual([expect.objectContaining({ target: "op-1:output-0" })]);
    // One the workflow does not have is not executed, and the answer says so.
    expect(unknown.toolResults?.[0]).toMatchObject({
      isError: true,
      output: "[ERROR] Not executed: the workflow has no result and no operation op-9.",
    });
    expect(executed.created).toHaveLength(1);
  });

  test("a batch the SDK rejects is recorded as failed and is not executed", async () => {
    dispatch(okExec);
    let n = 0;
    const model = new MockLanguageModelV4({
      doGenerate: async () => {
        n++;
        if (n === 1)
          return {
            content: [
              {
                type: "tool-call",
                toolCallId: "c1",
                toolName: "edit_workflow",
                // The operations are a list: the SDK refuses the call before the tool sees it.
                input: JSON.stringify({ operations: "op-1" }),
              },
            ],
            finishReason: finish("tool-calls"),
            usage: usage(1, 1),
            warnings: [],
          } as any;
        return {
          content: [{ type: "text", text: "d" }],
          finishReason: finish("stop"),
          usage: usage(1, 1),
          warnings: [],
        } as any;
      },
    });
    const agent = makeAgentWith(model);
    agent.setDelegateConfig({ userToken: "tok", workflowId: 7 });
    await agent.sendMessage("bad call");
    const step = agent.getAllSteps()[1];
    expect(step.toolResults).toHaveLength(1);
    expect(step.toolResults?.[0]).toMatchObject({ toolCallId: "c1", isError: true });
    expect(toolOutputsOf(agent.getAllSteps()[2].inputMessages)).toEqual([
      ["edit_workflow", { type: "error-text", value: expect.stringContaining("Invalid input for tool edit_workflow") }],
    ]);
    // Neither created nor executed.
    expect(executionPaths()).toEqual([]);
  });

  test("a batch that is refused is not followed by an execution", async () => {
    // A batch the check refused changed nothing, so executing afterwards would execute the old workflow and
    // report it as the result of the change.
    dispatch(okExec);
    const model = scriptedModel([
      { call: "edit_workflow", input: { operations: [{ id: "op-1", settings: { title: 123 } }] } },
      "d",
    ]);
    const agent = makeAgentWith(model);
    agent.setDelegateConfig({ userToken: "tok", workflowId: 7 });
    await agent.sendMessage("bad settings");
    const step = agent.getAllSteps()[1];
    expect(String(step.toolResults?.[0]?.output)).toStartWith(
      '[ERROR] Nothing was changed: the batch has 1 mistake.\n- op-1: invalid settings for "TestScan": title:'
    );
    // Neither created nor executed.
    expect(executionPaths()).toEqual([]);
  });

  test("a batch that writes a path where a version is read is refused, changes nothing, and executes nothing", async () => {
    // The compiler refuses a file's name set directly: a scan reads a file of a version, named by the ids.
    const scanning = workflowOf({
      operations: [operation("op-1", "TestFileScan")],
      versions: [version("v", 12, 3)],
      reads: [read("v", "op-1", "setting:fileName", { file: "a.csv" })],
    });
    dispatch(okExec, scanning);
    const model = scriptedModel([
      {
        call: "edit_workflow",
        input: { operations: [{ id: "op-1", settings: { fileName: "/dataset/ada@example.com/Sales/v3/b.csv" } }] },
      },
      "d",
    ]);
    const agent = makeAgentWith(model);
    agent.setDelegateConfig({ userToken: "tok", workflowId: 7 });
    await agent.sendMessage("read b.csv");
    expect(agent.getAllSteps()[1].toolResults?.[0]).toEqual({
      toolCallId: "c1",
      output:
        "[ERROR] Nothing was changed: the batch has 1 mistake.\n" +
        "- op-1: fileName holds a value of its own. A file of a version is read into setting:fileName instead: " +
        "leave fileName out of the settings.\n" +
        "Fix it and send the whole batch again.",
      isError: true,
    });
    expect(agent.getWorkflowState().getWorkflowContent()).toEqual(scanning);
    expect(executionPaths()).toEqual([]);
  });

  test("a batch reads a version into a scan by its ids, and what is executed names it so", async () => {
    dispatch(okExec, scans());
    const model = scriptedModel([
      {
        call: "edit_workflow",
        input: {
          operations: [
            {
              id: "op1",
              operatorType: "TestFileScan",
              name: "Load sales",
              reads: { "setting:fileName": [{ rid: 12, vno: 3, file: "sales.csv" }] },
            },
          ],
        },
      },
      "d",
    ]);
    const agent = makeAgentWith(model);
    agent.setDelegateConfig({ userToken, workflowId: 7, workflowName: "w" });
    await agent.sendMessage("load the sales");
    const content = agent.getWorkflowState().getWorkflowContent();
    const [scan] = content.operations;
    // The version is a node of the workflow, read into the scan's file setting; no path is written anywhere.
    expect(content.versions).toEqual([
      { id: expect.stringMatching(/^version-/), rid: 12, vno: 3, position: expect.any(Object) },
    ]);
    expect(content.reads).toEqual([
      {
        id: expect.stringMatching(/^read-/),
        resource: content.versions[0].id,
        operation: scan.id,
        port: "setting:fileName",
        file: "sales.csv",
      },
    ]);
    expect(scan.settings).not.toHaveProperty("fileName");
    expect(JSON.stringify(executed.created)).not.toContain("/dataset/");
    expect(executed.created).toEqual([expect.objectContaining({ workflow: content, target: `${scan.id}:output-0` })]);
  });

  test("setDelegateWarehouse points an existing delegate at the current pick", async () => {
    // An agent created before the picker loaded carries no warehouse; every run
    // would be refused, and nothing in the agent panel could fix it (#7751).
    const agent = makeAgentWith(textModel("x"));
    agent.setDelegateWarehouse(42);
    expect((agent as any).delegateConfig).toBeUndefined();

    agent.setDelegateConfig({ userToken: "tok", workflowId: 7 });
    expect((agent as any).buildExecutionConfig().warehouseId).toBeUndefined();

    agent.setDelegateWarehouse(42);
    expect((agent as any).buildExecutionConfig().warehouseId).toBe(42);

    // An absent pick is a pick: clearing it keeps a stale id from riding the
    // next run and being refused while the feature is off.
    agent.setDelegateWarehouse(undefined);
    expect((agent as any).buildExecutionConfig().warehouseId).toBeUndefined();
  });

  test("buildExecutionConfig projects the delegate config and live settings", async () => {
    const agent = makeAgentWith(textModel("x"));
    expect((agent as any).buildExecutionConfig()).toBeUndefined();
    (agent as any).delegateConfig = { userToken: "tok", workflowId: 5, computingUnitId: 2, warehouseId: 42 };
    agent.updateSettings({
      executionTimeoutMs: 7000,
      maxOperatorResultCharLimit: 11,
      maxOperatorResultCellCharLimit: 13,
    });
    expect((agent as any).buildExecutionConfig()).toEqual({
      userToken: "tok",
      workflowId: 5,
      computingUnitId: 2,
      warehouseId: 42,
      maxOperatorResultCharLimit: 11,
      maxOperatorResultCellCharLimit: 13,
      executionTimeoutMs: 7000,
    });
  });

  test("auto-persist coalesces a burst into one request under the delegate's name", async () => {
    // The debounce is what keeps a burst of edits from becoming a burst of writes.
    dispatch(okExec);
    const agent = makeAgentWith(textModel("x"));
    agent.setDelegateConfig({ userToken: "tok", workflowId: 7, workflowName: "My Flow" });
    agent.setDelegateConfig({ userToken: "tok", workflowId: 7, workflowName: "My Flow" });
    changing(agent, content => Object.assign(content, scans("o1")));
    changing(agent, content => Object.assign(content, scans("o1", "o2")));
    await new Promise(r => setTimeout(r, 700));
    const persists: [Asked, RequestInit][] = fetchSpy.mock.calls.filter((c: [Asked, RequestInit]) =>
      String(c[0]).includes("/api/workflow/persist")
    );
    expect(persists.length).toBe(1);
    const body = JSON.parse(String(persists[0][1].body)) as { name: string; content: string };
    expect(body.name).toBe("My Flow");
    // Saved in the shape the agent holds it in, as it was last.
    expect(JSON.parse(body.content)).toEqual(scans("o1", "o2"));
  });

  test("a failed auto-persist is logged, not thrown", async () => {
    const errs: unknown[][] = [];
    const agent = makeAgentWith(textModel("x"));
    (agent as unknown as { log: object }).log = {
      error: (...a: unknown[]) => errs.push(a),
      debug: () => {},
      warn: () => {},
      info: () => {},
    };
    agent.setDelegateConfig({ userToken: "tok", workflowId: 7 });
    changing(agent, content => Object.assign(content, scans("o1")));
    await new Promise(r => setTimeout(r, 700));
    expect(errs.length).toBe(1);
    expect(errs[0][1]).toBe("failed to auto-persist workflow");
  });
});
