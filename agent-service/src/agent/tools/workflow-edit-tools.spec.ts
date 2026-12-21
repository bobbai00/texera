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

import { describe, expect, spyOn, test } from "bun:test";
import { createEditWorkflowTool, TOOL_NAME_EDIT_WORKFLOW, type ToolContext } from "./workflow-edit-tools";
import { isErrorResult } from "./tools-utility";
import type { ExecutionOutcome } from "./workflow-execution-tools";
import { WorkflowState } from "../workflow-state";
import { WorkflowSystemMetadata } from "../util/workflow-system-metadata";
import type { OperatorMetadata } from "../../api/backend-api";
import type { ExternalResource } from "../../api/v1/gen";
import type { DerivedFrom, OperatorPredicate } from "../../types/workflow";

// Three synthetic operator types, one that loads (no input port), one with one input port and one with two, in a
// real WorkflowSystemMetadata that is filled in memory: the tool validates properties and makes operators as it
// does with the types a deployment has.
const TEST_OP_SCHEMA = {
  type: "object",
  properties: {
    title: { type: "string" },
    count: { type: "number" },
  },
  required: [],
  additionalProperties: true,
};

const operatorType = (name: string, inputPorts: number, schema: object = TEST_OP_SCHEMA) => ({
  operatorType: name,
  jsonSchema: schema,
  operatorVersion: "1.0",
  additionalMetadata: {
    userFriendlyName: name,
    operatorGroupName: "Test",
    operatorDescription: `A test operator with ${inputPorts} input ports`,
    inputPorts: Array.from({ length: inputPorts }, (_, index) => ({ displayName: `in-${index}` })),
    outputPorts: [{ displayName: "out-0" }],
    dynamicInputPorts: false,
    dynamicOutputPorts: false,
  },
});

const OPERATOR_METADATA: OperatorMetadata = {
  operators: [
    operatorType("TestScan", 0),
    operatorType("TestOp", 1),
    operatorType("TestJoinOp", 2),
    // A type that requires a property, as a file scan requires its file's name.
    operatorType("TestNamedScan", 0, { ...TEST_OP_SCHEMA, required: ["fileName"] }),
  ],
  groups: [],
};

const metadataStore = new WorkflowSystemMetadata();
metadataStore.loadFromMetadata(OPERATOR_METADATA);
const context: ToolContext = { metadataStore };

/** Calls the tool as the SDK does, with what it gives every call. */
async function edit(state: WorkflowState, args: Record<string, any>, toolContext: ToolContext = context): Promise<any> {
  return await (createEditWorkflowTool(state, toolContext) as any).execute(args, {
    toolCallId: "test-call",
    messages: [],
  });
}

function makeOperator(id: string, numInputPorts = 1, type = "TestOp"): OperatorPredicate {
  return {
    operatorID: id,
    operatorType: type,
    operatorVersion: "1.0",
    operatorProperties: {},
    inputPorts: Array.from({ length: numInputPorts }, (_, i) => ({ portID: `input-${i}` })),
    outputPorts: [{ portID: "output-0" }],
    showAdvanced: false,
  };
}

/** A workflow of a scan that a filter reads, which an aggregate reads: op1 → op2 → op3. */
function pipeline(): WorkflowState {
  const state = new WorkflowState();
  state.addOperator(makeOperator("op1", 0, "TestScan"));
  state.addOperator(makeOperator("op2"));
  state.addOperator(makeOperator("op3"));
  state.addLink({
    linkID: "l1",
    source: { operatorID: "op1", portID: "output-0" },
    target: { operatorID: "op2", portID: "input-0" },
  });
  state.addLink({
    linkID: "l2",
    source: { operatorID: "op2", portID: "output-0" },
    target: { operatorID: "op3", portID: "input-0" },
  });
  return state;
}

/** The links of a workflow, each as `source→target:port`. */
const linksOf = (state: WorkflowState): string[] =>
  state
    .getAllLinks()
    .map(link => `${link.source.operatorID}→${link.target.operatorID}:${link.target.portID}`)
    .sort();

describe("edit_workflow: a batch", () => {
  test("builds a whole pipeline in one call, with operators that read from others of the batch wherever they are in the list", async () => {
    const state = new WorkflowState();

    const result = await edit(state, {
      operators: [
        // The chart is written first, and reads the filter that is written after it.
        { operatorId: "op3", operatorType: "TestOp", summary: "Count by region", inputs: { "0": ["op2"] } },
        { operatorId: "op1", operatorType: "TestScan", summary: "Load fruit sales", properties: { title: "sales" } },
        { operatorId: "op2", operatorType: "TestOp", summary: "Keep 2024", inputs: { "0": ["op1"] } },
      ],
    });

    expect(result).toBe(
      "Changed the workflow:\n" +
        "- op3 (TestOp): added, 1 input port, 1 output port, reads op2\n" +
        "- op1 (TestScan): added, 0 input ports, 1 output port\n" +
        "- op2 (TestOp): added, 1 input port, 1 output port, reads op1"
    );
    // Each is added after the ones it reads from, whatever the batch's order.
    expect(state.getAllOperators().map(operator => operator.operatorID)).toEqual(["op1", "op2", "op3"]);
    expect(linksOf(state)).toEqual(["op1→op2:input-0", "op2→op3:input-0"]);
    expect(state.getOperator("op1")).toMatchObject({
      operatorType: "TestScan",
      customDisplayName: "Load fruit sales",
      operatorProperties: { title: "sales" },
    });
    expect(state.getOperator("op2")?.customDisplayName).toBe("Keep 2024");
  });

  test("changes an operator that is there: its properties are merged, its summary is its name, and its inputs are replaced", async () => {
    const state = pipeline();
    state.updateOperatorProperties("op3", { title: "kept", count: 1 });

    const result = await edit(state, {
      operators: [{ operatorId: "op3", properties: { count: 5 }, summary: "Count twice", inputs: { "0": ["op1"] } }],
    });

    expect(result).toBe("Changed the workflow:\n- op3 (TestOp): changed, reads op1");
    expect(state.getOperator("op3")).toMatchObject({
      operatorType: "TestOp",
      customDisplayName: "Count twice",
      operatorProperties: { title: "kept", count: 5 },
    });
    // The link from op2 is gone: the inputs given take the place of every input the operator had.
    expect(linksOf(state)).toEqual(["op1→op2:input-0", "op1→op3:input-0"]);
  });

  test("keeps the inputs of an operator whose inputs are not given, and removes them all for an empty set", async () => {
    const state = pipeline();

    const kept = await edit(state, { operators: [{ operatorId: "op3", properties: { title: "t" } }] });
    expect(kept).toBe("Changed the workflow:\n- op3 (TestOp): changed");
    expect(linksOf(state)).toEqual(["op1→op2:input-0", "op2→op3:input-0"]);

    const removed = await edit(state, { operators: [{ operatorId: "op3", inputs: {} }] });
    expect(removed).toBe("Changed the workflow:\n- op3 (TestOp): changed, reads from nothing");
    expect(linksOf(state)).toEqual(["op1→op2:input-0"]);
  });

  test("gives an operator with two input ports one operator on each, and several on one port", async () => {
    const state = pipeline();

    const result = await edit(state, {
      operators: [
        {
          operatorId: "op4",
          operatorType: "TestJoinOp",
          summary: "Join",
          inputs: { "0": ["op1"], "1": ["op2", "op3"] },
        },
      ],
    });

    expect(result).toBe(
      "Changed the workflow:\n- op4 (TestJoinOp): added, 2 input ports, 1 output port, reads op1, op2, op3"
    );
    expect(linksOf(state)).toEqual([
      "op1→op2:input-0",
      "op1→op4:input-0",
      "op2→op3:input-0",
      "op2→op4:input-1",
      "op3→op4:input-1",
    ]);
  });

  test("deletes operators with their links, and says which operators lack an input since", async () => {
    const state = pipeline();

    const result = await edit(state, { delete: ["op2"] });

    expect(result).toBe("Changed the workflow:\n- op2: deleted. op3 read from it, and now lack that input");
    expect(state.getAllOperators().map(operator => operator.operatorID)).toEqual(["op1", "op3"]);
    expect(linksOf(state)).toEqual([]);
  });

  test("writes, changes and deletes in one batch: a replacement takes the place of what is deleted", async () => {
    const state = pipeline();

    const result = await edit(state, {
      operators: [
        { operatorId: "op4", operatorType: "TestOp", summary: "Keep 2025", inputs: { "0": ["op1"] } },
        { operatorId: "op3", inputs: { "0": ["op4"] } },
      ],
      delete: ["op2"],
    });

    // op3 is given its new input by the batch, so nothing lacks one.
    expect(result).toBe(
      "Changed the workflow:\n" +
        "- op2: deleted\n" +
        "- op4 (TestOp): added, 1 input port, 1 output port, reads op1\n" +
        "- op3 (TestOp): changed, reads op4"
    );
    expect(linksOf(state)).toEqual(["op1→op4:input-0", "op4→op3:input-0"]);
  });

  test("is one change for whoever watches the workflow's content, not one for each operator", async () => {
    const state = pipeline();
    const before = structuredClone(state.getWorkflowContent());

    await edit(state, {
      operators: [
        { operatorId: "op4", operatorType: "TestOp", inputs: { "0": ["op3"] } },
        { operatorId: "op5", operatorType: "TestOp", inputs: { "0": ["op4"] } },
      ],
    });

    const after = state.getWorkflowContent();
    expect(after.operators.map(operator => operator.operatorID)).toEqual(["op1", "op2", "op3", "op4", "op5"]);
    // What was there is as it was.
    expect(after.operators.slice(0, 3)).toEqual(before.operators);
    expect(after.links.slice(0, 2)).toEqual(before.links);
  });

  test("gives its links ids that no link of the workflow has, in a workflow whose links were numbered before", async () => {
    const state = new WorkflowState();
    state.addOperator(makeOperator("op1", 0, "TestScan"));
    state.addOperator(makeOperator("op2"));
    // As an agent before this one made it: link-1 is taken.
    state.addLink({
      linkID: "link-1",
      source: { operatorID: "op1", portID: "output-0" },
      target: { operatorID: "op2", portID: "input-0" },
    });

    await edit(state, { operators: [{ operatorId: "op3", operatorType: "TestOp", inputs: { "0": ["op2"] } }] });

    expect(state.getAllLinks().map(link => link.linkID)).toEqual(["link-1", "link-2"]);
    expect(linksOf(state)).toEqual(["op1→op2:input-0", "op2→op3:input-0"]);
  });
});

describe("edit_workflow: a batch with a mistake", () => {
  test("changes nothing, and names every mistake by its operator", async () => {
    const state = pipeline();
    state.updateOperatorProperties("op2", { title: "kept" });
    const before = structuredClone(state.getWorkflowContent());
    const events: unknown[] = [];
    const subscription = state.getWorkflowChangedStream().subscribe(event => events.push(event));

    const result = await edit(state, {
      operators: [
        { operatorId: "op4", operatorType: "TestOp", summary: "fine", inputs: { "0": ["op3"] } },
        { operatorId: "op4", operatorType: "TestOp" },
        { operatorId: "op1", operatorType: "TestOp" },
        { operatorId: "op2", properties: { count: "many" } },
        { operatorId: "first", operatorType: "TestOp" },
        { operatorId: "op5" },
        { operatorId: "op6", operatorType: "Pivot" },
        { operatorId: "op7", operatorType: "TestOp", properties: { title: 7 } },
        { operatorId: "op8", operatorType: "TestOp", inputs: { left: ["op1"] } },
        { operatorId: "op9", operatorType: "TestOp", inputs: { "1": ["op1"] } },
        { operatorId: "op10", operatorType: "TestOp", inputs: { "0": ["op10"] } },
        { operatorId: "op11", operatorType: "TestOp", inputs: { "0": ["op3"] } },
        { operatorId: "op12", operatorType: "TestOp", inputs: { "0": ["op99"] } },
        { operatorId: "op13", operatorType: "TestNamedScan" },
      ],
      delete: ["ghost", "op3", "op2"],
    });
    subscription.unsubscribe();

    expect(isErrorResult(result)).toBe(true);
    expect(result.split("\n")).toEqual([
      "[ERROR] Nothing was changed: the batch has 15 mistakes.",
      "- ghost: cannot be deleted: there is no such operator.",
      "- op4: is written twice in this batch. Write each operator once.",
      "- op1: is a TestScan, and an operator keeps its type. Delete it and write a new operator instead.",
      "- op2: is both written and deleted in this batch. Give a replacement an id of its own.",
      '- first: is not in the workflow, and a new operator\'s id is "op" and a number, such as op3.',
      "- op5: is not in the workflow, and a new operator needs an operatorType.",
      '- op6: unknown operator type "Pivot". list_operator_types names the types that exist.',
      expect.stringMatching(/^- op7: invalid properties for "TestOp": title: must be string\. Expected: .+\.$/),
      expect.stringMatching(
        /^- op13: invalid properties for "TestNamedScan": fileName: must have required property 'fileName'\. Expected: .+\.$/
      ),
      "- op4: reads from op3, which this batch deletes.",
      '- op8: "left" is not an input port. Input ports are numbered from 0.',
      "- op9: has no input port 1: a TestOp has 1 input port.",
      "- op10: cannot read from itself.",
      "- op11: reads from op3, which this batch deletes.",
      "- op12: reads from op99, which is neither in the workflow nor in this batch.",
      "Fix them and send the whole batch again.",
    ]);
    expect(state.getWorkflowContent()).toEqual(before);
    expect(events).toHaveLength(0);
  });

  test("refuses properties that are wrong once they are merged into the ones the operator has", async () => {
    const state = pipeline();
    state.updateOperatorProperties("op2", { title: "kept" });

    const result = await edit(state, { operators: [{ operatorId: "op2", properties: { count: "many" } }] });

    expect(result).toStartWith(
      '[ERROR] Nothing was changed: the batch has 1 mistake.\n- op2: invalid properties for "TestOp": count: must be number.'
    );
    expect(result).toEndWith("Fix it and send the whole batch again.");
    expect(state.getOperator("op2")?.operatorProperties).toEqual({ title: "kept" });
  });

  test("refuses a batch that writes and deletes nothing", async () => {
    const state = pipeline();

    for (const empty of [{}, { operators: [] }, { operators: [], delete: [] }]) {
      expect(await edit(state, empty)).toBe(
        "[ERROR] The batch is empty: give operators to write, operators to delete, or both."
      );
    }
  });

  test("leaves the workflow as it was when making the batch fails half way", async () => {
    const state = pipeline();
    const before = structuredClone(state.getWorkflowContent());
    const failing = spyOn(state, "addLink").mockImplementation(() => {
      throw new Error("the link could not be added");
    });

    const result = await edit(state, {
      operators: [{ operatorId: "op4", operatorType: "TestOp", inputs: { "0": ["op3"] } }],
      delete: ["op1"],
    });
    failing.mockRestore();

    expect(result).toBe("[ERROR] Nothing was changed: the link could not be added");
    expect(state.getWorkflowContent()).toEqual(before);
  });

  test("takes the same batch again once its mistake is fixed", async () => {
    const state = pipeline();
    const wrong = { operators: [{ operatorId: "op4", operatorType: "TestOp", inputs: { "0": ["ghost"] } }] };

    expect(isErrorResult(await edit(state, wrong))).toBe(true);
    const fixed = await edit(state, {
      operators: [{ operatorId: "op4", operatorType: "TestOp", inputs: { "0": ["op3"] } }],
    });

    expect(fixed).toBe("Changed the workflow:\n- op4 (TestOp): added, 1 input port, 1 output port, reads op3");
  });
});

describe("edit_workflow: a batch the person is asked about first", () => {
  /** A context that asks the person, who answers this, and keeps what they were asked. */
  function asking(approves: boolean) {
    const asked: [string, string[]][] = [];
    const toolContext: ToolContext = {
      metadataStore,
      approve: async (question, details) => {
        asked.push([question, details]);
        return approves;
      },
    };
    return { asked, toolContext };
  }

  test("says what the batch does, an operator a line, and makes it once the person approves", async () => {
    const state = pipeline();
    const { asked, toolContext } = asking(true);
    const before = state.getAllOperators().length;

    const result = await edit(
      state,
      { operators: [{ operatorId: "op9", operatorType: "TestOp", summary: "Keep 2024" }], delete: ["op1"] },
      toolContext
    );

    expect(result).toStartWith("Changed the workflow:");
    expect(asked).toHaveLength(1);
    const [question, lines] = asked[0];
    expect(question).toBe("Make 2 changes to the workflow?");
    expect(lines).toHaveLength(2);
    expect(lines[0]).toBe("Add Keep 2024 (TestOp)");
    expect(lines[1]).toStartWith("Delete ");
    expect(state.getAllOperators()).toHaveLength(before);
    expect(state.getOperator("op9")).toBeDefined();
  });

  test("changes nothing when the person declines, and says so for the agent to ask them", async () => {
    const state = pipeline();
    const { toolContext } = asking(false);
    const before = JSON.stringify(state.getWorkflowContent());

    const result = await edit(
      state,
      { operators: [{ operatorId: "op9", operatorType: "TestOp", summary: "Keep 2024" }] },
      toolContext
    );

    expect(result).toBe(
      "[ERROR] Nothing was changed: the person declined this batch. Ask them what they would like instead."
    );
    expect(JSON.stringify(state.getWorkflowContent())).toBe(before);
  });

  test("asks nothing about a batch with a mistake: the agent fixes it first", async () => {
    const { asked, toolContext } = asking(true);

    const result = await edit(pipeline(), { operators: [{ operatorId: "x", operatorType: "NoSuchOp" }] }, toolContext);

    expect(result).toStartWith("[ERROR]");
    expect(asked).toEqual([]);
  });
});

describe("edit_workflow: where the operators are put", () => {
  /** A pipeline whose operators people arranged, each at a place of its own. */
  function arranged(): WorkflowState {
    const state = pipeline();
    state.updateOperatorPosition("op1", { x: 500, y: 500 });
    state.updateOperatorPosition("op2", { x: 900, y: 500 });
    state.updateOperatorPosition("op3", { x: 1300, y: 500 });
    return state;
  }
  const places = (state: WorkflowState) =>
    Object.fromEntries(
      state.getAllOperators().map(({ operatorID }) => [operatorID, state.getOperatorPosition(operatorID)])
    );

  test("puts only the new operators on a workflow people arranged, one after another, and moves no other", async () => {
    const state = arranged();

    await edit(
      state,
      {
        operators: [
          { operatorId: "op4", operatorType: "TestOp", inputs: { "0": ["op3"] } },
          { operatorId: "op5", operatorType: "TestOp", inputs: { "0": ["op4"] } },
        ],
      },
      { metadataStore, placeOnlyNew: true }
    );

    const at = places(state);
    expect([at.op1, at.op2, at.op3]).toEqual([
      { x: 500, y: 500 },
      { x: 900, y: 500 },
      { x: 1300, y: 500 },
    ]);
    // Each new operator is to the right of the one it reads from.
    expect(at.op4!.x).toBeGreaterThan(at.op3!.x);
    expect(at.op5!.x).toBeGreaterThan(at.op4!.x);
  });

  test("lays the whole workflow out anew elsewhere, when a batch adds an operator or changes what one reads from", async () => {
    const added = arranged();
    await edit(added, { operators: [{ operatorId: "op4", operatorType: "TestOp", inputs: { "0": ["op3"] } }] });
    expect(places(added).op1).not.toEqual({ x: 500, y: 500 });

    const relinked = arranged();
    await edit(relinked, { operators: [{ operatorId: "op3", inputs: { "0": ["op1"] } }] });
    expect(places(relinked).op1).not.toEqual({ x: 500, y: 500 });
  });

  test("moves nothing for a batch that only changes properties or deletes", async () => {
    const state = arranged();

    await edit(state, { operators: [{ operatorId: "op2", properties: { title: "t" }, summary: "Renamed" }] });
    await edit(state, { delete: ["op3"] });

    expect(places(state)).toEqual({ op1: { x: 500, y: 500 }, op2: { x: 900, y: 500 } });
  });
});

describe("edit_workflow: executing what a batch wrote", () => {
  const EXECUTED =
    "Executed 2 operators:\n- op1: 3 rows, 2 columns (a, b)\n- op2: 1 row, 2 columns (a, b)\n\n" +
    "Records of op2:\n\ta\tb\n0\t1\t2";
  const TWO = {
    operators: [
      { operatorId: "op1", operatorType: "TestScan", summary: "Load" },
      { operatorId: "op2", operatorType: "TestOp", summary: "Keep", inputs: { "0": ["op1"] } },
    ],
  };
  const MADE =
    "Changed the workflow:\n" +
    "- op1 (TestScan): added, 0 input ports, 1 output port\n" +
    "- op2 (TestOp): added, 1 input port, 1 output port, reads op1";

  /** A context whose executions give `outcome`, or throw it when it is an error, and record each one asked for. */
  function executingContext(outcome: ExecutionOutcome | Error) {
    const calls: Array<{ operatorIds: string[]; abortSignal?: AbortSignal }> = [];
    const executeWritten: ToolContext["executeWritten"] = async (operatorIds, options) => {
      calls.push({ operatorIds, abortSignal: options.abortSignal });
      if (outcome instanceof Error) throw outcome;
      return outcome;
    };
    return { calls, context: { metadataStore, executeWritten } satisfies ToolContext };
  }

  test("executes once for the whole batch, with the operators it wrote and the call's stop signal", async () => {
    const { calls, context: executing } = executingContext({ text: EXECUTED, executionId: 31 });
    const abortSignal = new AbortController().signal;

    const result = await (createEditWorkflowTool(new WorkflowState(), executing) as any).execute(TWO, {
      toolCallId: "test-call",
      messages: [],
      abortSignal,
    });

    // The model reads the words, and the chat is told which execution it was.
    expect(result).toEqual({ text: `${MADE}\n\n${EXECUTED}`, execution: { id: 31 } });
    expect(calls).toEqual([{ operatorIds: ["op1", "op2"], abortSignal }]);
  });

  test("answers with its words alone when no execution was created", async () => {
    const notExecuted = "Not executed. No computing unit is chosen for this chat's executions.";
    const { context: executing } = executingContext({ text: notExecuted });

    expect(await edit(new WorkflowState(), TWO, executing)).toBe(`${MADE}\n\n${notExecuted}`);
  });

  test("executes nothing for a batch that only deletes, or that is refused", async () => {
    const state = pipeline();
    const { calls, context: executing } = executingContext({ text: EXECUTED, executionId: 31 });

    expect(await edit(state, { delete: ["op3"] }, executing)).toBe("Changed the workflow:\n- op3: deleted");
    expect(isErrorResult(await edit(state, { operators: [{ operatorId: "op9" }] }, executing))).toBe(true);
    expect(calls).toEqual([]);
  });

  test("a failed execution follows the change and does not turn it into a failure", async () => {
    const state = new WorkflowState();
    const failure = "[ERROR] Execution failed due to the following error:\nExecution error:\n  op2: boom";
    const { context: executing } = executingContext({ text: failure, executionId: 32 });

    const result = await edit(state, TWO, executing);

    expect(result).toEqual({ text: `${MADE}\n\n${failure}`, execution: { id: 32 } });
    expect(isErrorResult(result)).toBe(false);
    expect(state.getOperator("op2")).toBeDefined();
  });

  test("an execution that is stopped is said after the change, which stands", async () => {
    const state = new WorkflowState();
    const aborted = Object.assign(new Error("The operation was aborted."), { name: "AbortError" });
    const { context: executing } = executingContext(aborted);

    const result = await edit(state, TWO, executing);

    expect(result).toBe(`${MADE}\n\n[ERROR] Execution did not finish: The operation was aborted.`);
    expect(isErrorResult(result)).toBe(false);
    expect(state.getOperator("op1")).toBeDefined();
  });

  test("its description says that a batch is executed only where it is", () => {
    const { context: executing } = executingContext({ text: EXECUTED });
    const note = "are then executed, once";

    expect(createEditWorkflowTool(new WorkflowState(), executing).description).toContain(note);
    expect(createEditWorkflowTool(new WorkflowState(), context).description).not.toContain(note);
  });
});

// With `commitChange` in the context, a batch is made where the workflow is kept besides the agent's copy of it,
// as in its room, before the tool says it was made and before what it wrote is executed.
describe("edit_workflow: making a batch where the workflow is kept", () => {
  const ONE = { operators: [{ operatorId: "op1", operatorType: "TestScan", summary: "x" }] };

  /**
   * A context that records what was asked of it, in order: a batch that was committed, with the operators it wrote,
   * and an execution. A commit is refused with `refusal`, having undone the change, as a room's is.
   */
  function committingContext(state: WorkflowState, refusal?: string) {
    const did: string[] = [];
    const before = state.getWorkflowContent();
    let version = 6;
    const committing: ToolContext = {
      metadataStore,
      commitChange: async operatorIds => {
        did.push(`commit ${operatorIds.join(",")}`);
        if (refusal === undefined) return { id: 12, version: ++version };
        state.setWorkflowContent(before);
        throw new Error(refusal);
      },
      executeWritten: async operatorIds => {
        did.push(`execute ${operatorIds.join(",")}`);
        return { text: `Executed operator ${operatorIds.join(",")}:`, executionId: 40 };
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
        operators: [
          { operatorId: "op1", operatorType: "TestScan" },
          { operatorId: "op2", operatorType: "TestOp", inputs: { "0": ["op1"] } },
        ],
      },
      committing
    );
    const deleted = await edit(state, { delete: ["op2"] }, committing);

    expect(did).toEqual(["commit op1,op2", "execute op1,op2", "commit "]);
    expect(written).toMatchObject({ workflow: { id: 12, version: 7 }, execution: { id: 40 } });
    // A batch that only deletes is saved as a version too, and executes nothing.
    expect(deleted).toEqual({ text: "Changed the workflow:\n- op2: deleted", workflow: { id: 12, version: 8 } });
  });

  test("says that the workflow was not changed, in place of its own word, when the change is refused there", async () => {
    const state = new WorkflowState();
    state.addOperator(makeOperator("op7", 0, "TestScan"));
    const refusal = "This user may only look at the workflow.";
    const { did, context: refusing } = committingContext(state, refusal);
    const notChanged = `[ERROR] The workflow was not changed: ${refusal}`;

    expect(await edit(state, ONE, refusing)).toBe(notChanged);
    expect(await edit(state, { operators: [{ operatorId: "op7", summary: "y" }] }, refusing)).toBe(notChanged);
    expect(await edit(state, { delete: ["op7"] }, refusing)).toBe(notChanged);

    // Nothing is executed after a change that was refused, and the workflow is as it was.
    expect(did).toEqual(["commit op1", "commit op7", "commit "]);
    expect(state.getAllOperators().map(operator => operator.operatorID)).toEqual(["op7"]);
    expect(state.getOperator("op7")?.customDisplayName).not.toBe("y");
  });

  test("commits nothing for a batch the tool itself refuses", async () => {
    const state = new WorkflowState();
    const { did, context: committing } = committingContext(state);

    await edit(state, { operators: [{ operatorId: "first", operatorType: "TestOp" }] }, committing);
    await edit(state, { operators: [{ operatorId: "ghost", summary: "x" }] }, committing);
    await edit(state, { delete: ["ghost"] }, committing);

    expect(did).toEqual([]);
  });

  test("answers with its words alone where a change is saved as no version", async () => {
    const state = new WorkflowState();
    const unsaved: ToolContext = { metadataStore, commitChange: async () => undefined };

    expect(await edit(state, ONE, unsaved)).toBe(
      "Changed the workflow:\n- op1 (TestScan): added, 0 input ports, 1 output port"
    );
  });
});

// With `externalResource` in the context, a batch's operators take `derivedFrom`: the places of an external
// resource's code whose work the operator does. Each place is written on the operator, beside its properties, with
// the name and the commit of its resource as the catalog says them to the person.
describe("edit_workflow: what an operator is derived from", () => {
  const commit = "4bd7d1c2e5a0b1f3c6d9e8a7b6c5d4e3f2a1b0c9";
  const analysis = "brainglobe_utils/brainmapper/analysis.py";
  const utils: ExternalResource = {
    rid: 21,
    kind: "external-resource",
    name: "brainglobe-utils",
    creationTime: "2026-12-01T09:00:00Z",
    owner: { uid: 3, name: "Alice", email: "alice@example.com" },
    isPublic: false,
    accessLevel: "OWN",
    provider: "github",
    url: "https://github.com/brainglobe/brainglobe-utils",
    revision: commit,
    fileCount: 120,
  };
  const place = (symbol?: string): DerivedFrom => ({
    rid: 21,
    name: "brainglobe-utils",
    revision: commit,
    path: analysis,
    ...(symbol && { symbol }),
  });
  const from = (symbol: string) =>
    `resource 21 (brainglobe-utils, revision ${commit}), path ${analysis}, symbol ${symbol}`;

  /**
   * A context whose catalog holds brainglobe-utils as the external resource 21 and nothing else for the person, and
   * that records, in order, each resource it was asked for, each batch committed with the places its operators had
   * then, and each execution.
   */
  function lineageContext(state: WorkflowState) {
    const did: string[] = [];
    const lineage: ToolContext = {
      metadataStore,
      externalResource: async (rid: number) => {
        did.push(`look up ${rid}`);
        if (rid === utils.rid) return utils;
        throw new Error(`No external resource ${rid}.`);
      },
      commitChange: async operatorIds => {
        const places = operatorIds.map(id => state.getOperator(id)?.derivedFrom?.map(each => each.symbol));
        did.push(`commit ${operatorIds.join(",")} ${JSON.stringify(places)}`);
        return undefined;
      },
      executeWritten: async operatorIds => {
        did.push(`execute ${operatorIds.join(",")}`);
        return { text: "Executed." };
      },
    };
    return { did, context: lineage };
  }

  test("writes each place on its operator, beside its properties, with the resource's name and commit", async () => {
    const state = new WorkflowState();
    const { did, context: lineage } = lineageContext(state);

    const result = await edit(
      state,
      {
        operators: [
          {
            operatorId: "op1",
            operatorType: "TestScan",
            properties: { title: "counts" },
            summary: "Count points",
            derivedFrom: [
              { resource: 21, path: analysis, symbol: "count_points_per_brain_region" },
              { resource: 21, path: analysis, symbol: "combine_df_hemispheres" },
            ],
          },
          {
            operatorId: "op2",
            operatorType: "TestOp",
            summary: "Densities",
            inputs: { "0": ["op1"] },
            derivedFrom: [{ resource: 21, path: analysis, symbol: "calculate_densities" }],
          },
          // One that only loads the person's data is derived from nothing.
          { operatorId: "op3", operatorType: "TestScan", summary: "Load cells", derivedFrom: [] },
        ],
      },
      lineage
    );

    expect(result).toBe(
      "Changed the workflow:\n" +
        "- op1 (TestScan): added, 0 input ports, 1 output port\n" +
        `  Derived from: ${from("count_points_per_brain_region")}; ${from("combine_df_hemispheres")}\n` +
        "- op2 (TestOp): added, 1 input port, 1 output port, reads op1\n" +
        `  Derived from: ${from("calculate_densities")}\n` +
        "- op3 (TestScan): added, 0 input ports, 1 output port\n\n" +
        "Executed."
    );
    const operator = state.getOperator("op1")!;
    expect(operator.derivedFrom).toEqual([place("count_points_per_brain_region"), place("combine_df_hemispheres")]);
    // In the shape the canvas reads, key for key, and not among the properties the engine is given.
    expect(Object.keys(operator.derivedFrom![0])).toEqual(["rid", "name", "revision", "path", "symbol"]);
    expect(operator.operatorProperties).toEqual({ title: "counts" });
    expect(JSON.stringify(state.toWorkflow().operations[0])).not.toContain("derivedFrom");
    expect(state.getOperator("op3")).not.toHaveProperty("derivedFrom");
    // The resource was asked for once, however many operators name it, before the batch was made where the workflow
    // is kept, with its places.
    expect(did).toEqual([
      "look up 21",
      'commit op1,op2,op3 [["count_points_per_brain_region","combine_df_hemispheres"],["calculate_densities"],null]',
      "execute op1,op2,op3",
    ]);
  });

  test("leaves out a symbol that is not given", async () => {
    const state = new WorkflowState();
    const { context: lineage } = lineageContext(state);

    await edit(
      state,
      {
        operators: [
          { operatorId: "op1", operatorType: "TestScan", derivedFrom: [{ resource: 21, path: analysis }] },
          { operatorId: "op2", operatorType: "TestScan", derivedFrom: [{ resource: 21, path: analysis, symbol: " " }] },
        ],
      },
      lineage
    );

    expect(state.getOperator("op1")!.derivedFrom).toEqual([place()]);
    expect(Object.keys(state.getOperator("op1")!.derivedFrom![0])).toEqual(["rid", "name", "revision", "path"]);
    expect(state.getOperator("op2")!.derivedFrom).toEqual([place()]);
  });

  test("replaces the places of an operator that is there, keeps them when not given, and clears them with an empty list", async () => {
    const state = new WorkflowState();
    state.addOperator({ ...makeOperator("op1", 0, "TestScan"), derivedFrom: [place("count_points_per_brain_region")] });
    const { did, context: lineage } = lineageContext(state);

    const replaced = await edit(
      state,
      {
        operators: [
          {
            operatorId: "op1",
            summary: "Calculate densities",
            derivedFrom: [{ resource: 21, path: analysis, symbol: "calculate_densities" }],
          },
        ],
      },
      lineage
    );
    expect(replaced).toBe(
      `Changed the workflow:\n- op1 (TestScan): changed\n  Derived from: ${from("calculate_densities")}\n\nExecuted.`
    );
    expect(state.getOperator("op1")!.derivedFrom).toEqual([place("calculate_densities")]);

    const kept = await edit(
      state,
      { operators: [{ operatorId: "op1", properties: { title: "both sides" } }] },
      lineage
    );
    expect(kept).toBe("Changed the workflow:\n- op1 (TestScan): changed\n\nExecuted.");
    expect(state.getOperator("op1")!.derivedFrom).toEqual([place("calculate_densities")]);
    expect(state.getOperator("op1")!.operatorProperties).toEqual({ title: "both sides" });

    const cleared = await edit(state, { operators: [{ operatorId: "op1", derivedFrom: [] }] }, lineage);
    expect(cleared).toBe("Changed the workflow:\n- op1 (TestScan): changed\n  Derived from: nothing\n\nExecuted.");
    expect(state.getOperator("op1")).not.toHaveProperty("derivedFrom");

    // Only the list with a place was looked up, and each batch was committed with what the operator had then.
    expect(did).toEqual([
      "look up 21",
      'commit op1 [["calculate_densities"]]',
      "execute op1",
      'commit op1 [["calculate_densities"]]',
      "execute op1",
      "commit op1 [null]",
      "execute op1",
    ]);
  });

  test("refuses, as a mistake of the batch, a resource that is not an external resource the person may read", async () => {
    const state = new WorkflowState();
    state.addOperator(makeOperator("op0", 0, "TestScan"));
    const before = structuredClone(state.getWorkflowContent());
    const { did, context: lineage } = lineageContext(state);
    const events: unknown[] = [];
    const subscription = state.getWorkflowChangedStream().subscribe(event => events.push(event));

    const result = await edit(
      state,
      {
        operators: [
          {
            operatorId: "op1",
            operatorType: "TestOp",
            inputs: { "0": ["op0"] },
            derivedFrom: [
              { resource: 21, path: analysis, symbol: "count_points_per_brain_region" },
              { resource: 41, path: "src/other.py" },
            ],
          },
        ],
      },
      lineage
    );
    subscription.unsubscribe();

    expect(result).toBe(
      "[ERROR] Nothing was changed: the batch has 1 mistake.\n" +
        "- op1: derivedFrom names the resource 41, which could not be read as an external resource: No external " +
        "resource 41. Each resource is the rid of an external resource, as adding it gave back.\n" +
        "Fix it and send the whole batch again."
    );
    expect(state.getWorkflowContent()).toEqual(before);
    expect(events).toHaveLength(0);
    // Neither committed nor executed.
    expect(did).toEqual(["look up 21", "look up 41"]);
  });

  test("takes derivedFrom only where the context can look external resources up, and needs a path", () => {
    const state = new WorkflowState();
    const { context: lineage } = lineageContext(state);
    const operatorShape = (agentTool: any) => Object.keys(agentTool.inputSchema.shape.operators.unwrap().element.shape);

    expect(operatorShape(createEditWorkflowTool(state, lineage))).toContain("derivedFrom");
    expect(operatorShape(createEditWorkflowTool(state, context))).not.toContain("derivedFrom");

    const input = (createEditWorkflowTool(state, lineage) as any).inputSchema;
    const written = (derivedFrom: unknown) => ({
      operators: [{ operatorId: "op1", operatorType: "TestScan", derivedFrom }],
    });
    expect(input.safeParse(written([{ resource: 21, path: analysis }])).success).toBe(true);
    expect(input.safeParse(written([{ resource: 21, path: "  " }])).success).toBe(false);
    expect(input.safeParse(written([{ resource: "21", path: analysis }])).success).toBe(false);
  });
});

describe("the tool that changes a workflow", () => {
  test("is named in snake_case, and names the tools it goes with so", () => {
    const description = createEditWorkflowTool(new WorkflowState(), context).description;

    expect(TOOL_NAME_EDIT_WORKFLOW).toBe("edit_workflow");
    expect(description).toContain("Call get_operator_schema first for the properties of the types you write");
    expect(description).toContain("Write everything that belongs together in one call");
  });

  test("takes a batch of operators to write and of operators to delete, each optional", () => {
    const input = (createEditWorkflowTool(new WorkflowState(), context) as any).inputSchema;

    expect(Object.keys(input.shape)).toEqual(["operators", "delete"]);
    expect(input.safeParse({ delete: ["op1"] }).success).toBe(true);
    expect(input.safeParse({ operators: [{ operatorId: "op1" }] }).success).toBe(true);
    // An operator is named, and what it reads from is given by port.
    expect(input.safeParse({ operators: [{ operatorType: "TestOp" }] }).success).toBe(false);
    expect(input.safeParse({ operators: [{ operatorId: "op1", inputs: ["op0"] }] }).success).toBe(false);
  });
});
