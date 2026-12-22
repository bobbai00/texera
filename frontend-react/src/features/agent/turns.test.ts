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
import { answerParts, chosenOf, resourcesOf, turnsOf } from "./turns";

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
          { toolName: "read_file", toolCallId: "c1", input: { kind: "dataset", rid: 9, vno: 1, file: "spots.csv" } },
          { toolName: "execute_workflow", toolCallId: "c2", input: { result: "op1" } },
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

  it("says what the agent did in a line each, how each went, and what each tool was given and answered", () => {
    // A file of a version, by its path in the version: what the line names is the file.
    const read = { kind: "dataset", rid: 7, vno: 1, file: "cohort/pima.csv" };
    const batch = { operations: [{ id: "op1", operatorType: "CSVFileScan", name: "Load the cohort" }] };
    const steps = [
      said("m1", "Build it"),
      step("m1", {
        content: "I'll read the file first.",
        toolCalls: [{ toolName: "read_file", toolCallId: "c1", input: read }],
        toolResults: [{ toolCallId: "c1", output: "pima.csv (2 KB):\na,b" }],
      }),
      step("m1", {
        toolCalls: [{ toolName: "edit_workflow", toolCallId: "c2", input: batch }],
        toolResults: [{ toolCallId: "c2", output: "[ERROR] Unknown operator type", isError: true }],
      }),
      step("m1", {
        toolCalls: [{ toolName: "execute_workflow", toolCallId: "c3", input: { result: "op1" } }],
      }),
    ];
    const [turn] = turnsOf(steps);

    // What a tool was given is laid out as the agent wrote it, to be read.
    const laidOut = (input: unknown) => JSON.stringify(input, null, 2);
    expect(turn.activities).toEqual([
      {
        id: "c1",
        label: "Read a file",
        detail: "pima.csv",
        state: "done",
        given: laidOut(read),
        answered: "pima.csv (2 KB):\na,b",
        step: steps[1].id,
      },
      {
        id: "c2",
        label: "Wrote 1 operation",
        detail: "Load the cohort",
        state: "failed",
        problem: "Unknown operator type",
        given: laidOut(batch),
        answered: "[ERROR] Unknown operator type",
        step: steps[2].id,
      },
      {
        id: "c3",
        label: "Executed the workflow",
        detail: "up to op1",
        state: "running",
        given: laidOut({ result: "op1" }),
        step: steps[3].id,
      },
    ]);
    // What it says before its last step is said on the way; there is no answer until it is done.
    expect(turn.thoughts).toEqual(["I'll read the file first."]);
    expect(turn.answer).toBe("");
    expect(turn.done).toBe(false);
    // In a chat where nothing is under way, as a replay of one, what no tool answered did not go through.
    expect(turnsOf(steps, true)[0].activities.at(-1)?.state).toBe("failed");
  });

  it("says of a batch how many operations it wrote and how much it deleted, the version it saved and the execution it started", () => {
    const batch = (toolCallId: string, input: Record<string, unknown>, output: unknown = "Done.") => ({
      toolCalls: [{ toolName: "edit_workflow", toolCallId, input }],
      toolResults: [{ toolCallId, output }],
    });
    const scan = { id: "op1", operatorType: "CSVFileScan", name: "Load the sales" };
    const filter = { id: "op2", operatorType: "Filter" };
    const [turn] = turnsOf([
      said("m1", "Which fruit sold best?"),
      step(
        "m1",
        batch(
          "c1",
          { operations: [scan, filter] },
          { text: "Wrote op1, op2.", workflow: { id: 56, version: 4 }, execution: { id: 91 } }
        )
      ),
      // What a batch deletes may be operations, versions and external resources alike.
      step("m1", batch("c2", { operations: [filter], delete: ["op7", "version-1"] })),
      step("m1", batch("c3", { delete: ["op2"] })),
      step("m1", batch("c4", {})),
    ]);

    expect(turn.activities.map(({ label, detail, version, execution }) => [label, detail, version, execution])).toEqual(
      [
        ["Wrote 2 operations", "Load the sales, Filter", 4, 91],
        ["Wrote 1 operation, deleted 2 from the workflow", "Filter", undefined, undefined],
        ["Deleted 1 from the workflow", "op2", undefined, undefined],
        ["Changed the workflow", undefined, undefined, undefined],
      ]
    );
  });

  it("opens a line to what its tool was given and the words it answered, each cut where they run long", () => {
    const [turn] = turnsOf([
      said("m1", "Read it"),
      step("m1", {
        toolCalls: [
          { toolName: "read_file", toolCallId: "c1", input: { kind: "dataset", rid: 7, vno: 1, file: "pima.csv" } },
          { toolName: "list_resources", toolCallId: "c2", input: { kind: "dataset", query: "y".repeat(7000) } },
          { toolName: "get_workflow", toolCallId: "c3", input: {} },
        ],
        toolResults: [
          { toolCallId: "c1", output: "x".repeat(7000) },
          { toolCallId: "c2", output: { text: "1 dataset: Fruit-sales", resources: [] } },
          { toolCallId: "c3", output: "" },
        ],
      }),
    ]);

    const [read, looked, got] = turn.activities;
    expect(read.answered).toHaveLength(6000 + "\n…".length);
    expect(read.answered?.endsWith("\n…")).toBe(true);
    expect(looked.answered).toBe("1 dataset: Fruit-sales");
    expect(looked.given).toHaveLength(6000 + "\n…".length);
    expect(looked.given?.startsWith('{\n  "kind": "dataset",\n  "query": "yyy')).toBe(true);
    // A tool that was given nothing and answered nothing has nothing to open to.
    expect(got.given).toBeUndefined();
    expect(got.answered).toBeUndefined();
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
      call("edit_workflow", "c6", {
        operations: [{ id: "op1", operatorType: "CSVFileScan", name: "Load the cohort" }],
        delete: ["op2"],
      }),
      call("execute_workflow", "c9", { result: "op1:output-0" }),
      call("execute_workflow", "c9b"),
      call("get_operator_result", "c10", { operatorId: "op1" }),
      call("list_resources", "c11", { kind: "dataset", query: "cohort" }),
      call("describe_resource", "c12", { kind: "model", name: "Onset-risk" }),
      call("read_file", "c13", { kind: "dataset", rid: 7, vno: 1, file: "pima.csv" }),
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
      ["Wrote 1 operation, deleted 1 from the workflow", "Load the cohort"],
      ["Executed the workflow", "up to op1:output-0"],
      ["Executed the workflow", undefined],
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

    expect(turn.activities).toMatchObject([{ id: "c1", label: "Get gene info", state: "failed" }]);
  });

  it("says of a search what was looked for and how many it found, and draws none of them by itself", () => {
    const [turn] = turnsOf([
      said("m1", "Which models screen for diabetes?"),
      step("m1", found("c1", [model(1, "Onset-risk"), model(2, "Readmission-risk"), model(3, "Progression")])),
      step("m1", { content: "**Onset-risk** fits.", isEnd: true }),
    ]);

    expect(turn.activities.map(({ label, detail }) => [label, detail])).toEqual([
      ["Looked for models", "diabetes · 3 found"],
    ]);
    // What a turn shows is what the agent did and said: the cards are where its answer links to a resource.
    expect(Object.keys(turn).toSorted()).toEqual(["activities", "answer", "done", "id", "message", "thoughts"]);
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
});

describe("resourcesOf", () => {
  it("knows each resource the chat's tools named by its link, whichever answer named it, by what was said last", () => {
    const kept: ResourceReference = {
      kind: "dataset",
      id: 9,
      name: "Screening-cohort",
      ownerEmail: "alice@example.com",
    };
    const known = resourcesOf([
      said("m1", "Which models screen for diabetes?"),
      step("m1", found("c1", [model(1, "Onset-risk"), model(2, "Readmission-risk")])),
      step("m1", { content: "Two do.", isEnd: true }),
      said("m2", "Keep the cohort"),
      step("m2", found("c2", [{ ...model(2, "Readmission-risk"), description: "Who comes back within 30 days" }])),
      step("m2", {
        toolCalls: [
          { toolName: "keep_as_dataset", toolCallId: "c3", input: { name: "x", newName: "Screening-cohort" } },
        ],
        toolResults: [
          { toolCallId: "c3", output: { text: "Kept as the dataset Screening-cohort.", resources: [kept] } },
        ],
      }),
    ]);

    expect([...known.keys()]).toEqual(["/models/1", "/models/2", "/datasets/9"]);
    expect(known.get("/models/2")).toMatchObject({ description: "Who comes back within 30 days" });
    expect(known.get("/datasets/9")).toEqual(kept);
  });

  it("knows nothing of what a tool failed to find, or named without what a card needs", () => {
    const known = resourcesOf([
      said("m1", "Find it"),
      step("m1", {
        toolCalls: [
          { toolName: "list_resources", toolCallId: "c1", input: { kind: "model" } },
          { toolName: "list_resources", toolCallId: "c2", input: { kind: "model" } },
          { toolName: "list_resources", toolCallId: "c3", input: { kind: "model" } },
        ],
        toolResults: [
          { toolCallId: "c1", output: { text: "[ERROR] no", resources: [model(1, "Onset-risk")] }, isError: true },
          { toolCallId: "c2", output: { text: "1 model", resources: [{ kind: "workflow", id: 4, name: "Sales" }] } },
          { toolCallId: "c3", output: "1 model: Onset-risk" },
        ],
      }),
    ]);

    expect(known.size).toBe(0);
  });
});

describe("answerParts", () => {
  const known = (link: string) => ["/datasets/12", "/models/3", "/external-resources/58"].includes(link);

  it("makes a card of each line that is a link to a resource the chat knows, and nothing more", () => {
    const answer = [
      "The 2024 sales are in this dataset:",
      "",
      "[Fruit-sales](/datasets/12)",
      "",
      "Shall I total it by fruit?",
    ].join("\n");

    expect(answerParts(answer, known)).toEqual([
      { type: "words", text: "The 2024 sales are in this dataset:\n" },
      { type: "cards", links: ["/datasets/12"] },
      { type: "words", text: "Shall I total it by fruit?" },
    ]);
  });

  it("keeps cards one after another as one run, as a list's items too, each resource once", () => {
    const answer = [
      "Two fit:",
      "- [Fruit-sales](/datasets/12)",
      "",
      "1. [Ripeness](/models/3)",
      "* [Fruit-sales](/datasets/12)",
    ].join("\n");

    expect(answerParts(answer, known)).toEqual([
      { type: "words", text: "Two fit:" },
      { type: "cards", links: ["/datasets/12", "/models/3"] },
    ]);
  });

  it("makes a card of a line that begins with a resource's link and says something of it, which follows the card", () => {
    // As an agent lists what it found: each resource's link, a colon or a dash, and a line about it.
    const answer = [
      "You have two that fit:",
      "",
      "- [Fruit-sales](/datasets/12): what each stand sold in 2024, by fruit.",
      "- **[Ripeness](/models/3)** — tells ripe fruit from a photo.",
      "",
      "The first is the larger.",
    ].join("\n");

    expect(answerParts(answer, known)).toEqual([
      { type: "words", text: "You have two that fit:\n" },
      { type: "cards", links: ["/datasets/12"] },
      { type: "words", text: "What each stand sold in 2024, by fruit." },
      { type: "cards", links: ["/models/3"] },
      { type: "words", text: "Tells ripe fruit from a photo.\n\nThe first is the larger." },
    ]);
  });

  it("makes a card of a link that is a heading, bold, or ends in a colon, and none of one a sentence goes on from", () => {
    expect(answerParts("### [Fruit-sales](/datasets/12)", known)).toEqual([{ type: "cards", links: ["/datasets/12"] }]);
    expect(answerParts("**[Fruit-sales](/datasets/12):**", known)).toEqual([
      { type: "cards", links: ["/datasets/12"] },
    ]);
    expect(answerParts("1. [Ripeness](/models/3) - from photos", known)).toEqual([
      { type: "cards", links: ["/models/3"] },
      { type: "words", text: "From photos" },
    ]);
    const sentence = "[Fruit-sales](/datasets/12) is the larger of the two.";
    expect(answerParts(sentence, known)).toEqual([{ type: "words", text: sentence }]);
    const hyphenated = "[Fruit-sales](/datasets/12)-based totals";
    expect(answerParts(hyphenated, known)).toEqual([{ type: "words", text: hyphenated }]);
  });

  it("leaves among the words a link in a sentence, one to what the chat does not know, and one in code", () => {
    const answer = [
      "I read [Fruit-sales](/datasets/12) first.",
      "[Vegetable-sales](/datasets/99)",
      "[The docs](https://texera.apache.org)",
      "```",
      "[Fruit-sales](/datasets/12)",
      "```",
    ].join("\n");

    expect(answerParts(answer, known)).toEqual([{ type: "words", text: answer }]);
  });

  it("is the answer's words alone when it links to nothing, and nothing for no answer", () => {
    expect(answerParts("Apples sold best.", known)).toEqual([{ type: "words", text: "Apples sold best." }]);
    expect(answerParts("", known)).toEqual([]);
  });
});

describe("the external resources the agent added", () => {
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
    kind: "external-resource",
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
  ])("knows by its link the resource of %s", (_, output) => {
    const known = resourcesOf([said("m1", "Use brainglobe-utils"), adds("c1", output)]);

    expect([...known]).toEqual([["/external-resources/21", card]]);
  });

  it("knows each once, however often the agent added it, and none that it failed to add", () => {
    const failed = resourcesOf([
      said("m1", "Use brainglobe-utils"),
      adds("c1", "[ERROR] GitHub could not be reached.", true),
    ]);
    const added = resourcesOf([
      said("m1", "Use brainglobe-utils"),
      adds("c1", "[ERROR] GitHub could not be reached.", true),
      adds("c2", JSON.stringify(utils)),
      adds("c3", JSON.stringify(utils)),
    ]);

    expect(failed.size).toBe(0);
    expect([...added]).toEqual([["/external-resources/21", card]]);
  });

  it.each([
    ["text that is not JSON", "Added it."],
    ["an answer without the resource's id", JSON.stringify({ ...utils, rid: "21" })],
    ["an answer without its address", JSON.stringify({ ...utils, url: undefined })],
    ["nothing", undefined],
  ])("knows no resource of %s", (_, output) => {
    expect(resourcesOf([said("m1", "Use brainglobe-utils"), adds("c1", output)]).size).toBe(0);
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
