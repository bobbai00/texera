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
import type { ChatStep, ResourceReference } from "./protocol";
import { chosenOf, turnsOf } from "./turns";

let ids = 0;
const said = (messageId: string, content: string): ChatStep => ({
  id: `step-${++ids}`,
  messageId,
  role: "user",
  content,
  timestamp: 0,
  isEnd: true,
  author: { uid: 3, name: "Alice Liddell" },
});
const step = (messageId: string, more: Partial<ChatStep> = {}): ChatStep => ({
  id: `step-${++ids}`,
  messageId,
  role: "agent",
  content: "",
  timestamp: 0,
  isEnd: false,
  ...more,
});
const model = (id: number, name: string): ResourceReference => ({
  kind: "model",
  id,
  name,
  ownerEmail: "alice@example.com",
});
const found = (toolCallId: string, resources: ResourceReference[]) => ({
  toolCalls: [{ toolName: "list_resources", toolCallId, input: { kind: "model", query: "diabetes" } }],
  toolResults: [{ toolCallId, output: { text: `${resources.length} models`, resources } }],
});

describe("turnsOf", () => {
  it("reads a chat turn by turn: each message with the answer to it", () => {
    const turns = turnsOf([
      said("m1", "What models are there?"),
      step("m1", { content: "Two models.", isEnd: true }),
      said("m2", "And data?"),
    ]);

    expect(turns.map(turn => [turn.id, turn.message?.content, turn.answer, turn.done])).toEqual([
      ["m1", "What models are there?", "Two models.", true],
      ["m2", "And data?", "", false],
    ]);
  });

  it("shows an answer that was cut off as ended so: by the step the service ends it with", () => {
    // What the service tells of a chat whose answer stopped without an end: a last step, whose id ends in -cut-off,
    // that says so, after what the agent had done by then.
    const [turn] = turnsOf([
      said("m1", "Count the neurons"),
      step("m1", {
        content: "I'll read the file first.",
        toolCalls: [
          { toolName: "read_file", toolCallId: "c1", input: { path: "/dataset/a@b/Spots/v1/spots.csv" } },
          { toolName: "execute_operator", toolCallId: "c2", input: { operatorId: "op1" } },
        ],
        toolResults: [{ toolCallId: "c1", output: "spots.csv (2 KB):\na,b" }],
      }),
      step("m1", {
        id: "m1-cut-off",
        content: "This answer was cut off before it ended. Send another message to continue.",
        isEnd: true,
        toolCalls: [],
        toolResults: [],
      }),
    ]);

    expect(turn.done).toBe(true);
    expect(turn.answer).toBe("This answer was cut off before it ended. Send another message to continue.");
    // What the agent was doing when it was cut off did not go through; what it had done stays done.
    expect(turn.activities.map(({ label, state }) => [label, state])).toEqual([
      ["Read a file", "done"],
      ["Executed the workflow", "failed"],
    ]);
    expect(turn.thoughts).toEqual(["I'll read the file first."]);
  });

  it("says what the agent did in a line each, and how each went", () => {
    const [turn] = turnsOf([
      said("m1", "Build it"),
      step("m1", {
        content: "I'll read the file first.",
        toolCalls: [{ toolName: "read_file", toolCallId: "c1", input: { path: "/dataset/a@b/Pima/v1/pima.csv" } }],
        toolResults: [{ toolCallId: "c1", output: "pima.csv (2 KB):\na,b" }],
      }),
      step("m1", {
        toolCalls: [
          {
            toolName: "add_operator",
            toolCallId: "c2",
            input: { operatorId: "op1", operatorType: "CSVFileScan", summary: "Load the cohort" },
          },
        ],
        toolResults: [{ toolCallId: "c2", output: "[ERROR] Unknown operator type", isError: true }],
      }),
      step("m1", { toolCalls: [{ toolName: "execute_operator", toolCallId: "c3", input: { operatorId: "op1" } }] }),
    ]);

    expect(turn.activities).toEqual([
      { id: "c1", label: "Read a file", detail: "pima.csv", state: "done" },
      {
        id: "c2",
        label: "Added an operator",
        detail: "Load the cohort (op1)",
        state: "failed",
        problem: "Unknown operator type",
      },
      { id: "c3", label: "Executed the workflow", detail: "up to op1", state: "running" },
    ]);
    // What it says before its last step is said on the way; there is no answer until it is done.
    expect(turn.thoughts).toEqual(["I'll read the file first."]);
    expect(turn.answer).toBe("");
    expect(turn.done).toBe(false);
  });

  it("has words for every tool the agent has of its own, by the names the service gives them", () => {
    const call = (toolName: string, toolCallId: string, input: Record<string, unknown> = {}) => ({
      toolName,
      toolCallId,
      input,
    });
    const calls = [
      call("load_skill", "c1", { name: "python-udf" }),
      call("start_workflow", "c2", { name: "High-risk new patients" }),
      call("get_workflow", "c3"),
      call("list_operator_types", "c4"),
      call("get_operator_schema", "c5", { operatorTypes: ["CSVFileScan", "Filter"] }),
      call("add_operator", "c6", { operatorId: "op1", operatorType: "CSVFileScan", summary: "Load the cohort" }),
      call("modify_operator", "c7", { operatorId: "op1", summary: "Load the new cohort" }),
      call("delete_operator", "c8", { operatorId: "op2" }),
      call("execute_operator", "c9", { operatorId: "op1" }),
      call("get_operator_result", "c10", { operatorId: "op1" }),
      call("list_resources", "c11", { kind: "dataset", query: "cohort" }),
      call("describe_resource", "c12", { kind: "model", name: "Onset-risk" }),
      call("read_file", "c13", { path: "/dataset/a@b/Pima/v1/pima.csv" }),
      call("keep_as_dataset", "c14", { name: "pima-ab12", newName: "Pima" }),
      call("list_computing_units", "c15"),
      call("use_computing_unit", "c16", { computingUnitId: 4 }),
      call("create_computing_unit", "c17", { name: "Small unit", size: "Small" }),
    ];
    const [turn] = turnsOf([
      said("m1", "Build it"),
      step("m1", {
        toolCalls: calls,
        toolResults: calls.map(({ toolCallId }) => ({ toolCallId, output: "done" })),
      }),
    ]);

    expect(turn.activities.map(activity => [activity.label, activity.detail])).toEqual([
      ["Read how to do it", "python-udf"],
      ["Started a workflow", "High-risk new patients"],
      ["Read the workflow", undefined],
      ["Looked up the operator types", undefined],
      ["Read about operator types", "CSVFileScan, Filter"],
      ["Added an operator", "Load the cohort (op1)"],
      ["Changed an operator", "Load the new cohort (op1)"],
      ["Removed an operator", "op2"],
      ["Executed the workflow", "up to op1"],
      ["Read a result", "of op1"],
      ["Looked for datasets", "cohort"],
      ["Read about the model", "Onset-risk"],
      ["Read a file", "pima.csv"],
      ["Kept a dataset", "Pima"],
      ["Looked for computing units", undefined],
      ["Chose a computing unit", undefined],
      ["Made a computing unit", "Small unit"],
    ]);
    expect(turn.activities.every(activity => activity.state === "done")).toBe(true);
  });

  it("calls a tool the chat has no words for by its own name, made readable, and one never answered by the end failed", () => {
    const [turn] = turnsOf([
      said("m1", "Go"),
      step("m1", { toolCalls: [{ toolName: "get_gene_info", toolCallId: "c1", input: {} }], isEnd: true }),
    ]);

    expect(turn.activities).toEqual([{ id: "c1", label: "Get gene info", state: "failed" }]);
  });

  it("shows as cards the datasets and models the answer names, of those the agent found", () => {
    const all = [model(1, "Onset-risk"), model(2, "Readmission-risk"), model(3, "Progression")];
    const [turn] = turnsOf([
      said("m1", "Which models screen for diabetes?"),
      step("m1", found("c1", all)),
      step("m1", { content: "**Onset-risk** fits; Progression is for people who have it already.", isEnd: true }),
    ]);

    expect(turn.cards.map(card => card.name)).toEqual(["Onset-risk", "Progression"]);
  });

  it("shows all it found when the answer names none, each once", () => {
    const [turn] = turnsOf([
      said("m1", "What is there?"),
      step("m1", found("c1", [model(1, "Onset-risk"), model(2, "Readmission-risk")])),
      step("m1", found("c2", [model(2, "Readmission-risk")])),
      step("m1", { content: "There are two.", isEnd: true }),
    ]);

    expect(turn.cards.map(card => card.name)).toEqual(["Onset-risk", "Readmission-risk"]);
  });

  it("ends an answer on the question the agent asked, which is no step of its work", () => {
    const question = {
      question: "Where should this run?",
      options: [{ label: "Local unit", description: "Running now" }, { label: "A new Small unit" }],
    };
    const [turn] = turnsOf([
      said("m1", "Build it"),
      step("m1", { toolCalls: [{ toolName: "ask_user", toolCallId: "c1", input: question }], isEnd: true }),
    ]);

    expect(turn.question).toEqual(question);
    expect(turn.activities).toEqual([]);
    expect(turn.done).toBe(true);
  });

  it("shows as cards what a dataset that was kept is now, as it shows what a search found", () => {
    const kept: ResourceReference = {
      kind: "dataset",
      id: 9,
      name: "Screening-cohort",
      ownerEmail: "alice@example.com",
    };
    const [turn] = turnsOf([
      said("m1", "Keep it as Screening-cohort"),
      step("m1", {
        toolCalls: [
          { toolName: "keep_as_dataset", toolCallId: "c1", input: { name: "x", newName: "Screening-cohort" } },
        ],
        toolResults: [
          { toolCallId: "c1", output: { text: "Kept as the dataset Screening-cohort.", resources: [kept] } },
        ],
      }),
      step("m1", { content: "Kept.", isEnd: true }),
    ]);

    expect(turn.cards).toEqual([kept]);
  });
});

describe("the external resources an answer added", () => {
  const utils = {
    rid: 21,
    kind: "external-resource",
    name: "brainglobe-utils",
    description: "Shared general purpose tools for the BrainGlobe project",
    url: "https://github.com/brainglobe/brainglobe-utils",
    revision: "9f3b2c1d8e7a6b5c4d3e2f1a0b9c8d7e6f5a4b3c",
    ref: "main",
    fileCount: 87,
  };
  /** A step that adds a repository, and what the tool answered of it. */
  const adds = (toolCallId: string, output: unknown, isError = false) =>
    step("m1", {
      toolCalls: [
        {
          toolName: "add_external_resource",
          toolCallId,
          input: { url: "https://github.com/brainglobe/brainglobe-utils" },
        },
      ],
      toolResults: [{ toolCallId, output, ...(isError && { isError }) }],
    });
  const card = {
    id: 21,
    name: "brainglobe-utils",
    description: "Shared general purpose tools for the BrainGlobe project",
    url: "https://github.com/brainglobe/brainglobe-utils",
    revision: "9f3b2c1d8e7a6b5c4d3e2f1a0b9c8d7e6f5a4b3c",
  };

  it.each([
    ["the catalog's answer as text, as the Texera MCP Server gives it", JSON.stringify(utils)],
    ["the catalog's answer as the text of a result", { text: JSON.stringify(utils) }],
    ["the resource beside the words for the model", { text: "Added brainglobe-utils.", resource: utils }],
    ["the catalog's answer itself", utils],
  ])("shows as a card the resource of %s", (_, output) => {
    const [turn] = turnsOf([said("m1", "Use brainglobe-utils"), adds("c1", output)]);

    expect(turn.added).toEqual([card]);
    expect(turn.cards).toEqual([]);
  });

  it("shows each once, however often the agent added it, and none that it failed to add", () => {
    const [turn] = turnsOf([
      said("m1", "Use brainglobe-utils"),
      adds("c1", "[ERROR] GitHub could not be reached.", true),
      adds("c2", JSON.stringify(utils)),
      adds("c3", JSON.stringify(utils)),
    ]);

    expect(turn.added).toEqual([card]);
  });

  it.each([
    ["text that is not JSON", "Added it."],
    ["an answer without the resource's id", JSON.stringify({ ...utils, rid: "21" })],
    ["an answer without its address", JSON.stringify({ ...utils, url: undefined })],
    ["nothing", undefined],
  ])("shows no card of %s", (_, output) => {
    expect(turnsOf([said("m1", "Use brainglobe-utils"), adds("c1", output)])[0].added).toEqual([]);
  });

  it("says in a line each what the agent did with external resources", () => {
    const [turn] = turnsOf([
      said("m1", "Use brainglobe-utils"),
      adds("c1", JSON.stringify(utils)),
      step("m1", {
        toolCalls: [
          {
            toolName: "list_external_resource_files",
            toolCallId: "c2",
            input: { rid: 21, prefix: "brainglobe_utils/" },
          },
          {
            toolName: "read_external_resource_file",
            toolCallId: "c3",
            input: { rid: 21, path: "brainglobe_utils/brainmapper/analysis.py" },
          },
        ],
      }),
    ]);

    expect(turn.activities.map(({ label, detail }) => [label, detail])).toEqual([
      ["Added an external resource", "https://github.com/brainglobe/brainglobe-utils"],
      ["Listed the files of an external resource", "brainglobe_utils/"],
      ["Read a file of an external resource", "analysis.py"],
    ]);
  });
});

describe("chosenOf", () => {
  const question = { question: "Where?", options: [{ label: "Local unit" }, { label: "A new Small unit" }] };

  it("is the choice the next message picked, and none when the person said something else", () => {
    expect(chosenOf(question, turnsOf([said("m2", "A new Small unit")])[0])).toBe("A new Small unit");
    expect(chosenOf(question, turnsOf([said("m2", "Neither, wait")])[0])).toBeUndefined();
    expect(chosenOf(question, undefined)).toBeUndefined();
  });
});
