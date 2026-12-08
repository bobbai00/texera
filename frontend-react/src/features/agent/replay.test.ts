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

import { describe, expect, it } from "vitest";
import type { ChatStep } from "./protocol";
import { playedAt, replayPoint } from "./replay";

const said = (id: string, messageId: string): ChatStep => ({
  id,
  messageId,
  role: "user",
  content: "Which fruit sold best?",
  timestamp: 0,
  isEnd: true,
});
/** A step of the agent's, with the versions of the workflow that its tools said they saved. */
const step = (id: string, messageId: string, ...versions: number[]): ChatStep => ({
  id,
  messageId,
  role: "agent",
  content: "",
  timestamp: 0,
  isEnd: false,
  toolCalls: versions.map((_, at) => ({ toolName: "edit_workflow", toolCallId: `${id}-${at}`, input: {} })),
  toolResults: versions.map((version, at) => ({
    toolCallId: `${id}-${at}`,
    output: { text: "Saved.", workflow: { id: 56, version } },
  })),
});

describe("replayPoint", () => {
  const steps = [
    said("s1", "m1"),
    step("s2", "m1"),
    step("s3", "m1", 4),
    step("s4", "m1"),
    said("s5", "m2"),
    step("s6", "m2", 6, 7),
    step("s7", "m2"),
  ];

  it("stands at the last step played, in a chat of at least one", () => {
    expect(replayPoint(steps, 3)).toMatchObject({ played: 3, step: "s3" });
    // Fewer than one step, or more than the chat has, is its first or its last.
    expect(replayPoint(steps, 0)).toMatchObject({ played: 1, step: "s1" });
    expect(replayPoint(steps, 99)).toMatchObject({ played: 7, step: "s7" });
    expect(replayPoint([], 1)).toBeUndefined();
  });

  it("shows the workflow as the step saved it, with what changed since the version before the step's first", () => {
    expect(replayPoint(steps, 3)?.workflow).toEqual({ version: 4, since: 3 });
    // A step that saved twice changed what both saves changed.
    expect(replayPoint(steps, 6)?.workflow).toEqual({ version: 7, since: 5 });
  });

  it("shows the workflow as it was saved last, at a step that saved nothing", () => {
    expect(replayPoint(steps, 4)?.workflow).toEqual({ version: 4 });
    expect(replayPoint(steps, 5)?.workflow).toEqual({ version: 4 });
    expect(replayPoint(steps, 7)?.workflow).toEqual({ version: 7 });
  });

  it("shows the workflow as the chat's first change found it, before that change", () => {
    expect(replayPoint(steps, 1)?.workflow).toEqual({ version: 3 });
    expect(replayPoint(steps, 2)?.workflow).toEqual({ version: 3 });
    // A workflow whose first version the chat saved had nothing in it before.
    expect(replayPoint([said("s1", "m1"), step("s2", "m1", 1)], 1)?.workflow).toEqual({ version: 0 });
  });

  it("shows no workflow in a chat none of whose steps says what it saved, nor for what a tool failed to save", () => {
    const failed: ChatStep = {
      ...step("s2", "m1", 4),
      toolResults: [
        { toolCallId: "s2-0", output: { text: "[ERROR]", workflow: { id: 56, version: 4 } }, isError: true },
      ],
    };

    expect(replayPoint([said("s1", "m1"), step("s2", "m1")], 2)).toEqual({ played: 2, step: "s2" });
    expect(replayPoint([said("s1", "m1"), failed], 2)).toEqual({ played: 2, step: "s2" });
  });
});

describe("playedAt", () => {
  it("is up to the turn's message, and the chat's first step for a turn it does not have", () => {
    const steps = [said("s1", "m1"), step("s2", "m1"), said("s3", "m2"), step("s4", "m2")];

    expect(playedAt(steps, "m1")).toBe(1);
    expect(playedAt(steps, "m2")).toBe(3);
    expect(playedAt(steps, "m9")).toBe(1);
  });
});
