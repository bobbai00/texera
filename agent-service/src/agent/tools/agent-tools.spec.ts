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

import { beforeEach, describe, expect, test } from "bun:test";
import { dynamicTool, jsonSchema, tool, type ToolSet } from "ai";
import { z } from "zod";
import { Approvals } from "../approvals";
import { arranged } from "./agent-tools";
import { CallOrder } from "./call-order";

/** What each tool was called with, in the order they were executed. */
let done: { name: string; input: unknown }[];
let approvals: Approvals;

/** A tool that notes that it was executed, and takes a moment to. */
const noting = (name: string) =>
  dynamicTool({
    inputSchema: jsonSchema({ type: "object" }),
    execute: async input => {
      await new Promise(resolve => setTimeout(resolve, 2));
      done.push({ name, input });
      return `${name} done`;
    },
  });
const toolsOf = (names: string[], lookups: string[] = []): ToolSet =>
  arranged(Object.fromEntries(names.map(name => [name, noting(name)])), {
    lookups: new Set(lookups),
    approvals,
    order: new CallOrder(),
  });
const call = async (tools: ToolSet, name: string, input: unknown, toolCallId = "c1"): Promise<unknown> =>
  tools[name].execute?.(input, { toolCallId, messages: [], context: {} });
/** Lets what is asked reach the person. */
const settle = () => new Promise(resolve => setTimeout(resolve, 0));

beforeEach(() => {
  done = [];
  approvals = new Approvals();
  approvals.setMode("manual");
});

describe("a tool that makes or shares something, where the person approves what the agent does", () => {
  const shared = { kind: "conversations", rid: 41, uid: 4, note: "", privilege: "READ" };

  test("waits for them, who see what it is given, and goes on once they approve", async () => {
    const answer = call(toolsOf(["share_resource"]), "share_resource", shared);
    await settle();

    expect(approvals.asking).toMatchObject({
      question: 'Go on with "share resource"?',
      details: ["kind: conversations", "rid: 41", "uid: 4", "privilege: READ"],
      options: [{ label: "Approve" }, { label: "Decline" }],
    });
    expect(done).toEqual([]);

    approvals.decide(approvals.asking!.id, 0);
    expect(await answer).toBe("share_resource done");
    expect(done).toEqual([{ name: "share_resource", input: shared }]);
  });

  test("does nothing once they decline, and tells the agent so", async () => {
    const answer = call(toolsOf(["share_resource"]), "share_resource", shared);
    await settle();
    approvals.decide(approvals.asking!.id, 1);

    expect(await answer).toBe(
      "[ERROR] Nothing was done: the person declined this. Do not do it another way: ask them what they would like instead."
    );
    expect(done).toEqual([]);
  });

  test("shows them no more than the start of what is long", async () => {
    void call(toolsOf(["create_environment"]), "create_environment", { requirements: "numpy ".repeat(100) });
    await settle();

    const [detail] = approvals.asking!.details!;
    expect(detail).toStartWith("requirements: numpy numpy");
    expect(detail).toEndWith("…");
    expect(detail.length).toBeLessThan(200);
    approvals.setMode("auto");
  });

  test("goes on by itself in auto mode", async () => {
    approvals.setMode("auto");

    expect(await call(toolsOf(["share_resource"]), "share_resource", shared)).toBe("share_resource done");
  });
});

test("neither a lookup nor a change to the workflow is asked, nor what is asked elsewhere", async () => {
  const notAsked = [
    // What the agent edits is a draft, and an execution is approved where the workflow is.
    "edit_workflow",
    "execute_workflow",
    // These ask in a way of their own.
    "start_workflow",
    "use_computing_unit",
    "create_computing_unit",
  ];
  const tools = toolsOf([...notAsked, "list_access"], ["list_access"]);

  for (const name of [...notAsked, "list_access"]) expect(await call(tools, name, {})).toBe(`${name} done`);
});

test("the calls of a step are executed in their order: a change alone, once the lookups before it are done", async () => {
  approvals.setMode("auto");
  const tools = toolsOf(["get_workflow", "list_versions", "edit_workflow"], ["get_workflow", "list_versions"]);
  const step = ["get_workflow", "list_versions", "edit_workflow", "get_workflow"];

  // The SDK tells each call of the step, in its order, and then executes them all together.
  for (const [at, name] of step.entries()) {
    await tools[name].onInputAvailable?.({ input: {}, toolCallId: `c${at}`, messages: [], context: {} });
  }
  // The last is started first, as the SDK does not say in which order it starts them.
  await Promise.all([...step.entries()].reverse().map(([at, name]) => call(tools, name, { at }, `c${at}`)));

  expect(
    done
      .slice(0, 2)
      .map(({ name }) => name)
      .sort()
  ).toEqual(["get_workflow", "list_versions"]);
  expect(done.slice(2)).toEqual([
    { name: "edit_workflow", input: { at: 2 } },
    { name: "get_workflow", input: { at: 3 } },
  ]);
});

test("a tool that is not executed, as a question to the person, stays as it is", () => {
  const ask = tool({ inputSchema: z.object({ question: z.string() }) });

  expect(arranged({ ask_user: ask }, { lookups: new Set(), approvals, order: new CallOrder() })).toEqual({
    ask_user: ask,
  });
});
