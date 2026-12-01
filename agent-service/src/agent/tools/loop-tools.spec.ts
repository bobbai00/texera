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

import { describe, expect, test } from "bun:test";
import type { Skill } from "../skills";
import { ASKED, createAskUserTool, createLoadSkillTool, TOOL_NAME_ASK_USER, TOOL_NAME_LOAD_SKILL } from "./loop-tools";

const skills: Skill[] = [
  { name: "first", description: "The first.", requires: [], instructions: "# First\n\nDo this." },
  { name: "second", description: "The second.", requires: ["some_tool"], instructions: "# Second\n\nDo that." },
];
const load = (name: string) =>
  (
    createLoadSkillTool(() => skills) as unknown as { execute: (input: unknown, options: unknown) => Promise<string> }
  ).execute({ name }, {});

describe("the loop's own tools", () => {
  test("are named in snake_case", () => {
    expect([TOOL_NAME_LOAD_SKILL, TOOL_NAME_ASK_USER]).toEqual(["load_skill", "ask_user"]);
  });
});

describe("load_skill", () => {
  test("returns a skill's instructions, by its name", async () => {
    expect(await load("second")).toBe("# Second\n\nDo that.");
    expect(await load(" first ")).toBe("# First\n\nDo this.");
  });

  test("says which skills there are when asked for one that is not", async () => {
    expect(await load("third")).toBe('[ERROR] There is no skill named "third". Your skills are: first, second.');
  });

  test("reads the agent's skills each time it is called, as they are then", async () => {
    const has: Skill[] = [];
    const tool = createLoadSkillTool(() => has) as unknown as {
      execute: (input: unknown, options: unknown) => Promise<string>;
    };

    expect(await tool.execute({ name: "first" }, {})).toBe(
      '[ERROR] There is no skill named "first". Your skills are: none.'
    );
    has.push(skills[0]);
    expect(await tool.execute({ name: "first" }, {})).toBe("# First\n\nDo this.");
  });
});

describe("ask_user", () => {
  test("is not executed by the agent: calling it ends the answer, and the person's choice is their next message", () => {
    expect((createAskUserTool() as { execute?: unknown }).execute).toBeUndefined();
    expect(ASKED).toBe("The person was asked. Their answer is their next message.");
  });

  test("takes a question with two to four choices", () => {
    const { inputSchema } = createAskUserTool() as unknown as {
      inputSchema: { safeParse: (input: unknown) => { success: boolean } };
    };
    const choices = (count: number) => Array.from({ length: count }, (_, at) => ({ label: `Choice ${at + 1}` }));

    expect(inputSchema.safeParse({ question: "Which?", options: choices(2) }).success).toBe(true);
    expect(inputSchema.safeParse({ question: "Which?", options: choices(4) }).success).toBe(true);
    expect(inputSchema.safeParse({ question: "Which?", options: choices(1) }).success).toBe(false);
    expect(inputSchema.safeParse({ question: "Which?", options: choices(5) }).success).toBe(false);
  });
});
