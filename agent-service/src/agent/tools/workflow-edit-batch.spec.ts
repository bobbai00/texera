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
import { createEditWorkflowTool, type ToolContext } from "./workflow-edit-tools";
import type { EditArguments } from "./workflow-edit-batch";
import { isErrorResult, toolResultText, type RichToolResult } from "./tools-utility";
import { WorkflowState } from "../workflow-state";
import type { WorkflowContent } from "../../types/workflow";
import {
  anyVersion,
  operation,
  pipeline,
  read,
  readsOf,
  testMetadata,
  testOperatorType,
  TEST_SETTINGS_SCHEMA,
  version,
  workflowOf,
} from "../../testing/workflow.fixture";

// A batch of edit_workflow as it is checked and made (workflow-edit-batch.ts): the operations it adds, each with a
// result for each of its output ports, the ones it changes and deletes, the results each reads, and every mistake
// that stops it, named by what it is of. The tool works on the test types of the fixture, in a real
// WorkflowSystemMetadata filled in memory, as it does with the types a deployment has, and on one more type, whose
// settings start at defaults.
const metadataStore = testMetadata();
metadataStore.loadFromMetadata({
  operators: [
    testOperatorType("TestDefaults", 1, {
      ...TEST_SETTINGS_SCHEMA,
      properties: { title: { type: "string", default: "untitled" }, count: { type: "number", default: 10 } },
    }),
  ],
  groups: [],
});
const context: ToolContext = { metadataStore, version: anyVersion };

/** What the tool answers: a mistake's words, or the change's words with the operations it wrote. */
type Answer = string | RichToolResult;
type Execute = (args: EditArguments, options: { toolCallId: string; messages: [] }) => Promise<Answer>;

/** Calls the tool as the SDK does, with what it gives every call. */
async function edit(state: WorkflowState, args: EditArguments, toolContext: ToolContext = context): Promise<Answer> {
  const execute = createEditWorkflowTool(state, toolContext).execute as unknown as Execute;
  return await execute(args, { toolCallId: "test-call", messages: [] });
}

const textOf = (answer: Answer): string => toolResultText(answer);
/** The operations an answer says the batch wrote, by their ids on the workflow, in the batch's order. */
const writtenBy = (answer: Answer): string[] => (typeof answer === "string" ? [] : (answer.operations as string[]));
/** An id the tool gives a new operation of a type: the type, then a uuid, as the app makes one. */
const operatorId = (type: string) => new RegExp(`^${type}-operator-[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$`);

function stateOf(content: WorkflowContent): WorkflowState {
  const state = new WorkflowState();
  state.setWorkflowContent(content);
  return state;
}

describe("edit_workflow: a batch", () => {
  test("builds a whole pipeline in one call, with operations that read others of the batch wherever they are in the list", async () => {
    const state = new WorkflowState();

    const answer = await edit(state, {
      operations: [
        // The count is written first, and reads the filter that is written after it.
        { id: "op3", operatorType: "TestOp", name: "Count by region", reads: { "input-0": [{ result: "op2" }] } },
        { id: "op1", operatorType: "TestScan", name: "Load fruit sales", settings: { title: "sales" } },
        { id: "op2", operatorType: "TestOp", name: "Keep 2024", reads: { "input-0": [{ result: "op1" }] } },
      ],
    });

    // Each new operation has an id of its own on the workflow, which the answer gives beside its name in the batch.
    const [count, scan, keep] = writtenBy(answer);
    expect([count, scan, keep]).toEqual([
      expect.stringMatching(operatorId("TestOp")),
      expect.stringMatching(operatorId("TestScan")),
      expect.stringMatching(operatorId("TestOp")),
    ]);
    expect(answer).toEqual({
      text:
        "Changed the workflow:\n" +
        `- op3 (TestOp): added as ${count}, makes ${count}:output-0\n  input-0 reads ${keep}:output-0\n` +
        `- op1 (TestScan): added as ${scan}, makes ${scan}:output-0\n` +
        `- op2 (TestOp): added as ${keep}, makes ${keep}:output-0\n  input-0 reads ${scan}:output-0`,
      operations: [count, scan, keep],
    });
    const content = state.getWorkflowContent();
    // Each comes after the ones it reads, whatever the batch's order, and makes one result for its output port.
    expect(content.operations.map(each => [each.id, each.name])).toEqual([
      [scan, "Load fruit sales"],
      [keep, "Keep 2024"],
      [count, "Count by region"],
    ]);
    expect(content.results.map(each => [each.id, each.operation, each.port, each.kept])).toEqual([
      [`${scan}:output-0`, scan, "output-0", false],
      [`${keep}:output-0`, keep, "output-0", false],
      [`${count}:output-0`, count, "output-0", false],
    ]);
    expect(readsOf(content)).toEqual([`${keep}:output-0→${count}:input-0`, `${scan}:output-0→${keep}:input-0`]);
    expect(content.reads.map(each => each.id)).toEqual([
      expect.stringMatching(/^read-/),
      expect.stringMatching(/^read-/),
    ]);
    expect(content.operations[0]).toMatchObject({
      operatorType: "TestScan",
      operatorVersion: "1.0",
      settings: { title: "sales" },
      inputPorts: [],
      outputPorts: [{ portID: "output-0" }],
    });
    expect(content.operations[1].inputPorts).toEqual([
      { portID: "input-0", displayName: "in-0", disallowMultiInputs: false, isDynamicPort: false },
    ]);
  });

  test("starts a new operation's settings at its type's defaults, with the batch's over them, and names it by its type when the batch gives no name", async () => {
    const state = new WorkflowState();

    const answer = await edit(state, {
      operations: [
        { id: "op1", operatorType: "TestDefaults", settings: { count: 3 } },
        { id: "op2", operatorType: "TestScan", name: "  " },
      ],
    });

    const [defaults, scan] = writtenBy(answer);
    const content = state.getWorkflowContent();
    expect(content.operations.find(each => each.id === defaults)).toMatchObject({
      name: "TestDefaults",
      settings: { title: "untitled", count: 3 },
    });
    expect(content.operations.find(each => each.id === scan)?.name).toBe("TestScan");
  });

  test("changes an operation that is there: its settings are merged, its name is set, and a port given reads anew", async () => {
    const content = pipeline();
    content.operations[2].settings = { title: "kept", count: 1 };
    const state = stateOf(content);

    const answer = await edit(state, {
      operations: [
        { id: "op3", settings: { count: 5 }, name: "Count twice", reads: { "input-0": [{ result: "op1" }] } },
      ],
    });

    expect(answer).toEqual({
      text: "Changed the workflow:\n- op3 (TestOp): changed\n  input-0 reads op1:output-0",
      operations: ["op3"],
    });
    expect(state.getWorkflowContent().operations.find(each => each.id === "op3")).toMatchObject({
      operatorType: "TestOp",
      name: "Count twice",
      settings: { title: "kept", count: 5 },
    });
    // What op3 read from op2 is gone: the reads given take the place of what the port read.
    expect(readsOf(state.getWorkflowContent())).toEqual(["op1:output-0→op2:input-0", "op1:output-0→op3:input-0"]);
  });

  test("deletes an operation with its result and every read of it or into it, and says which operation reads nothing since", async () => {
    const state = stateOf(pipeline());

    const answer = await edit(state, { delete: ["op2"] });

    expect(answer).toEqual({
      text: "Changed the workflow:\n- op2: deleted, with 1 result. op3 now reads nothing into input-0",
      operations: [],
    });
    const content = state.getWorkflowContent();
    expect(content.operations.map(each => each.id)).toEqual(["op1", "op3"]);
    expect(content.results.map(each => each.id)).toEqual(["op1:output-0", "op3:output-0"]);
    expect(content.reads).toEqual([]);
  });

  test("writes, changes and deletes in one batch: what is written in place of a deleted operation is read instead", async () => {
    const state = stateOf(pipeline());

    const answer = await edit(state, {
      operations: [
        { id: "op4", operatorType: "TestOp", name: "Keep 2025", reads: { "input-0": [{ result: "op1" }] } },
        { id: "op3", reads: { "input-0": [{ result: "op4" }] } },
      ],
      delete: ["op2"],
    });

    // op3 reads op4 by the batch, so nothing reads nothing.
    const [replacement] = writtenBy(answer);
    expect(textOf(answer)).toBe(
      "Changed the workflow:\n" +
        `- op4 (TestOp): added as ${replacement}, makes ${replacement}:output-0\n  input-0 reads op1:output-0\n` +
        `- op3 (TestOp): changed\n  input-0 reads ${replacement}:output-0\n` +
        "- op2: deleted, with 1 result"
    );
    expect(writtenBy(answer)).toEqual([replacement, "op3"]);
    expect(readsOf(state.getWorkflowContent())).toEqual([
      `op1:output-0→${replacement}:input-0`,
      `${replacement}:output-0→op3:input-0`,
    ]);
  });

  test("is one change for whoever watches the workflow, which leaves what was there as it was", async () => {
    const state = stateOf(pipeline());
    const before = state.getWorkflowContent();
    let changes = 0;
    const subscription = state.getWorkflowChangedStream().subscribe(() => changes++);

    await edit(
      state,
      {
        operations: [
          { id: "op4", operatorType: "TestOp", reads: { "input-0": [{ result: "op3" }] } },
          { id: "op5", operatorType: "TestOp", reads: { "input-0": [{ result: "op4" }] } },
        ],
      },
      { ...context, placeOnlyNew: true }
    );
    subscription.unsubscribe();

    const after = state.getWorkflowContent();
    expect(changes).toBe(1);
    expect(after.operations).toHaveLength(5);
    expect(after.operations.slice(0, 3)).toEqual(before.operations);
    expect(after.results.slice(0, 3)).toEqual(before.results);
    expect(after.reads.slice(0, 2)).toEqual(before.reads);
  });
});

describe("edit_workflow: a batch with a mistake", () => {
  test("changes nothing, and names every mistake by what it is of", async () => {
    const content = pipeline();
    content.operations[1].settings = { title: "kept" };
    const state = stateOf(content);
    const before = state.getWorkflowContent();
    let changes = 0;
    const subscription = state.getWorkflowChangedStream().subscribe(() => changes++);

    const answer = await edit(state, {
      operations: [
        { id: "op4", operatorType: "TestOp", name: "fine", reads: { "input-0": [{ result: "op3" }] } },
        { id: "op4", operatorType: "TestOp" },
        { id: "op1", operatorType: "TestOp" },
        { id: "op2", settings: { count: "many" } },
        { id: "op2:output-0", operatorType: "TestOp" },
        { id: "op5" },
        { id: "op6", operatorType: "Pivot" },
        { id: "op7", operatorType: "TestOp", settings: { title: 7 } },
        { id: "op8", operatorType: "TestOp", reads: { left: [{ result: "op1" }] } },
        { id: "op9", operatorType: "TestOp", reads: { "input-0": [{ result: "op9" }] } },
        { id: "op10", operatorType: "TestOp", reads: { "input-0": [{ result: "op99" }] } },
        { id: "op11", operatorType: "TestFileScan" },
        {
          id: "op12",
          operatorType: "TestFileScan",
          settings: { fileName: "/dataset/alice@example.com/sales/v1/sales.csv" },
          reads: { "setting:fileName": [{ rid: 12, vno: 3, file: "sales.csv" }] },
        },
        { id: "op3:output-0", name: "x" },
      ],
      delete: ["ghost", "op3", "op2", "op1:output-0"],
    });
    subscription.unsubscribe();

    expect(isErrorResult(answer)).toBe(true);
    expect(textOf(answer).split("\n")).toEqual([
      "[ERROR] Nothing was changed: the batch has 16 mistakes.",
      "- ghost: cannot be deleted: the workflow has nothing of this id.",
      "- op1:output-0: is a result, which goes with the operation that makes it: delete op1 to remove it.",
      "- op4: is written twice in this batch. Write each operation once.",
      "- op1: is an operation of the workflow, and an entry with an operatorType adds a new one. Leave out " +
        "operatorType to change it, or name the new operation by a name that nothing on the workflow has, such as new1.",
      "- op2: is both written and deleted in this batch. Write a replacement as a new operation.",
      "- op2:output-0: is the id of something on the workflow. Name a new operation by a name that nothing on the " +
        "workflow has, such as new1.",
      "- op5: is no operation of the workflow, and a new operation needs its operatorType.",
      '- op6: unknown operator type "Pivot". list_operator_types names the types that exist.',
      "- op3:output-0: is a resource of the workflow, and a batch writes operations.",
      '- op7: invalid settings for "TestOp": title: must be string. Expected: required: [], properties: {}.',
      "- op12: fileName holds a value of its own. A file of a version is read into setting:fileName instead: leave " +
        "fileName out of the settings.",
      "- op4: reads op3, which this batch deletes.",
      "- op8: has no port left. Its ports are input-0, code.",
      "- op9: cannot read its own result.",
      "- op10: reads op99, which is neither a result nor an operation of the workflow or of this batch.",
      '- op11: reads the file it loads into setting:fileName: give {"setting:fileName": [{"rid": …, "vno": …, ' +
        '"file": …}]} in its reads.',
      "Fix them and send the whole batch again.",
    ]);
    expect(state.getWorkflowContent()).toEqual(before);
    expect(changes).toBe(0);
  });

  test("refuses settings that are wrong once they are merged into the ones the operation has", async () => {
    const content = pipeline();
    content.operations[1].settings = { title: "kept" };
    const state = stateOf(content);

    const answer = await edit(state, { operations: [{ id: "op2", settings: { count: "many" } }] });

    expect(textOf(answer)).toStartWith(
      '[ERROR] Nothing was changed: the batch has 1 mistake.\n- op2: invalid settings for "TestOp": count: must be number.'
    );
    expect(textOf(answer)).toEndWith("Fix it and send the whole batch again.");
    expect(state.getWorkflowContent().operations.find(each => each.id === "op2")?.settings).toEqual({ title: "kept" });
  });

  test("refuses a batch that writes and deletes nothing", async () => {
    const state = stateOf(pipeline());

    for (const empty of [{}, { operations: [] }, { operations: [], delete: [] }]) {
      expect(await edit(state, empty)).toBe(
        "[ERROR] The batch is empty: give operations to write, things to delete, or both."
      );
    }
  });

  test("takes the same batch again once its mistake is fixed", async () => {
    const state = stateOf(pipeline());

    const wrong = await edit(state, {
      operations: [{ id: "op4", operatorType: "TestOp", reads: { "input-0": [{ result: "ghost" }] } }],
    });
    const fixed = await edit(state, {
      operations: [{ id: "op4", operatorType: "TestOp", reads: { "input-0": [{ result: "op3" }] } }],
    });

    expect(isErrorResult(wrong)).toBe(true);
    const [added] = writtenBy(fixed);
    expect(textOf(fixed)).toBe(
      `Changed the workflow:\n- op4 (TestOp): added as ${added}, makes ${added}:output-0\n  input-0 reads op3:output-0`
    );
  });
});

describe("edit_workflow: reading results", () => {
  test("reads a result by its id, by the operation that makes it, or by the operation and one of its output ports", async () => {
    const state = stateOf(
      workflowOf({
        operations: [operation("scan", "TestScan"), operation("split", "TestSplit")],
        reads: [read("scan:output-0", "split")],
      })
    );

    const answer = await edit(state, {
      operations: [
        {
          id: "op1",
          operatorType: "TestJoinOp",
          name: "Join",
          reads: { "input-0": [{ result: "split:output-1" }], "input-1": [{ result: "split" }] },
        },
        {
          id: "op2",
          operatorType: "TestOp",
          name: "Keep",
          reads: { "input-0": [{ result: "split", outputPort: "output-1" }] },
        },
      ],
    });

    const [join, keep] = writtenBy(answer);
    expect(textOf(answer)).toBe(
      "Changed the workflow:\n" +
        `- op1 (TestJoinOp): added as ${join}, makes ${join}:output-0\n` +
        "  input-0 reads split:output-1\n  input-1 reads split:output-0\n" +
        `- op2 (TestOp): added as ${keep}, makes ${keep}:output-0\n  input-0 reads split:output-1`
    );
    expect(readsOf(state.getWorkflowContent())).toEqual([
      "scan:output-0→split:input-0",
      `split:output-1→${join}:input-0`,
      `split:output-0→${join}:input-1`,
      `split:output-1→${keep}:input-0`,
    ]);
  });

  test("reads into each port of an operation that has two, and several results into one port", async () => {
    const state = stateOf(pipeline());

    const answer = await edit(state, {
      operations: [
        {
          id: "op4",
          operatorType: "TestJoinOp",
          name: "Join",
          reads: { "input-0": [{ result: "op1" }], "input-1": [{ result: "op2:output-0" }, { result: "op3" }] },
        },
      ],
    });

    const [join] = writtenBy(answer);
    expect(textOf(answer)).toBe(
      "Changed the workflow:\n" +
        `- op4 (TestJoinOp): added as ${join}, makes ${join}:output-0\n` +
        "  input-0 reads op1:output-0\n" +
        "  input-1 reads op2:output-0; op3:output-0"
    );
    expect(readsOf(state.getWorkflowContent())).toEqual([
      "op1:output-0→op2:input-0",
      "op2:output-0→op3:input-0",
      `op1:output-0→${join}:input-0`,
      `op2:output-0→${join}:input-1`,
      `op3:output-0→${join}:input-1`,
    ]);
  });

  test("keeps what an operation reads into a port the batch leaves out, and reads nothing there for an empty list", async () => {
    const state = stateOf(pipeline());

    const kept = await edit(state, { operations: [{ id: "op3", settings: { title: "t" } }] });
    expect(textOf(kept)).toBe("Changed the workflow:\n- op3 (TestOp): changed");
    expect(readsOf(state.getWorkflowContent())).toEqual(["op1:output-0→op2:input-0", "op2:output-0→op3:input-0"]);

    const cleared = await edit(state, { operations: [{ id: "op3", reads: { "input-0": [] } }] });
    expect(textOf(cleared)).toBe("Changed the workflow:\n- op3 (TestOp): changed\n  input-0 reads nothing");
    expect(readsOf(state.getWorkflowContent())).toEqual(["op1:output-0→op2:input-0"]);
  });

  test("names what a data port cannot read: a version, numbers, an output port there is not, what the batch deletes", async () => {
    const state = stateOf(
      workflowOf({
        operations: [operation("scan", "TestFileScan"), operation("split", "TestSplit")],
        versions: [version("v1", 12, 3)],
        reads: [read("v1", "scan", "setting:fileName", { file: "sales.csv" }), read("scan:output-0", "split")],
      })
    );
    const before = state.getWorkflowContent();

    const answer = await edit(state, {
      operations: [
        { id: "op1", operatorType: "TestOp", reads: { "input-0": [{ result: "v1" }] } },
        { id: "op2", operatorType: "TestOp", reads: { "input-0": [{ rid: 12, vno: 3 }] } },
        { id: "op3", operatorType: "TestOp", reads: { "input-0": [{ result: "split", outputPort: "output-7" }] } },
        {
          id: "op4",
          operatorType: "TestOp",
          reads: { "input-0": [{ result: "split:output-1", outputPort: "output-0" }] },
        },
        { id: "op5", operatorType: "TestOp", reads: { "input-0": [{ result: "scan:output-0" }] } },
        { id: "op6", operatorType: "TestOp", reads: { "input-0": [{ result: "scan" }] } },
        { id: "op7", operatorType: "TestScan", reads: { "input-0": [{ result: "split" }] } },
      ],
      delete: ["scan"],
    });

    expect(textOf(answer).split("\n")).toEqual([
      "[ERROR] Nothing was changed: the batch has 7 mistakes.",
      "- op1: reads v1 into input-0, and v1 is a version: a data port reads results.",
      '- op2: input-0 is a data port, which reads a result: give {"result": <the result\'s id>} alone.',
      "- op3: reads output port output-7 of split, whose output ports are output-0, output-1.",
      "- op4: reads split:output-1, which is a result: outputPort goes with an operation's id, not a result's.",
      "- op5: reads scan:output-0, which this batch deletes.",
      "- op6: reads scan, which this batch deletes.",
      "- op7: has no port input-0. Its ports are code.",
      "Fix them and send the whole batch again.",
    ]);
    expect(state.getWorkflowContent()).toEqual(before);
  });

  test("refuses reads that would go in a circle, naming the operations as the batch does", async () => {
    const state = stateOf(pipeline());
    const before = state.getWorkflowContent();

    const back = await edit(state, { operations: [{ id: "op2", reads: { "input-0": [{ result: "op3" }] } }] });
    const between = await edit(state, {
      operations: [
        { id: "op4", operatorType: "TestOp", reads: { "input-0": [{ result: "op5" }] } },
        { id: "op5", operatorType: "TestOp", reads: { "input-0": [{ result: "op4" }] } },
      ],
    });

    const circle = ": these read one another in a circle. An operation cannot read a result made from its own.";
    expect(textOf(back)).toBe(
      `[ERROR] Nothing was changed: the batch has 1 mistake.\n- op2 → op3 → op2${circle}\nFix it and send the whole batch again.`
    );
    expect(textOf(between)).toContain(`\n- op4 → op5 → op4${circle}\n`);
    expect(state.getWorkflowContent()).toEqual(before);
  });

  test("refuses more reads than a port takes", async () => {
    const content = pipeline();
    // A port of op3 that takes one result, as a type's port says where it disallows several.
    content.operations[2].inputPorts[0].disallowMultiInputs = true;
    const state = stateOf(content);

    const answer = await edit(state, {
      operations: [
        { id: "op3", reads: { "input-0": [{ result: "op1" }, { result: "op2" }] } },
        {
          id: "op4",
          operatorType: "TestFileScan",
          reads: {
            "setting:fileName": [
              { rid: 12, vno: 3, file: "a.csv" },
              { rid: 12, vno: 3, file: "b.csv" },
            ],
          },
        },
      ],
    });

    expect(textOf(answer).split("\n")).toEqual([
      "[ERROR] Nothing was changed: the batch has 2 mistakes.",
      "- op3: input-0 takes one read, and this batch gives it 2.",
      "- op4: setting:fileName takes one read, and this batch gives it 2.",
      "Fix them and send the whole batch again.",
    ]);
    expect(readsOf(state.getWorkflowContent())).toEqual(["op1:output-0→op2:input-0", "op2:output-0→op3:input-0"]);
  });
});
