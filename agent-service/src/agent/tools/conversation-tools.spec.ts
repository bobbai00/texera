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

import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import {
  type ConversationToolContext,
  createConversationTools,
  TOOL_NAME_CREATE_COMPUTING_UNIT,
  TOOL_NAME_LIST_COMPUTING_UNITS,
  TOOL_NAME_START_WORKFLOW,
  TOOL_NAME_USE_COMPUTING_UNIT,
} from "./conversation-tools";
import type { Asked } from "../approvals";
import type { RichToolResult } from "./tools-utility";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const unit = (cuid: number, name: string, status: string, type = "local", resource = "{}") => ({
  computingUnit: { cuid, name, type, resource },
  status,
  isOwner: true,
});

/** The computing unit service of a deployment: what units the user has, and what kinds it makes. */
function unitService(
  units: unknown[],
  types: string[] = ["local"],
  cpu = ["1", "2", "4"],
  memory = ["2Gi", "4Gi", "8Gi"]
) {
  const created: Record<string, unknown>[] = [];
  spyOn(globalThis, "fetch").mockImplementation((async (url: URL | string, init: RequestInit = {}) => {
    const path = new URL(String(url)).pathname;
    if (path === "/api/computing-unit") return json(units);
    if (path === "/api/computing-unit/types") return json({ typeOptions: types });
    if (path === "/api/computing-unit/limits") {
      return json({ cpuLimitOptions: cpu, memoryLimitOptions: memory });
    }
    if (path === "/api/computing-unit/create") {
      const asked = JSON.parse(init.body as string) as Record<string, unknown>;
      created.push(asked);
      return json(
        unit(12, String(asked.name), types.includes("kubernetes") ? "Pending" : "Running", String(asked.unitType))
      );
    }
    return new Response("no such route", { status: 404 });
  }) as any);
  return created;
}

/** The workflow the chat builds, once one is started, and the names it was asked to start one with. */
let building: { id: number; name?: string } | undefined;
let started: string[];
let refuseToStart: string | undefined;
/** The tools of a chat whose person is asked with `ask`: in auto mode, where nothing is asked, the first option. */
const toolsOf = (ask: ConversationToolContext["ask"]) =>
  createConversationTools({
    token: () => "tok-123",
    workflow: () => building,
    startWorkflow: async name => {
      started.push(name);
      if (refuseToStart) throw new Error(refuseToStart);
      return { id: 31, name };
    },
    ask,
  });
type Tools = ReturnType<typeof toolsOf>;
const execute = (tools: Tools, name: string, input: Record<string, unknown> = {}) =>
  (tools as unknown as Record<string, { execute: (input: any, options: any) => Promise<RichToolResult | string> }>)[
    name
  ].execute(input, {});
const tools = toolsOf(async () => 0);
const run = (name: string, input?: Record<string, unknown>) => execute(tools, name, input);

beforeEach(() => {
  building = undefined;
  started = [];
  refuseToStart = undefined;
});
afterEach(() => {
  mock.restore();
});

describe("the tools of a chat", () => {
  test("are those of a computing unit, and the one that starts a workflow in a chat that builds none", () => {
    const ofUnits = ["list_computing_units", "use_computing_unit", "create_computing_unit"];
    expect(Object.keys(tools)).toEqual(["start_workflow", ...ofUnits]);

    building = { id: 7, name: "Screening" };
    expect(Object.keys(toolsOf(async () => 0))).toEqual(ofUnits);
  });

  test("give the model the words of a result, without what the chat draws from", async () => {
    unitService([unit(4, "Local unit", "Running")]);
    const use = tools[TOOL_NAME_USE_COMPUTING_UNIT] as unknown as {
      toModelOutput: (options: { toolCallId: string; input: unknown; output: unknown }) => unknown;
    };
    const output = await run(TOOL_NAME_USE_COMPUTING_UNIT, { computingUnit: 4 });

    expect(output).toMatchObject({ unit: { id: 4, name: "Local unit" } });
    expect(use.toModelOutput({ toolCallId: "c1", input: { computingUnit: 4 }, output })).toEqual({
      type: "text",
      value: "Execute on Local unit (rid 4): give that rid to execute_workflow as its computingUnit.",
    });
    // What a tool refuses is words already.
    expect(use.toModelOutput({ toolCallId: "c1", input: {}, output: "[ERROR] no" })).toEqual({
      type: "text",
      value: "[ERROR] no",
    });
  });
});

describe("start_workflow", () => {
  test("starts the chat's workflow, with the name the agent gives it", async () => {
    const result = (await run(TOOL_NAME_START_WORKFLOW, { name: "High-risk new patients" })) as RichToolResult;

    expect(started).toEqual(["High-risk new patients"]);
    expect(result.text).toBe("Started the workflow High-risk new patients (rid 31). It is empty: add its operations.");
    expect(result.workflow).toEqual({ id: 31, name: "High-risk new patients" });
  });

  test("starts no second workflow: the agent adds to the one the chat builds", async () => {
    building = { id: 7, name: "Screening" };

    const result = await run(TOOL_NAME_START_WORKFLOW, { name: "Another" });

    expect(result).toBe("[ERROR] This chat builds the workflow Screening (rid 7) already: add to it.");
    // One whose name is not known is told by its rid.
    building = { id: 7 };
    expect(await run(TOOL_NAME_START_WORKFLOW, { name: "Another" })).toBe(
      "[ERROR] This chat builds a workflow (rid 7) already: add to it."
    );
    expect(started).toEqual([]);
  });

  test("says why a workflow could not be made", async () => {
    refuseToStart = "Failed to create workflow: 403 Forbidden";

    const result = await run(TOOL_NAME_START_WORKFLOW, { name: "Mine" });

    expect(result).toBe("[ERROR] Failed to create workflow: 403 Forbidden");
  });
});

describe("list_computing_units", () => {
  test("lists the user's units by their rids, with their status and what they have", async () => {
    unitService([
      unit(4, "Local unit", "Running"),
      unit(9, "Other", "Pending", "kubernetes", '{"cpuLimit":"2","memoryLimit":"4Gi"}'),
    ]);

    const result = (await run(TOOL_NAME_LIST_COMPUTING_UNITS)) as RichToolResult;

    expect(result.text).toContain("2 computing units:");
    expect(result.text).toContain("- Local unit (rid 4): Running\n");
    expect(result.text).toContain("- Other (rid 9): Pending, 2 CPU, 4Gi memory");
    expect(result.text).toContain("it runs on this deployment's own engine");
    expect(result.units).toHaveLength(2);
  });

  test("says that a new unit comes in sizes where the deployment makes units of its own", async () => {
    unitService([], ["kubernetes"]);

    const result = (await run(TOOL_NAME_LIST_COMPUTING_UNITS)) as RichToolResult;

    expect(result.text).toContain("The user has no computing unit.");
    expect(result.text).toContain("A new unit can be made in one of these sizes: Small, Medium, Large.");
  });
});

describe("use_computing_unit", () => {
  test("says which rid to execute with, for a unit that is Running", async () => {
    unitService([unit(4, "Local unit", "Running")]);

    const result = (await run(TOOL_NAME_USE_COMPUTING_UNIT, { computingUnit: 4 })) as RichToolResult;

    expect(result.text).toBe("Execute on Local unit (rid 4): give that rid to execute_workflow as its computingUnit.");
    expect(result.unit).toMatchObject({ id: 4, status: "Running" });
  });

  test("refuses a unit that is not Running, and one the user does not have", async () => {
    unitService([unit(9, "Other", "Pending")]);

    expect(await run(TOOL_NAME_USE_COMPUTING_UNIT, { computingUnit: 9 })).toBe(
      "[ERROR] Other is Pending, not Running: nothing can be executed on it yet."
    );
    expect(await run(TOOL_NAME_USE_COMPUTING_UNIT, { computingUnit: 5 })).toBe(
      "[ERROR] The user has no computing unit with rid 5."
    );
  });
});

describe("create_computing_unit", () => {
  test("makes a unit that shares the deployment's engine, which is Running at once", async () => {
    const created = unitService([]);

    const result = (await run(TOOL_NAME_CREATE_COMPUTING_UNIT, { name: "My unit" })) as RichToolResult;

    expect(created[0]).toMatchObject({ unitType: "local", name: "My unit", cpuLimit: "NaN" });
    expect(result.text).toBe(
      "Made My unit (rid 12). It is Running. Execute on My unit (rid 12): give that rid to execute_workflow as its " +
        "computingUnit."
    );
  });

  test("makes a cluster's unit of the size asked for, to execute on once it is Running", async () => {
    const created = unitService([], ["kubernetes"]);

    const large = (await run(TOOL_NAME_CREATE_COMPUTING_UNIT, { name: "Large unit", size: "Large" })) as RichToolResult;
    await run(TOOL_NAME_CREATE_COMPUTING_UNIT, { name: "Medium unit", size: "Medium" });
    await run(TOOL_NAME_CREATE_COMPUTING_UNIT, { name: "Small unit" });

    expect(created.map(each => [each.cpuLimit, each.memoryLimit])).toEqual([
      ["4", "8Gi"],
      ["2", "4Gi"],
      ["1", "2Gi"],
    ]);
    expect(large.text).toBe(
      "Made Large unit (rid 12). It is Pending: execute on it, by its rid, once list_computing_units says it is Running."
    );
  });
});

describe("where the person approves what the agent does", () => {
  /** What the person was asked, first to last, and the place of the option they pick for each. */
  let questions: Asked[];
  let picks: number[];
  /** The tools of a chat whose person is asked: made anew for each test, as what a person settled on stays with them. */
  let asking: Tools;
  const ask = (name: string, input?: Record<string, unknown>) => execute(asking, name, input);

  beforeEach(() => {
    questions = [];
    picks = [];
    asking = toolsOf(async asked => {
      questions.push(await asked());
      return picks.shift() ?? 0;
    });
  });

  test("they approve a workflow before it is started, and nothing about where it is executed is asked then", async () => {
    unitService([unit(4, "Local unit", "Running")]);

    const result = (await ask(TOOL_NAME_START_WORKFLOW, { name: "Screening" })) as RichToolResult;

    expect(questions).toEqual([
      { question: 'Start a new workflow named "Screening"?', options: [{ label: "Approve" }, { label: "Decline" }] },
    ]);
    expect(started).toEqual(["Screening"]);
    expect(result.text).toBe("Started the workflow Screening (rid 31). It is empty: add its operations.");
  });

  test("a workflow they decline is not started", async () => {
    picks = [1];

    expect(await ask(TOOL_NAME_START_WORKFLOW, { name: "Screening" })).toBe(
      "[ERROR] No workflow was started: the person declined it. Ask them what they would like instead."
    );
    expect(started).toEqual([]);
  });

  test("they are shown the unit the agent proposes beside their other Running units and a new unit of each size", async () => {
    unitService(
      [unit(4, "Local unit", "Running"), unit(5, "Big unit", "Running"), unit(6, "Old unit", "Stopped")],
      ["kubernetes"]
    );

    await ask(TOOL_NAME_USE_COMPUTING_UNIT, { computingUnit: 4 });

    expect(questions).toEqual([
      {
        question: "Where should the workflow be executed?",
        options: [
          { label: "Local unit", description: "Recommended. Running" },
          { label: "Big unit", description: "Running" },
          { label: "A new Small unit", description: "1 CPU, 2Gi memory" },
          { label: "A new Medium unit", description: "2 CPU, 4Gi memory" },
          { label: "A new Large unit", description: "4 CPU, 8Gi memory" },
        ],
      },
    ]);
  });

  test("the unit they pick in place of the agent's is the one to execute on, which the agent is told", async () => {
    unitService([unit(4, "Local unit", "Running"), unit(5, "Big unit", "Running")]);
    picks = [1];

    const result = (await ask(TOOL_NAME_USE_COMPUTING_UNIT, { computingUnit: 4 })) as RichToolResult;

    expect(result.text).toBe(
      "The person picked another place to execute. Execute on Big unit (rid 5): give that rid to execute_workflow as " +
        "its computingUnit."
    );
    expect(result.unit).toMatchObject({ id: 5 });
    // A unit they settled on is not asked about again.
    await ask(TOOL_NAME_USE_COMPUTING_UNIT, { computingUnit: 5 });
    expect(questions).toHaveLength(1);
  });

  test("the new unit they pick in place of the agent's is made", async () => {
    const created = unitService([unit(4, "Local unit", "Running")], ["kubernetes"]);
    picks = [2];

    const result = (await ask(TOOL_NAME_USE_COMPUTING_UNIT, { computingUnit: 4 })) as RichToolResult;

    expect(created).toMatchObject([{ name: "Medium unit", cpuLimit: "2", memoryLimit: "4Gi" }]);
    expect(result.text).toStartWith("The person picked another place to execute. Made Medium unit (rid 12).");
  });

  test("a unit the agent wants to make is shown first, and not offered twice", async () => {
    const created = unitService([], ["kubernetes"]);

    await ask(TOOL_NAME_CREATE_COMPUTING_UNIT, { name: "Mine" });

    expect(questions[0].options.map(({ label }) => label)).toEqual([
      "A new Small unit",
      "A new Medium unit",
      "A new Large unit",
    ]);
    expect(questions[0].options[0].description).toBe("Recommended. 1 CPU, 2Gi memory");
    expect(created).toMatchObject([{ name: "Mine", cpuLimit: "1", memoryLimit: "2Gi" }]);
  });

  test("a deployment that makes units of one size offers one new unit", async () => {
    unitService([unit(4, "Local unit", "Running")], ["kubernetes"], ["2"], ["2Gi"]);

    await ask(TOOL_NAME_USE_COMPUTING_UNIT, { computingUnit: 4 });

    expect(questions[0].options).toEqual([
      { label: "Local unit", description: "Recommended. Running" },
      { label: "A new Small unit", description: "2 CPU, 2Gi memory" },
    ]);
  });
});
