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
import {
  createAddOperatorTool,
  createModifyOperatorTool,
  createDeleteOperatorTool,
  TOOL_NAME_ADD_OPERATOR,
  TOOL_NAME_DELETE_OPERATOR,
  TOOL_NAME_MODIFY_OPERATOR,
} from "./workflow-crud-tools";
import { isErrorResult } from "./tools-utility";
import { WorkflowState } from "../workflow-state";
import { WorkflowSystemMetadata } from "../util/workflow-system-metadata";
import type { OperatorMetadata } from "../../api/backend-api";
import type { ExternalResource } from "../../api/v1/gen";
import type { DerivedFrom, OperatorPredicate } from "../../types/workflow";

// A single synthetic operator type with one input and one output port, backed
// by a real (in-memory, no backend fetch) WorkflowSystemMetadata so the tools
// exercise the genuine schema-validation and predicate-construction paths.
const TEST_OP_SCHEMA = {
  type: "object",
  properties: {
    title: { type: "string" },
    count: { type: "number" },
  },
  required: [],
  additionalProperties: true,
};

const OPERATOR_METADATA: OperatorMetadata = {
  operators: [
    {
      operatorType: "TestOp",
      jsonSchema: TEST_OP_SCHEMA,
      operatorVersion: "1.0",
      additionalMetadata: {
        userFriendlyName: "Test Operator",
        operatorGroupName: "Test",
        operatorDescription: "A test operator",
        inputPorts: [{ displayName: "in-0" }],
        outputPorts: [{ displayName: "out-0" }],
        dynamicInputPorts: false,
        dynamicOutputPorts: false,
      },
    },
    {
      operatorType: "TestJoinOp",
      jsonSchema: TEST_OP_SCHEMA,
      operatorVersion: "1.0",
      additionalMetadata: {
        userFriendlyName: "Test Join Operator",
        operatorGroupName: "Test",
        operatorDescription: "A test operator with two input ports",
        inputPorts: [{ displayName: "in-0" }, { displayName: "in-1" }],
        outputPorts: [{ displayName: "out-0" }],
        dynamicInputPorts: false,
        dynamicOutputPorts: false,
      },
    },
  ],
  groups: [],
};

function buildMetadataStore(): WorkflowSystemMetadata {
  const store = new WorkflowSystemMetadata();
  store.loadFromMetadata(OPERATOR_METADATA);
  return store;
}

const metadataStore = buildMetadataStore();
const context = { metadataStore };
const operatorSchemas = new Map<string, any>([
  ["TestOp", TEST_OP_SCHEMA],
  ["TestJoinOp", TEST_OP_SCHEMA],
]);

// Invoke a tool's execute() with the minimal ToolExecutionOptions the SDK requires.
async function runTool(agentTool: any, args: Record<string, any>): Promise<string> {
  return (await agentTool.execute(args, { toolCallId: "test-call", messages: [] })) as string;
}

function makeOperator(id: string, numInputPorts = 1, numOutputPorts = 1): OperatorPredicate {
  return {
    operatorID: id,
    operatorType: "TestOp",
    operatorVersion: "1.0",
    operatorProperties: {},
    inputPorts: Array.from({ length: numInputPorts }, (_, i) => ({ portID: `input-${i}` })),
    outputPorts: Array.from({ length: numOutputPorts }, (_, i) => ({ portID: `output-${i}` })),
    showAdvanced: false,
  };
}

describe("createDeleteOperatorTool", () => {
  test("deletes an existing operator and its connected links, leaving others intact", async () => {
    const state = new WorkflowState();
    state.addOperator(makeOperator("op1", 0, 1));
    state.addOperator(makeOperator("op2", 1, 1));
    state.addLink({
      linkID: "l0",
      source: { operatorID: "op1", portID: "output-0" },
      target: { operatorID: "op2", portID: "input-0" },
    });

    const result = await runTool(createDeleteOperatorTool(state), { operatorId: "op1" });

    expect(result).toBe("Deleted operator: op1");
    expect(state.getOperator("op1")).toBeUndefined();
    expect(state.getAllLinks()).toHaveLength(0); // the connected link is removed too
    expect(state.getOperator("op2")).toBeDefined(); // the unrelated operator survives
  });

  test("returns an error and leaves state untouched when the operator does not exist", async () => {
    const state = new WorkflowState();
    state.addOperator(makeOperator("op1"));

    const result = await runTool(createDeleteOperatorTool(state), { operatorId: "ghost" });

    expect(result).toContain("[ERROR]");
    expect(result).toContain("Operator ghost not found");
    expect(state.getAllOperators()).toHaveLength(1);
  });
});

describe("createModifyOperatorTool", () => {
  test("returns an error when the operator does not exist", async () => {
    const state = new WorkflowState();

    const result = await runTool(createModifyOperatorTool(state), { operatorId: "ghost", summary: "x" });

    expect(result).toContain("[ERROR]");
    expect(result).toContain("Operator ghost not found");
    expect(state.getAllOperators()).toHaveLength(0);
  });

  test("updates properties and display name on an existing operator", async () => {
    const state = new WorkflowState();
    state.addOperator(makeOperator("op1"));

    const result = await runTool(createModifyOperatorTool(state), {
      operatorId: "op1",
      properties: { title: "hello" },
      summary: "renamed",
    });

    expect(result).toBe("Operator op1 modified");
    const op = state.getOperator("op1")!;
    expect(op.operatorProperties.title).toBe("hello");
    expect(op.customDisplayName).toBe("renamed");
  });

  test("returns an error and leaves the operator unchanged when merged properties fail validation", async () => {
    const state = new WorkflowState();
    state.addOperator(makeOperator("op1"));

    const result = await runTool(createModifyOperatorTool(state, context), {
      operatorId: "op1",
      properties: { count: "not-a-number" },
      summary: "bad",
    });

    expect(result).toContain("[ERROR]");
    expect(result).toContain("Invalid properties");
    // The tool returns before mutating: properties and display name stay as they were.
    const op = state.getOperator("op1")!;
    expect(op.operatorProperties.count).toBeUndefined();
    expect(op.customDisplayName).toBeUndefined();
  });

  test("replaces incoming links when inputOperatorIds is provided", async () => {
    const state = new WorkflowState();
    state.addOperator(makeOperator("op0", 0, 1));
    state.addOperator(makeOperator("op1", 0, 1));
    state.addOperator(makeOperator("op2", 1, 1));
    // Seed an existing link op0 --> op2 that the modify should replace.
    state.addLink({
      linkID: "l0",
      source: { operatorID: "op0", portID: "output-0" },
      target: { operatorID: "op2", portID: "input-0" },
    });

    const result = await runTool(createModifyOperatorTool(state), {
      operatorId: "op2",
      inputOperatorIds: { "0": ["op1"] },
      summary: "re-link",
    });

    expect(result).toContain("Operator op2 modified");
    expect(result).toContain("deleted links: [op0 --> op2]");
    expect(result).toContain("created links: [op1 --> op2]");
    const links = state.getAllLinks();
    expect(links).toHaveLength(1);
    expect(links[0].source.operatorID).toBe("op1");
    expect(links[0].target.operatorID).toBe("op2");
  });

  test("applies properties that pass metadata validation", async () => {
    const state = new WorkflowState();
    state.addOperator(makeOperator("op1"));

    // Same validating context as the failure case above, but with values the
    // schema accepts, so the tool falls through the validation guard.
    const result = await runTool(createModifyOperatorTool(state, context), {
      operatorId: "op1",
      properties: { title: "kept", count: 7 },
      summary: "valid",
    });

    expect(result).toBe("Operator op1 modified");
    const op = state.getOperator("op1")!;
    expect(op.operatorProperties.title).toBe("kept");
    expect(op.operatorProperties.count).toBe(7);
    expect(op.customDisplayName).toBe("valid");
  });

  test("returns an error when an input port index is not a number", async () => {
    const state = new WorkflowState();
    state.addOperator(makeOperator("op0", 0, 1));
    state.addOperator(makeOperator("op1"));
    state.addLink({
      linkID: "l0",
      source: { operatorID: "op0", portID: "output-0" },
      target: { operatorID: "op1", portID: "input-0" },
    });

    const result = await runTool(createModifyOperatorTool(state), {
      operatorId: "op1",
      inputOperatorIds: { foo: ["op0"] },
      summary: "bad port",
    });

    expect(result).toContain("[ERROR]");
    expect(result).toContain("non-negative integer");
    // The port indices are validated before anything changes, so the failed
    // modify keeps the existing link and doesn't rename the operator.
    expect(state.getAllLinks().map(link => link.linkID)).toEqual(["l0"]);
    expect(state.getOperator("op1")!.customDisplayName).toBeUndefined();
  });

  test("returns an error when an input port index is negative", async () => {
    const state = new WorkflowState();
    state.addOperator(makeOperator("op1"));

    const result = await runTool(createModifyOperatorTool(state), {
      operatorId: "op1",
      inputOperatorIds: { "-1": ["op1"] },
      summary: "bad port",
    });

    expect(result).toContain("[ERROR]");
    expect(result).toContain("non-negative integer");
    expect(state.getAllLinks()).toHaveLength(0);
  });

  test("returns an error when an input port index is out of range", async () => {
    const state = new WorkflowState();
    state.addOperator(makeOperator("op0", 0, 1));
    state.addOperator(makeOperator("op1", 1, 1));

    const result = await runTool(createModifyOperatorTool(state), {
      operatorId: "op1",
      inputOperatorIds: { "3": ["op0"] },
      summary: "bad port",
    });

    expect(result).toContain("[ERROR]");
    expect(result).toContain("Input port index 3 out of range");
    expect(result).toContain("has 1 input port(s)");
    expect(state.getAllLinks()).toHaveLength(0);
  });

  test.each(["1abc", "1.5"])("returns an error when an input port index is not all digits: %p", async portKey => {
    const state = new WorkflowState();
    state.addOperator(makeOperator("op0", 0, 1));
    state.addOperator(makeOperator("op1", 2, 1));

    const result = await runTool(createModifyOperatorTool(state), {
      operatorId: "op1",
      inputOperatorIds: { [portKey]: ["op0"] },
      summary: "bad port",
    });

    expect(result).toContain("[ERROR]");
    expect(result).toContain("non-negative integer");
    // parseInt alone would read the key as port 1, which exists here.
    expect(state.getAllLinks()).toHaveLength(0);
  });

  test("returns an error when a referenced source operator does not exist", async () => {
    const state = new WorkflowState();
    state.addOperator(makeOperator("op1"));

    const result = await runTool(createModifyOperatorTool(state), {
      operatorId: "op1",
      inputOperatorIds: { "0": ["ghost"] },
      summary: "bad source",
    });

    expect(result).toContain("[ERROR]");
    expect(result).toContain('Source operator "ghost" not found');
    expect(state.getAllLinks()).toHaveLength(0);
  });

  test("returns an error and keeps the links when the operator names itself as a source", async () => {
    const state = new WorkflowState();
    state.addOperator(makeOperator("op0", 0, 1));
    state.addOperator(makeOperator("op1"));
    state.addLink({
      linkID: "l0",
      source: { operatorID: "op0", portID: "output-0" },
      target: { operatorID: "op1", portID: "input-0" },
    });
    const before = structuredClone(state.getWorkflowContent());

    const result = await runTool(createModifyOperatorTool(state), {
      operatorId: "op1",
      inputOperatorIds: { "0": ["op1"] },
      summary: "self",
    });

    expect(result).toContain("[ERROR]");
    expect(result).toContain('Operator "op1" cannot be its own input source');
    expect(state.getWorkflowContent()).toEqual(before);
  });

  test("leaves properties, display name and links unchanged when a new source does not exist", async () => {
    const state = new WorkflowState();
    state.addOperator(makeOperator("op0", 0, 1));
    state.addOperator({
      ...makeOperator("op1"),
      operatorProperties: { title: "original" },
      customDisplayName: "original",
    });
    state.addLink({
      linkID: "l0",
      source: { operatorID: "op0", portID: "output-0" },
      target: { operatorID: "op1", portID: "input-0" },
    });
    const before = structuredClone(state.getWorkflowContent());

    const result = await runTool(createModifyOperatorTool(state, context), {
      operatorId: "op1",
      properties: { title: "changed" },
      inputOperatorIds: { "0": ["ghost"] },
      summary: "changed",
    });

    expect(result).toContain("[ERROR]");
    expect(result).toContain('Source operator "ghost" not found');
    expect(state.getWorkflowContent()).toEqual(before);
  });

  test("leaves the existing links unchanged when a later port names a missing source", async () => {
    const state = new WorkflowState();
    state.addOperator(makeOperator("op0", 0, 1));
    state.addOperator(makeOperator("op1", 0, 1));
    state.addOperator(makeOperator("op2", 2, 1));
    state.addLink({
      linkID: "l0",
      source: { operatorID: "op0", portID: "output-0" },
      target: { operatorID: "op2", portID: "input-0" },
    });
    state.addLink({
      linkID: "l1",
      source: { operatorID: "op1", portID: "output-0" },
      target: { operatorID: "op2", portID: "input-1" },
    });
    const before = structuredClone(state.getWorkflowContent());

    // Port 0 is valid and would be relinked first; port 1 names a source that does not exist.
    const result = await runTool(createModifyOperatorTool(state), {
      operatorId: "op2",
      inputOperatorIds: { "0": ["op1"], "1": ["ghost"] },
      summary: "re-link",
    });

    expect(result).toContain("[ERROR]");
    expect(result).toContain('Source operator "ghost" not found');
    expect(state.getWorkflowContent()).toEqual(before);
  });

  test("emits no change events when the call fails", async () => {
    const state = new WorkflowState();
    state.addOperator(makeOperator("op0", 0, 1));
    state.addOperator(makeOperator("op1"));
    state.addLink({
      linkID: "l0",
      source: { operatorID: "op0", portID: "output-0" },
      target: { operatorID: "op1", portID: "input-0" },
    });
    const events: unknown[] = [];
    const subscription = state.getWorkflowChangedStream().subscribe(event => events.push(event));

    const result = await runTool(createModifyOperatorTool(state, context), {
      operatorId: "op1",
      properties: { title: "changed" },
      inputOperatorIds: { "0": ["ghost"] },
      summary: "changed",
    });
    subscription.unsubscribe();

    expect(result).toContain("[ERROR]");
    // Subscribers such as auto-persist see nothing from a failed call.
    expect(events).toHaveLength(0);
  });

  test("wraps an unexpected state failure with the operator id", async () => {
    const state = new WorkflowState();
    state.addOperator(makeOperator("op1"));
    // Force the state layer to blow up so the tool's catch block is exercised.
    state.updateOperatorProperties = () => {
      throw new Error("state exploded");
    };

    const result = await runTool(createModifyOperatorTool(state), {
      operatorId: "op1",
      properties: { title: "x" },
      summary: "boom",
    });

    expect(result).toBe("[ERROR] Error on operator op1: state exploded");
  });

  test("falls back to the stringified value when a thrown error has no message", async () => {
    const state = new WorkflowState();
    state.addOperator(makeOperator("op1"));
    state.updateOperatorProperties = () => {
      throw "plain string failure";
    };

    const result = await runTool(createModifyOperatorTool(state), {
      operatorId: "op1",
      properties: { title: "x" },
      summary: "boom",
    });

    expect(result).toBe("[ERROR] Error on operator op1: plain string failure");
  });
});

describe("createAddOperatorTool", () => {
  test("returns an error for an unknown operator type", async () => {
    const state = new WorkflowState();

    const result = await runTool(createAddOperatorTool(state, operatorSchemas, context), {
      operatorId: "op1",
      operatorType: "NoSuchOp",
      properties: {},
      summary: "x",
    });

    expect(result).toContain("[ERROR]");
    expect(result).toContain("Unknown operator type");
    expect(state.getAllOperators()).toHaveLength(0);
  });

  test("returns an error when no metadata store is available", async () => {
    const state = new WorkflowState();

    // No context => workflowUtil is null even though the operator type is known.
    const result = await runTool(createAddOperatorTool(state, operatorSchemas), {
      operatorId: "op1",
      operatorType: "TestOp",
      properties: {},
      summary: "x",
    });

    expect(result).toContain("[ERROR]");
    expect(result).toContain("Metadata store not available");
    expect(state.getAllOperators()).toHaveLength(0);
  });

  test("returns an error for an operatorId that does not match op<number>", async () => {
    const state = new WorkflowState();

    const result = await runTool(createAddOperatorTool(state, operatorSchemas, context), {
      operatorId: "not-valid",
      operatorType: "TestOp",
      properties: {},
      summary: "x",
    });

    expect(result).toContain("[ERROR]");
    expect(result).toContain("Invalid operatorId");
    expect(state.getAllOperators()).toHaveLength(0);
  });

  test("returns an error when the operator id already exists", async () => {
    const state = new WorkflowState();
    const addTool = createAddOperatorTool(state, operatorSchemas, context);
    await runTool(addTool, { operatorId: "op1", operatorType: "TestOp", properties: {}, summary: "first" });

    const result = await runTool(addTool, {
      operatorId: "op1",
      operatorType: "TestOp",
      properties: {},
      summary: "again",
    });

    expect(result).toContain("[ERROR]");
    expect(result).toContain("already exists");
    expect(state.getAllOperators()).toHaveLength(1); // the duplicate is not added
  });

  test("returns an error when properties fail validation", async () => {
    const state = new WorkflowState();

    const result = await runTool(createAddOperatorTool(state, operatorSchemas, context), {
      operatorId: "op1",
      operatorType: "TestOp",
      properties: { count: "not-a-number" },
      summary: "x",
    });

    expect(result).toContain("[ERROR]");
    expect(result).toContain("Invalid properties");
    expect(state.getAllOperators()).toHaveLength(0);
  });

  test("returns an error when an input port index is out of range", async () => {
    const state = new WorkflowState();

    const result = await runTool(createAddOperatorTool(state, operatorSchemas, context), {
      operatorId: "op1",
      operatorType: "TestOp",
      properties: {},
      inputOperatorIds: { "5": ["whatever"] },
      summary: "x",
    });

    expect(result).toContain("[ERROR]");
    expect(result).toContain("out of range");
  });

  test("returns an error when an input port index is negative", async () => {
    const state = new WorkflowState();

    const result = await runTool(createAddOperatorTool(state, operatorSchemas, context), {
      operatorId: "op1",
      operatorType: "TestOp",
      properties: {},
      inputOperatorIds: { "-1": ["whatever"] },
      summary: "x",
    });

    expect(result).toContain("[ERROR]");
    expect(result).toContain("non-negative integer");
  });

  test("returns an error when an input port index is not a number", async () => {
    const state = new WorkflowState();

    const result = await runTool(createAddOperatorTool(state, operatorSchemas, context), {
      operatorId: "op1",
      operatorType: "TestOp",
      properties: {},
      inputOperatorIds: { foo: ["whatever"] },
      summary: "x",
    });

    expect(result).toContain("[ERROR]");
    expect(result).toContain("non-negative integer");
  });

  test.each(["1abc", "1.5"])("returns an error when an input port index is not all digits: %p", async portKey => {
    const state = new WorkflowState();
    state.addOperator(makeOperator("op0", 0, 1));
    const before = structuredClone(state.getWorkflowContent());

    const result = await runTool(createAddOperatorTool(state, operatorSchemas, context), {
      operatorId: "op1",
      operatorType: "TestJoinOp",
      properties: {},
      inputOperatorIds: { [portKey]: ["op0"] },
      summary: "x",
    });

    expect(result).toContain("[ERROR]");
    expect(result).toContain("non-negative integer");
    expect(state.getWorkflowContent()).toEqual(before);
  });

  test("returns an error when a referenced source operator does not exist", async () => {
    const state = new WorkflowState();

    const result = await runTool(createAddOperatorTool(state, operatorSchemas, context), {
      operatorId: "op1",
      operatorType: "TestOp",
      properties: {},
      inputOperatorIds: { "0": ["ghost"] },
      summary: "x",
    });

    expect(result).toContain("[ERROR]");
    expect(result).toContain("Source operator");
    expect(result).toContain("not found");
  });

  test("returns an error when the operator names itself as a source", async () => {
    const state = new WorkflowState();
    state.addOperator(makeOperator("op0", 0, 1));
    const before = structuredClone(state.getWorkflowContent());

    const result = await runTool(createAddOperatorTool(state, operatorSchemas, context), {
      operatorId: "op1",
      operatorType: "TestOp",
      properties: {},
      inputOperatorIds: { "0": ["op1"] },
      summary: "x",
    });

    expect(result).toContain("[ERROR]");
    expect(result).toContain('Operator "op1" cannot be its own input source');
    expect(state.getWorkflowContent()).toEqual(before);
  });

  test("leaves the workflow unchanged when an input port index is out of range", async () => {
    const state = new WorkflowState();
    state.addOperator(makeOperator("op0", 0, 1));
    const before = structuredClone(state.getWorkflowContent());

    const result = await runTool(createAddOperatorTool(state, operatorSchemas, context), {
      operatorId: "op1",
      operatorType: "TestOp",
      properties: {},
      inputOperatorIds: { "5": ["op0"] },
      summary: "x",
    });

    expect(result).toContain("[ERROR]");
    expect(result).toContain("Input port index 5 out of range");
    expect(state.getWorkflowContent()).toEqual(before);
  });

  test("leaves the workflow unchanged when a later port names a missing source", async () => {
    const state = new WorkflowState();
    state.addOperator(makeOperator("op0", 0, 1));
    const before = structuredClone(state.getWorkflowContent());

    // Port 0 is valid and would be linked first; port 1 names a source that does not exist.
    const result = await runTool(createAddOperatorTool(state, operatorSchemas, context), {
      operatorId: "op1",
      operatorType: "TestJoinOp",
      properties: {},
      inputOperatorIds: { "0": ["op0"], "1": ["ghost"] },
      summary: "x",
    });

    expect(result).toContain("[ERROR]");
    expect(result).toContain('Source operator "ghost" not found');
    expect(state.getWorkflowContent()).toEqual(before);
  });

  test("emits no change events when the call fails", async () => {
    const state = new WorkflowState();
    state.addOperator(makeOperator("op0", 0, 1));
    const events: unknown[] = [];
    const subscription = state.getWorkflowChangedStream().subscribe(event => events.push(event));

    const result = await runTool(createAddOperatorTool(state, operatorSchemas, context), {
      operatorId: "op1",
      operatorType: "TestJoinOp",
      properties: {},
      inputOperatorIds: { "0": ["op0"], "1": ["ghost"] },
      summary: "x",
    });
    subscription.unsubscribe();

    expect(result).toContain("[ERROR]");
    expect(events).toHaveLength(0);
  });

  test("adds a source operator with no input links", async () => {
    const state = new WorkflowState();

    const result = await runTool(createAddOperatorTool(state, operatorSchemas, context), {
      operatorId: "op1",
      operatorType: "TestOp",
      properties: { title: "load" },
      summary: "source",
    });

    expect(result).toBe("Added operator op1, input ports: 1, output ports: 1");
    expect(state.getOperator("op1")).toBeDefined();
    expect(state.getAllLinks()).toHaveLength(0);
  });

  test("adds an operator and links it to an existing source", async () => {
    const state = new WorkflowState();
    const addTool = createAddOperatorTool(state, operatorSchemas, context);
    await runTool(addTool, { operatorId: "op1", operatorType: "TestOp", properties: {}, summary: "source" });

    const result = await runTool(addTool, {
      operatorId: "op2",
      operatorType: "TestOp",
      properties: {},
      inputOperatorIds: { "0": ["op1"] },
      summary: "sink",
    });

    expect(result).toContain("Added operator op2");
    expect(result).toContain("created links: [op1 --> op2]");
    const links = state.getAllLinks();
    expect(links).toHaveLength(1);
    expect(links[0].source.operatorID).toBe("op1");
    expect(links[0].target.operatorID).toBe("op2");
  });

  test("links each input port of a multi-port operator", async () => {
    const state = new WorkflowState();
    state.addOperator(makeOperator("op0", 0, 1));
    state.addOperator(makeOperator("op1", 0, 1));

    const result = await runTool(createAddOperatorTool(state, operatorSchemas, context), {
      operatorId: "op2",
      operatorType: "TestJoinOp",
      properties: {},
      inputOperatorIds: { "0": ["op0"], "1": ["op1"] },
      summary: "join",
    });

    expect(result).toBe(
      "Added operator op2, input ports: 2, output ports: 1, created links: [op0 --> op2, op1 --> op2]"
    );
    expect(state.getAllLinks().map(link => [link.source.operatorID, link.target.portID])).toEqual([
      ["op0", "input-0"],
      ["op1", "input-1"],
    ]);
  });

  test("accepts the same operator id again after a failed add", async () => {
    const state = new WorkflowState();
    state.addOperator(makeOperator("op0", 0, 1));
    const addTool = createAddOperatorTool(state, operatorSchemas, context);
    const failed = await runTool(addTool, {
      operatorId: "op1",
      operatorType: "TestOp",
      properties: {},
      inputOperatorIds: { "0": ["ghost"] },
      summary: "x",
    });
    expect(failed).toContain("[ERROR]");

    const result = await runTool(addTool, {
      operatorId: "op1",
      operatorType: "TestOp",
      properties: {},
      inputOperatorIds: { "0": ["op0"] },
      summary: "x",
    });

    expect(result).toContain("Added operator op1");
    expect(result).toContain("created links: [op0 --> op1]");
  });

  test("reports an unexpected state failure without adding the operator", async () => {
    const state = new WorkflowState();
    // Force the state layer to blow up so the tool's catch block is exercised.
    state.addOperator = () => {
      throw new Error("insert failed");
    };

    const result = await runTool(createAddOperatorTool(state, operatorSchemas, context), {
      operatorId: "op1",
      operatorType: "TestOp",
      properties: {},
      summary: "boom",
    });

    // Unlike modify_operator, add_operator reports the raw message with no id prefix.
    expect(result).toBe("[ERROR] insert failed");
    expect(state.getAllOperators()).toHaveLength(0);
  });
});

// With `executeOperator` in the context, a change that goes through executes the operator it changed,
// and the tool's result carries the execution's result after its own line.
describe("executing the changed operator", () => {
  const EXECUTED = "Executed operator op1\nOutput table shape: (3, 2)\n\ta\tb\n0\t1\t2";
  const ADD_OP1 = { operatorId: "op1", operatorType: "TestOp", properties: {}, summary: "x" };

  /** A context whose executions return `outcome`, or throw it when it is an error, and record each call. */
  function executingContext(outcome: string | Error) {
    const calls: Array<{ operatorId: string; abortSignal?: AbortSignal }> = [];
    const executeOperator = async (operatorId: string, options: { abortSignal?: AbortSignal }) => {
      calls.push({ operatorId, abortSignal: options.abortSignal });
      if (outcome instanceof Error) throw outcome;
      return outcome;
    };
    return { calls, context: { metadataStore, executeOperator } };
  }

  test("add_operator executes the new operator and appends the result, passing the call's abort signal", async () => {
    const { calls, context: executing } = executingContext(EXECUTED);
    const abortSignal = new AbortController().signal;

    const result = await (createAddOperatorTool(new WorkflowState(), operatorSchemas, executing) as any).execute(
      ADD_OP1,
      { toolCallId: "test-call", messages: [], abortSignal }
    );

    expect(result).toBe(`Added operator op1, input ports: 1, output ports: 1\n${EXECUTED}`);
    expect(calls).toEqual([{ operatorId: "op1", abortSignal }]);
  });

  test("modify_operator executes the modified operator and appends the result", async () => {
    const state = new WorkflowState();
    state.addOperator(makeOperator("op1", 0, 1));
    const { calls, context: executing } = executingContext(EXECUTED);

    const result = await runTool(createModifyOperatorTool(state, executing), {
      operatorId: "op1",
      properties: { title: "t" },
      summary: "retitled",
    });

    expect(result).toBe(`Operator op1 modified\n${EXECUTED}`);
    expect(calls.map(call => call.operatorId)).toEqual(["op1"]);
  });

  test("a change that is refused executes nothing", async () => {
    const state = new WorkflowState();
    const { calls, context: executing } = executingContext(EXECUTED);

    const added = await runTool(createAddOperatorTool(state, operatorSchemas, executing), {
      ...ADD_OP1,
      inputOperatorIds: { "0": ["ghost"] },
    });
    const modified = await runTool(createModifyOperatorTool(state, executing), { operatorId: "ghost", summary: "x" });

    expect(isErrorResult(added)).toBe(true);
    expect(isErrorResult(modified)).toBe(true);
    expect(calls).toEqual([]);
  });

  test("a failed execution follows the change and does not turn it into a failure", async () => {
    const state = new WorkflowState();
    const failure = "[ERROR] Execution failed due to the following error:\nExecution error:\n  op1: boom";
    const { context: executing } = executingContext(failure);

    const result = await runTool(createAddOperatorTool(state, operatorSchemas, executing), ADD_OP1);

    expect(result).toBe(`Added operator op1, input ports: 1, output ports: 1\n${failure}`);
    expect(isErrorResult(result)).toBe(false);
    expect(state.getOperator("op1")).toBeDefined();
  });

  test("an execution that is stopped is reported after the change, which stands", async () => {
    const state = new WorkflowState();
    const aborted = Object.assign(new Error("The operation was aborted."), { name: "AbortError" });
    const { context: executing } = executingContext(aborted);

    const result = await runTool(createAddOperatorTool(state, operatorSchemas, executing), ADD_OP1);

    expect(result).toBe(
      "Added operator op1, input ports: 1, output ports: 1\n[ERROR] Execution did not finish: The operation was aborted."
    );
    expect(isErrorResult(result)).toBe(false);
    expect(state.getOperator("op1")).toBeDefined();
  });

  test("the tool descriptions mention the execution only when there is one", () => {
    const state = new WorkflowState();
    const { context: executing } = executingContext(EXECUTED);
    const note = "The operator is then executed";

    expect(createAddOperatorTool(state, operatorSchemas, executing).description).toContain(note);
    expect(createModifyOperatorTool(state, executing).description).toContain(note);
    expect(createAddOperatorTool(state, operatorSchemas, context).description).not.toContain(note);
    expect(createModifyOperatorTool(state, context).description).not.toContain(note);
  });
});

// With `commitChange` in the context, a change is made where the workflow is kept besides the agent's copy of it,
// as in its room, before the tool says it was made and before the changed operator is executed.
describe("making a change where the workflow is kept", () => {
  const ADD_OP1 = { operatorId: "op1", operatorType: "TestOp", properties: {}, summary: "x" };

  /**
   * A context that records what was asked of it, in order: a change that was committed, with the operators it
   * touched, and an execution. A commit is refused with `refusal`, having undone the change, as a room's is.
   */
  function committingContext(state: WorkflowState, refusal?: string) {
    const did: string[] = [];
    const before = state.getWorkflowContent();
    return {
      did,
      context: {
        metadataStore,
        commitChange: async (operatorIds: string[]) => {
          did.push(`commit ${operatorIds.join(",")}`);
          if (refusal === undefined) return;
          state.setWorkflowContent(before);
          throw new Error(refusal);
        },
        executeOperator: async (operatorId: string) => {
          did.push(`execute ${operatorId}`);
          return `Executed operator ${operatorId}`;
        },
      },
    };
  }

  test("commits an added and a modified operator before executing it, and a deletion", async () => {
    const state = new WorkflowState();
    const { did, context: committing } = committingContext(state);

    const added = await runTool(createAddOperatorTool(state, operatorSchemas, committing), ADD_OP1);
    const modified = await runTool(createModifyOperatorTool(state, committing), { operatorId: "op1", summary: "y" });
    const deleted = await runTool(createDeleteOperatorTool(state, committing), { operatorId: "op1" });

    expect(did).toEqual(["commit op1", "execute op1", "commit op1", "execute op1", "commit "]);
    expect(added).toBe("Added operator op1, input ports: 1, output ports: 1\nExecuted operator op1");
    expect(modified).toBe("Operator op1 modified\nExecuted operator op1");
    expect(deleted).toBe("Deleted operator: op1");
  });

  test("says that the workflow was not changed, in place of its own word, when the change is refused there", async () => {
    const state = new WorkflowState();
    state.addOperator(makeOperator("op7", 0, 1));
    const refusal = "This user may only look at the workflow.";
    const { did, context: refusing } = committingContext(state, refusal);
    const notChanged = `[ERROR] The workflow was not changed: ${refusal}`;

    expect(await runTool(createAddOperatorTool(state, operatorSchemas, refusing), ADD_OP1)).toBe(notChanged);
    expect(await runTool(createModifyOperatorTool(state, refusing), { operatorId: "op7", summary: "y" })).toBe(
      notChanged
    );
    expect(await runTool(createDeleteOperatorTool(state, refusing), { operatorId: "op7" })).toBe(notChanged);

    // Nothing is executed after a change that was refused, and the workflow is as it was.
    expect(did).toEqual(["commit op1", "commit op7", "commit "]);
    expect(state.getAllOperators().map(operator => operator.operatorID)).toEqual(["op7"]);
    expect(state.getOperator("op7")?.customDisplayName).not.toBe("y");
  });

  test("commits nothing for a change the tool itself refuses", async () => {
    const state = new WorkflowState();
    const { did, context: committing } = committingContext(state);

    await runTool(createAddOperatorTool(state, operatorSchemas, committing), { ...ADD_OP1, operatorId: "first" });
    await runTool(createModifyOperatorTool(state, committing), { operatorId: "ghost", summary: "x" });
    await runTool(createDeleteOperatorTool(state, committing), { operatorId: "ghost" });

    expect(did).toEqual([]);
  });
});

// With `externalResource` in the context, add_operator and modify_operator take `derivedFrom`: the places of an
// external resource's code whose work the operator does. Each place is written on the operator, beside its
// properties, with the name and the commit of its resource as the catalog says them to the person.
describe("what an operator is derived from", () => {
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
  const ADD_OP1 = {
    operatorId: "op1",
    operatorType: "TestOp",
    properties: { title: "counts" },
    summary: "Count points",
  };

  /**
   * A context whose catalog holds brainglobe-utils as the external resource 21 and nothing else for the person, and
   * that records, in order, each resource it was asked for, each change committed with the places its operator had
   * then, and each execution.
   */
  function lineageContext(state: WorkflowState) {
    const did: string[] = [];
    return {
      did,
      context: {
        metadataStore,
        externalResource: async (rid: number) => {
          did.push(`look up ${rid}`);
          if (rid === utils.rid) return utils;
          throw new Error(`No external resource ${rid}.`);
        },
        commitChange: async (operatorIds: string[]) => {
          const places = operatorIds.map(id => state.getOperator(id)?.derivedFrom?.map(each => each.symbol));
          did.push(`commit ${operatorIds.join(",")} ${JSON.stringify(places)}`);
        },
        executeOperator: async (operatorId: string) => {
          did.push(`execute ${operatorId}`);
          return `Executed operator ${operatorId}`;
        },
      },
    };
  }

  test("add_operator writes each place on the operator, beside its properties, with the resource's name and commit", async () => {
    const state = new WorkflowState();
    const { did, context: lineage } = lineageContext(state);

    const result = await runTool(createAddOperatorTool(state, operatorSchemas, lineage), {
      ...ADD_OP1,
      derivedFrom: [
        { resource: 21, path: analysis, symbol: "count_points_per_brain_region" },
        { resource: 21, path: analysis, symbol: "combine_df_hemispheres" },
      ],
    });

    expect(result).toBe(
      "Added operator op1, input ports: 1, output ports: 1\n" +
        `Derived from: resource 21 (brainglobe-utils, revision ${commit}), path ${analysis}, symbol count_points_per_brain_region; ` +
        `resource 21 (brainglobe-utils, revision ${commit}), path ${analysis}, symbol combine_df_hemispheres\n` +
        "Executed operator op1"
    );
    const operator = state.getOperator("op1")!;
    expect(operator.derivedFrom).toEqual([place("count_points_per_brain_region"), place("combine_df_hemispheres")]);
    // In the shape the canvas reads, key for key, and not among the properties the engine is given.
    expect(Object.keys(operator.derivedFrom![0])).toEqual(["rid", "name", "revision", "path", "symbol"]);
    expect(operator.operatorProperties).toEqual({ title: "counts" });
    expect(state.toLogicalPlan().operators[0]).not.toHaveProperty("derivedFrom");
    // The resource was asked for once, before the change was made where the workflow is kept, with its places.
    expect(did).toEqual([
      "look up 21",
      'commit op1 [["count_points_per_brain_region","combine_df_hemispheres"]]',
      "execute op1",
    ]);
  });

  test("add_operator leaves out a symbol that is not given, and writes nothing for an empty list", async () => {
    const state = new WorkflowState();
    const { did, context: lineage } = lineageContext(state);
    const add = createAddOperatorTool(state, operatorSchemas, lineage);

    await runTool(add, { ...ADD_OP1, derivedFrom: [{ resource: 21, path: analysis }] });
    await runTool(add, { ...ADD_OP1, operatorId: "op2", derivedFrom: [{ resource: 21, path: analysis, symbol: " " }] });
    const without = await runTool(add, { ...ADD_OP1, operatorId: "op3", derivedFrom: [] });

    expect(state.getOperator("op1")!.derivedFrom).toEqual([place()]);
    expect(Object.keys(state.getOperator("op1")!.derivedFrom![0])).toEqual(["rid", "name", "revision", "path"]);
    expect(state.getOperator("op2")!.derivedFrom).toEqual([place()]);
    expect(state.getOperator("op3")).not.toHaveProperty("derivedFrom");
    expect(without).toBe("Added operator op3, input ports: 1, output ports: 1\nExecuted operator op3");
    expect(did.filter(each => each.startsWith("look up"))).toEqual(["look up 21", "look up 21"]);
  });

  test("add_operator refuses, in words, a resource that is not an external resource the person may read, and changes nothing", async () => {
    const state = new WorkflowState();
    state.addOperator(makeOperator("op0", 0, 1));
    const before = structuredClone(state.getWorkflowContent());
    const { did, context: lineage } = lineageContext(state);
    const events: unknown[] = [];
    const subscription = state.getWorkflowChangedStream().subscribe(event => events.push(event));

    const result = await runTool(createAddOperatorTool(state, operatorSchemas, lineage), {
      ...ADD_OP1,
      inputOperatorIds: { "0": ["op0"] },
      derivedFrom: [
        { resource: 21, path: analysis, symbol: "count_points_per_brain_region" },
        { resource: 41, path: "src/other.py" },
      ],
    });
    subscription.unsubscribe();

    expect(result).toStartWith(
      "[ERROR] The operator was not added: derivedFrom names the resource 41, which could not be read as an " +
        "external resource: No external resource 41. Each resource is the rid of an external resource, as adding it " +
        "gave back."
    );
    expect(state.getWorkflowContent()).toEqual(before);
    expect(events).toHaveLength(0);
    // Neither committed nor executed.
    expect(did).toEqual(["look up 21", "look up 41"]);
  });

  test("modify_operator replaces the places, keeps them when not given, and clears them with an empty list", async () => {
    const state = new WorkflowState();
    state.addOperator({ ...makeOperator("op1"), derivedFrom: [place("count_points_per_brain_region")] });
    const { did, context: lineage } = lineageContext(state);
    const modify = createModifyOperatorTool(state, lineage);

    const replaced = await runTool(modify, {
      operatorId: "op1",
      summary: "Calculate densities",
      derivedFrom: [{ resource: 21, path: analysis, symbol: "calculate_densities" }],
    });
    expect(replaced).toBe(
      "Operator op1 modified\n" +
        `Derived from: resource 21 (brainglobe-utils, revision ${commit}), path ${analysis}, symbol calculate_densities\n` +
        "Executed operator op1"
    );
    expect(state.getOperator("op1")!.derivedFrom).toEqual([place("calculate_densities")]);

    const kept = await runTool(modify, {
      operatorId: "op1",
      properties: { title: "both sides" },
      summary: "Densities",
    });
    expect(kept).toBe("Operator op1 modified\nExecuted operator op1");
    expect(state.getOperator("op1")!.derivedFrom).toEqual([place("calculate_densities")]);
    expect(state.getOperator("op1")!.operatorProperties).toEqual({ title: "both sides" });

    const cleared = await runTool(modify, { operatorId: "op1", summary: "Densities", derivedFrom: [] });
    expect(cleared).toBe("Operator op1 modified\nDerived from: nothing\nExecuted operator op1");
    expect(state.getOperator("op1")).not.toHaveProperty("derivedFrom");

    // Only the list with a place was looked up, and each change was committed with what the operator had then.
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

  test("modify_operator refuses a place it cannot record, and leaves the operator as it was", async () => {
    const state = new WorkflowState();
    state.addOperator(makeOperator("op0", 0, 1));
    state.addOperator({
      ...makeOperator("op1"),
      operatorProperties: { title: "original" },
      customDisplayName: "original",
      derivedFrom: [place("count_points_per_brain_region")],
    });
    const before = structuredClone(state.getWorkflowContent());
    const { did, context: lineage } = lineageContext(state);

    const result = await runTool(createModifyOperatorTool(state, lineage), {
      operatorId: "op1",
      properties: { title: "changed" },
      inputOperatorIds: { "0": ["op0"] },
      summary: "changed",
      derivedFrom: [{ resource: 7, path: "workflow.json" }],
    });

    expect(result).toStartWith(
      "[ERROR] The operator was not changed: derivedFrom names the resource 7, which could not be read as an " +
        "external resource: No external resource 7."
    );
    expect(state.getWorkflowContent()).toEqual(before);
    expect(did).toEqual(["look up 7"]);
  });

  test("the tools take derivedFrom only where the context can look external resources up, and need a path", () => {
    const state = new WorkflowState();
    state.addOperator(makeOperator("op1"));
    const { context: lineage } = lineageContext(state);
    const shapeOf = (agentTool: any) => Object.keys(agentTool.inputSchema.shape);

    expect(shapeOf(createAddOperatorTool(state, operatorSchemas, lineage))).toContain("derivedFrom");
    expect(shapeOf(createModifyOperatorTool(state, lineage))).toContain("derivedFrom");
    expect(shapeOf(createAddOperatorTool(state, operatorSchemas, context))).not.toContain("derivedFrom");
    expect(shapeOf(createModifyOperatorTool(state, context))).not.toContain("derivedFrom");

    const input = (createAddOperatorTool(state, operatorSchemas, lineage) as any).inputSchema;
    expect(input.safeParse({ ...ADD_OP1, derivedFrom: [{ resource: 21, path: analysis }] }).success).toBe(true);
    expect(input.safeParse({ ...ADD_OP1, derivedFrom: [{ resource: 21, path: "  " }] }).success).toBe(false);
    expect(input.safeParse({ ...ADD_OP1, derivedFrom: [{ resource: "21", path: analysis }] }).success).toBe(false);
  });
});

describe("the tools that change a workflow", () => {
  test("are named in snake_case, and name each other so", () => {
    const state = new WorkflowState();
    state.addOperator(makeOperator("op1", 0, 1));

    expect([TOOL_NAME_ADD_OPERATOR, TOOL_NAME_MODIFY_OPERATOR, TOOL_NAME_DELETE_OPERATOR]).toEqual([
      "add_operator",
      "modify_operator",
      "delete_operator",
    ]);
    expect(createAddOperatorTool(state, operatorSchemas, context).description).toContain("Use get_operator_schema");
  });
});
