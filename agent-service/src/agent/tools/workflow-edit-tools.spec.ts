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
import { z } from "zod";
import { createEditWorkflowTool, TOOL_NAME_EDIT_WORKFLOW, type ToolContext } from "./workflow-edit-tools";
import type { EditArguments } from "./workflow-edit-batch";
import { isErrorResult, toolResultText, type RichToolResult } from "./tools-utility";
import type { ExecutionOutcome } from "./workflow-execution-tools";
import { WorkflowState } from "../workflow-state";
import { ChangeRefused } from "../../api/room-api";
import type { Point, WorkflowContent } from "../../types/workflow";
import { anyVersion, pipeline, testMetadata } from "../../testing/workflow.fixture";

// What edit_workflow does with a batch once it is checked (workflow-edit-tools.ts): it asks the person, where they
// approve what the agent changes; it puts what the batch adds on the canvas; it makes the change where the workflow
// is kept, as in its room, and hands a refusal from there to the model; it executes what the batch wrote; and what its
// description and its input say to the model. The batch itself is checked and made as workflow-edit-batch.spec.ts
// and workflow-edit-reads.spec.ts say.
const metadataStore = testMetadata();
const context: ToolContext = { metadataStore, version: anyVersion };

/** What the tool answers: a mistake's words, or the change's words with the operations it wrote. */
type Answer = string | RichToolResult;
type Execute = (
  args: EditArguments,
  options: { toolCallId: string; messages: []; abortSignal?: AbortSignal }
) => Promise<Answer>;

/** Calls the tool as the SDK does, with what it gives every call. */
async function edit(
  state: WorkflowState,
  args: EditArguments,
  toolContext: ToolContext = context,
  abortSignal?: AbortSignal
): Promise<Answer> {
  const execute = createEditWorkflowTool(state, toolContext).execute as unknown as Execute;
  return await execute(args, { toolCallId: "test-call", messages: [], abortSignal });
}

const textOf = (answer: Answer): string => toolResultText(answer);
/** The operations an answer says the batch wrote, by their ids on the workflow, in the batch's order. */
const writtenBy = (answer: Answer): string[] => (typeof answer === "string" ? [] : (answer.operations as string[]));

function stateOf(content: WorkflowContent): WorkflowState {
  const state = new WorkflowState();
  state.setWorkflowContent(content);
  return state;
}

/** Each operation and each result of a workflow, by its id, where it stands. */
function placesOf(state: WorkflowState): Record<string, Point> {
  const { operations, results } = state.getWorkflowContent();
  return Object.fromEntries([...operations, ...results].map(node => [node.id, node.position]));
}

/** The words of every input the tool takes, as the model reads them beside its description. */
function descriptionsOf(schema: z.ZodTypeAny): string[] {
  const own = schema.description ? [schema.description] : [];
  if (schema instanceof z.ZodOptional) return [...own, ...descriptionsOf(schema.unwrap())];
  if (schema instanceof z.ZodArray) return [...own, ...descriptionsOf(schema.element)];
  if (schema instanceof z.ZodRecord) return [...own, ...descriptionsOf(schema.valueSchema)];
  if (schema instanceof z.ZodObject) {
    return [...own, ...Object.values(schema.shape as Record<string, z.ZodTypeAny>).flatMap(descriptionsOf)];
  }
  return own;
}

const inputOf = (toolContext: ToolContext) =>
  createEditWorkflowTool(new WorkflowState(), toolContext).inputSchema as unknown as z.ZodObject<z.ZodRawShape>;

describe("edit_workflow: a batch the person is asked about first", () => {
  /** A context that asks the person, user 7, who answers this, and keeps what they were asked. */
  function asking(approves: boolean) {
    const asked: [string, string[]][] = [];
    const toolContext: ToolContext = {
      ...context,
      approve: async (question, details) => {
        asked.push([question, details]);
        return approves ? { by: 7 } : undefined;
      },
    };
    return { asked, toolContext };
  }

  test("says what the batch does, a line for each operation, and makes it once the person approves", async () => {
    const state = stateOf(pipeline());
    const { asked, toolContext } = asking(true);

    const answer = await edit(
      state,
      { operations: [{ id: "op9", operatorType: "TestOp", name: "Keep 2024" }], delete: ["op1"] },
      toolContext
    );

    expect(textOf(answer)).toStartWith("Changed the workflow:");
    expect(asked).toEqual([["Make 2 changes to the workflow?", ["Add Keep 2024 (TestOp)", "Delete TestScan"]]]);
    expect(state.getWorkflowContent().operations.map(each => each.id)).toEqual(["op2", "op3", ...writtenBy(answer)]);
  });

  test("asks to add operations when the batch only adds", async () => {
    const { asked, toolContext } = asking(true);

    await edit(
      new WorkflowState(),
      {
        operations: [
          { id: "op1", operatorType: "TestScan", name: "Load" },
          { id: "op2", operatorType: "TestOp", reads: { "input-0": [{ result: "op1" }] } },
        ],
      },
      toolContext
    );

    expect(asked).toEqual([["Add 2 operations to the workflow?", ["Add Load (TestScan)", "Add TestOp"]]]);
  });

  test("changes nothing when the person declines, and says so for the agent to ask them", async () => {
    const state = stateOf(pipeline());
    const { toolContext } = asking(false);
    const before = state.getWorkflowContent();

    const answer = await edit(
      state,
      { operations: [{ id: "op9", operatorType: "TestOp", name: "Keep 2024" }] },
      toolContext
    );

    expect(answer).toBe(
      "[ERROR] Nothing was changed: the person declined this batch. Ask them what they would like instead."
    );
    expect(state.getWorkflowContent()).toEqual(before);
  });

  test("asks nothing about a batch with a mistake: the agent fixes it first", async () => {
    const { asked, toolContext } = asking(true);

    const answer = await edit(
      stateOf(pipeline()),
      { operations: [{ id: "op9", operatorType: "NoSuchOp" }] },
      toolContext
    );

    expect(isErrorResult(answer)).toBe(true);
    expect(asked).toEqual([]);
  });
});

describe("edit_workflow: where the nodes are put", () => {
  /** A pipeline that people arranged, each operation and its result at a place of their own. */
  function arranged(): WorkflowState {
    const content = pipeline();
    content.operations.forEach((each, index) => {
      each.position = { x: 500 + 400 * index, y: 500 };
    });
    content.results.forEach((each, index) => {
      each.position = { x: 556 + 400 * index, y: 494 };
    });
    return stateOf(content);
  }

  test("puts only what the batch adds on a workflow people arranged, each after what it reads, and moves nothing else", async () => {
    const state = arranged();
    const before = placesOf(state);

    const answer = await edit(
      state,
      {
        operations: [
          { id: "op4", operatorType: "TestOp", reads: { "input-0": [{ result: "op3" }] } },
          { id: "op5", operatorType: "TestOp", reads: { "input-0": [{ result: "op4" }] } },
        ],
      },
      { ...context, placeOnlyNew: true }
    );

    const [four, five] = writtenBy(answer);
    const at = placesOf(state);
    for (const [id, place] of Object.entries(before)) expect([id, at[id]]).toEqual([id, place]);
    // Each new operation is to the right of the result it reads, and its own result right after its mark.
    expect(at[four].x).toBeGreaterThan(at["op3:output-0"].x);
    expect(at[five].x).toBeGreaterThan(at[`${four}:output-0`].x);
    expect(at[`${four}:output-0`]).toEqual({ x: at[four].x + 56, y: at[four].y - 6 });
  });

  test("lays the whole workflow out anew elsewhere, from left to right, when a batch adds an operation or changes what one reads", async () => {
    const added = arranged();
    const answer = await edit(added, {
      operations: [{ id: "op4", operatorType: "TestOp", reads: { "input-0": [{ result: "op3" }] } }],
    });
    const at = placesOf(added);
    expect(at.op1).not.toEqual({ x: 500, y: 500 });
    const [four] = writtenBy(answer);
    // Each operation stands to the right of the result it reads.
    expect(at.op2.x).toBeGreaterThan(at["op1:output-0"].x);
    expect(at.op3.x).toBeGreaterThan(at["op2:output-0"].x);
    expect(at[four].x).toBeGreaterThan(at["op3:output-0"].x);

    const reread = arranged();
    await edit(reread, { operations: [{ id: "op3", reads: { "input-0": [{ result: "op1" }] } }] });
    expect(placesOf(reread).op1).not.toEqual({ x: 500, y: 500 });

    // A batch that deletes changes what reads what as well.
    const deleted = arranged();
    await edit(deleted, { delete: ["op3"] });
    expect(placesOf(deleted).op1).not.toEqual({ x: 500, y: 500 });
  });

  test("moves nothing for a batch that only changes settings or names", async () => {
    const state = arranged();
    const before = placesOf(state);

    await edit(state, { operations: [{ id: "op2", settings: { title: "t" }, name: "Renamed" }] });

    expect(placesOf(state)).toEqual(before);
  });
});

describe("edit_workflow: executing what a batch wrote", () => {
  const EXECUTED = "Executed 2 operations, up to the result of Keep:\n- Load: 3 rows\n- Keep: 1 row";
  const TWO: EditArguments = {
    operations: [
      { id: "op1", operatorType: "TestScan", name: "Load" },
      { id: "op2", operatorType: "TestOp", name: "Keep", reads: { "input-0": [{ result: "op1" }] } },
    ],
  };
  /** The words of the change that TWO made, by the ids its answer gives. */
  function madeBy(answer: Answer): string {
    const [scan, keep] = writtenBy(answer);
    return (
      "Changed the workflow:\n" +
      `- op1 (TestScan): added as ${scan}, makes ${scan}:output-0\n` +
      `- op2 (TestOp): added as ${keep}, makes ${keep}:output-0\n  input-0 reads ${scan}:output-0`
    );
  }

  /** A context whose executions give `outcome`, or throw it when it is an error, and record each one asked for. */
  function executingContext(outcome: ExecutionOutcome | Error) {
    const calls: { operationIds: string[]; abortSignal?: AbortSignal; approverUid?: number }[] = [];
    const executeWritten: ToolContext["executeWritten"] = async (operationIds, { abortSignal, approverUid }) => {
      calls.push({ operationIds, abortSignal, ...(approverUid !== undefined && { approverUid }) });
      if (outcome instanceof Error) throw outcome;
      return outcome;
    };
    return { calls, context: { ...context, executeWritten } satisfies ToolContext };
  }

  test("executes once for the whole batch, with the ids its operations have on the workflow and the call's stop signal", async () => {
    const { calls, context: executing } = executingContext({ text: EXECUTED, executionId: 31 });
    const abortSignal = new AbortController().signal;

    const answer = await edit(new WorkflowState(), TWO, executing, abortSignal);

    // The model reads the words, and the chat is told which execution it was.
    const written = writtenBy(answer);
    expect(written).toHaveLength(2);
    expect(answer).toEqual({ text: `${madeBy(answer)}\n\n${EXECUTED}`, operations: written, execution: { id: 31 } });
    expect(calls).toEqual([{ operationIds: written, abortSignal }]);
  });

  test("executes as approved by whoever approved the batch, and by no one where nothing was asked", async () => {
    const { calls, context: executing } = executingContext({ text: EXECUTED, executionId: 31 });

    await edit(new WorkflowState(), TWO, { ...executing, approve: async () => ({ by: 7 }) });
    await edit(new WorkflowState(), TWO, { ...executing, approve: async () => ({}) });

    expect(calls.map(call => call.approverUid)).toEqual([7, undefined]);
  });

  test("answers with its words and what it wrote when no execution was created", async () => {
    const notExecuted = "Not executed. No computing unit is chosen for this chat's executions.";
    const { context: executing } = executingContext({ text: notExecuted });

    const answer = await edit(new WorkflowState(), TWO, executing);

    expect(answer).toEqual({ text: `${madeBy(answer)}\n\n${notExecuted}`, operations: writtenBy(answer) });
  });

  test("executes nothing for a batch that only deletes, or that has a mistake", async () => {
    const state = stateOf(pipeline());
    const { calls, context: executing } = executingContext({ text: EXECUTED, executionId: 31 });

    expect(await edit(state, { delete: ["op3"] }, executing)).toEqual({
      text: "Changed the workflow:\n- op3: deleted, with 1 result",
      operations: [],
    });
    expect(isErrorResult(await edit(state, { operations: [{ id: "op9" }] }, executing))).toBe(true);
    expect(calls).toEqual([]);
  });

  test("a failed execution follows the change and does not turn it into a failure", async () => {
    const state = new WorkflowState();
    const failure = "[ERROR] Execution failed due to the following error:\nExecution error:\n  op2: boom";
    const { context: executing } = executingContext({ text: failure, executionId: 32 });

    const answer = await edit(state, TWO, executing);

    expect(answer).toEqual({
      text: `${madeBy(answer)}\n\n${failure}`,
      operations: writtenBy(answer),
      execution: { id: 32 },
    });
    expect(isErrorResult(answer)).toBe(false);
    expect(state.getWorkflowContent().operations.map(each => each.id)).toEqual(writtenBy(answer));
  });

  test("an execution that is stopped is said after the change, which stands", async () => {
    const state = new WorkflowState();
    const aborted = Object.assign(new Error("The operation was aborted."), { name: "AbortError" });
    const { context: executing } = executingContext(aborted);

    const answer = await edit(state, TWO, executing);

    expect(textOf(answer)).toBe(`${madeBy(answer)}\n\n[ERROR] Execution did not finish: The operation was aborted.`);
    expect(isErrorResult(answer)).toBe(false);
    expect(state.getWorkflowContent().operations).toHaveLength(2);
  });

  test("its description says that a batch is executed only where it is", () => {
    const { context: executing } = executingContext({ text: EXECUTED });
    const note = "The workflow is then executed once, up to the first result of the batch's last operation";

    expect(createEditWorkflowTool(new WorkflowState(), executing).description).toContain(note);
    expect(createEditWorkflowTool(new WorkflowState(), context).description).not.toContain(note);
  });
});

// With `commitChange` in the context, a batch is made where the workflow is kept besides the agent's copy of it, as
// in its room, before the tool says it was made and before what it wrote is executed.
describe("edit_workflow: making a batch where the workflow is kept", () => {
  const ONE: EditArguments = { operations: [{ id: "op1", operatorType: "TestScan", name: "x" }] };

  /**
   * A context that records what was asked of it, in order: each batch committed, with the operations it wrote, and
   * each execution. A commit is refused with `refusal`, having undone the change in the agent's copy, as the agent
   * does when its room refuses one.
   */
  function committingContext(state: WorkflowState, refusal?: Error) {
    const did: string[] = [];
    const before = state.getWorkflowContent();
    let version = 6;
    const committing: ToolContext = {
      ...context,
      commitChange: async operationIds => {
        did.push(`commit ${operationIds.join(",")}`);
        if (refusal === undefined) return { id: 12, version: ++version };
        state.setWorkflowContent(before);
        throw refusal;
      },
      executeWritten: async operationIds => {
        did.push(`execute ${operationIds.join(",")}`);
        return { text: "Executed.", executionId: 40 };
      },
    };
    return { did, context: committing };
  }

  test("commits a batch once, before it executes it, and answers with the version it was saved as", async () => {
    const state = new WorkflowState();
    const { did, context: committing } = committingContext(state);

    const written = await edit(
      state,
      {
        operations: [
          { id: "op1", operatorType: "TestScan" },
          { id: "op2", operatorType: "TestOp", reads: { "input-0": [{ result: "op1" }] } },
        ],
      },
      committing
    );
    const [scan, keep] = writtenBy(written);
    const deleted = await edit(state, { delete: [keep] }, committing);

    expect(did).toEqual([`commit ${scan},${keep}`, `execute ${scan},${keep}`, "commit "]);
    expect(written).toMatchObject({
      operations: [scan, keep],
      workflow: { id: 12, version: 7 },
      execution: { id: 40 },
    });
    // A batch that only deletes is saved as a version too, and executes nothing.
    expect(deleted).toEqual({
      text: `Changed the workflow:\n- ${keep}: deleted, with 1 result`,
      operations: [],
      workflow: { id: 12, version: 8 },
    });
  });

  test("hands the room's refusal to the model word for word when the change breaks a rule of the workflow, and executes nothing", async () => {
    const state = stateOf(pipeline());
    const before = state.getWorkflowContent();
    const rule = "Operation op3 reads 2 results into input-0, which takes one.";
    const { did, context: refusing } = committingContext(state, new ChangeRefused(rule));

    const answer = await edit(
      state,
      { operations: [{ id: "op4", operatorType: "TestOp", reads: { "input-0": [{ result: "op3" }] } }] },
      refusing
    );

    expect(answer).toBe(
      `[ERROR] The workflow was not changed: the change breaks a rule of the workflow. ${rule} Fix the batch, send ` +
        "it again, and tell the person if what they asked cannot be built that way."
    );
    // The model reads those words as the call's result.
    const toModel = createEditWorkflowTool(state, refusing).toModelOutput as unknown as (call: {
      output: Answer;
    }) => unknown;
    expect(toModel({ output: answer })).toEqual({ type: "text", value: answer });
    // The room was asked once: the model fixes the batch, and nothing was tried again or executed.
    expect(did).toEqual([expect.stringMatching(/^commit TestOp-operator-/)]);
    expect(state.getWorkflowContent()).toEqual(before);
  });

  test("says that the workflow was not changed, in place of its own word, when the change is refused for another reason", async () => {
    const state = stateOf(pipeline());
    const before = state.getWorkflowContent();
    const refusal = "The shared editing service answered 403: This user may only look at the workflow.";
    const { did, context: refusing } = committingContext(state, new Error(refusal));
    const notChanged = `[ERROR] The workflow was not changed: ${refusal}`;

    expect(await edit(state, { operations: [{ id: "op9", operatorType: "TestScan" }] }, refusing)).toBe(notChanged);
    expect(await edit(state, { operations: [{ id: "op3", name: "y" }] }, refusing)).toBe(notChanged);
    expect(await edit(state, { delete: ["op3"] }, refusing)).toBe(notChanged);

    // Nothing is executed after a change that was refused, and the workflow is as it was.
    expect(did).toEqual([expect.stringMatching(/^commit TestScan-operator-/), "commit op3", "commit "]);
    expect(state.getWorkflowContent()).toEqual(before);
  });

  test("commits nothing for a batch the tool itself refuses", async () => {
    const state = new WorkflowState();
    const { did, context: committing } = committingContext(state);

    await edit(state, { operations: [{ id: "first", operatorType: "Pivot" }] }, committing);
    await edit(state, { operations: [{ id: "ghost", name: "x" }] }, committing);
    await edit(state, { delete: ["ghost"] }, committing);

    expect(did).toEqual([]);
  });

  test("answers with its words and what it wrote where a change is saved as no version", async () => {
    const unsaved: ToolContext = { ...context, commitChange: async () => undefined };

    const answer = await edit(new WorkflowState(), ONE, unsaved);

    const [scan] = writtenBy(answer);
    expect(answer).toEqual({
      text: `Changed the workflow:\n- op1 (TestScan): added as ${scan}, makes ${scan}:output-0`,
      operations: [scan],
    });
  });
});

describe("the tool that changes a workflow", () => {
  const withCode: ToolContext = {
    ...context,
    externalResource: async () => {
      throw new Error("Not looked up here.");
    },
  };

  test("is named in snake_case, and names the tools it goes with so", () => {
    const description = createEditWorkflowTool(new WorkflowState(), context).description;

    expect(TOOL_NAME_EDIT_WORKFLOW).toBe("edit_workflow");
    expect(description).toContain("Call get_operator_schema first for the settings of the types you write");
    expect(description).toContain("Write everything that belongs together in one call");
    expect(descriptionsOf(inputOf(context)).join("\n")).toContain("as list_operator_types names it");
  });

  test("takes a batch of operations to write and of things to delete, each optional, with versions named by numbers", () => {
    const input = inputOf(context);
    const reading = (reads: unknown) => input.safeParse({ operations: [{ id: "op1", reads }] }).success;

    expect(Object.keys(input.shape)).toEqual(["operations", "delete"]);
    expect(input.safeParse({ delete: ["op1"] }).success).toBe(true);
    expect(input.safeParse({ operations: [{ id: "op1" }] }).success).toBe(true);
    // An operation is named, and what it reads is given by port.
    expect(input.safeParse({ operations: [{ operatorType: "TestOp" }] }).success).toBe(false);
    expect(reading(["op0"])).toBe(false);
    expect(reading({ "input-0": [{ result: "op0" }] })).toBe(true);
    expect(reading({ "setting:fileName": [{ rid: 12, vno: 3, file: "a.csv" }] })).toBe(true);
    expect(reading({ "setting:fileName": [{ rid: "12", vno: 3, file: "a.csv" }] })).toBe(false);
    expect(reading({ "setting:fileName": [{ rid: 12, vno: 3.5, file: "a.csv" }] })).toBe(false);
  });

  test("says that a version is named by its rid and its vno, and never by a path", () => {
    const agentTool = createEditWorkflowTool(new WorkflowState(), withCode);
    const words = [agentTool.description ?? "", ...descriptionsOf(inputOf(withCode))].join("\n");

    expect(agentTool.description).toContain(
      "A version of a dataset or of a model is named by its rid and its vno, which the resource tools give, and is " +
        "read into a port of the operation. Never write a path into a setting or a parameter."
    );
    expect(words).toContain('"setting:fileName": [{ "rid": 12, "vno": 3, "file": "sales.csv" }]');
    expect(words).toContain(
      '`parameter:<name>` reads a version into a UDF\'s parameter that takes one: [{"rid": 7, "vno": 1}]'
    );
    // Every sentence that speaks of a path says never to write one.
    const ofPaths = words.split(/(?<=[.!?])\s+/).filter(sentence => /\bpaths?\b/i.test(sentence));
    expect(ofPaths).toHaveLength(2);
    for (const sentence of ofPaths) expect(sentence).toMatch(/^Never\b/);
    expect(words.toLowerCase()).not.toContain("emulator");
  });

  test("speaks of reading code only where the context can look external resources up", () => {
    const code = "`code` reads the files of an external resource's code whose work the operation does";

    expect(descriptionsOf(inputOf(withCode)).join("\n")).toContain(code);
    expect(descriptionsOf(inputOf(context)).join("\n")).not.toContain("`code` reads");
  });
});
