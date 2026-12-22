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

// For tests only: operator types and workflows in the shape a workflow's room holds (design/workflow-graph.md), as the
// specs of the agent's state, tools and layout build them. An operation makes one result for each of its output ports,
// whose id is its own and the port's, and reads results, versions and code into its ports.

import type { OperatorJsonSchema, OperatorMetadata, OperatorSchema } from "../api/backend-api";
import type { Version } from "../api/v1/gen";
import { emptyWorkflow } from "../api/workflow-api";
import { WorkflowSystemMetadata } from "../agent/util/workflow-system-metadata";
import type {
  ExternalResourceNode,
  OperationNode,
  Point,
  Read,
  ResultNode,
  ResultVersionNode,
  VersionNode,
  WorkflowContent,
} from "../types/workflow";

/** The settings of most test types: two that are written, neither required. */
export const TEST_SETTINGS_SCHEMA: OperatorJsonSchema = {
  type: "object",
  properties: {
    title: { type: "string" },
    count: { type: "number" },
  },
  required: [],
  additionalProperties: true,
};

/** An operator type with this many input and output ports, and these settings. */
export function testOperatorType(
  name: string,
  inputPorts: number,
  schema: OperatorJsonSchema = TEST_SETTINGS_SCHEMA,
  outputPorts = 1
): OperatorSchema {
  return {
    operatorType: name,
    jsonSchema: schema,
    operatorVersion: "1.0",
    additionalMetadata: {
      userFriendlyName: name,
      operatorGroupName: "Test",
      operatorDescription: `A test operator with ${inputPorts} input ports`,
      inputPorts: Array.from({ length: inputPorts }, (_, index) => ({ displayName: `in-${index}` })),
      outputPorts: Array.from({ length: outputPorts }, (_, index) => ({ displayName: `out-${index}` })),
      dynamicInputPorts: false,
      dynamicOutputPorts: false,
    },
  };
}

/**
 * The test types: TestScan loads (no input port), TestOp reads one input and TestJoinOp two, TestSplit makes two
 * results; TestFileScan reads the file it loads into setting:fileName, as a CSV scan does, and TestLister a whole
 * version into setting:datasetVersionPath, as a file lister does; TestUDF has parameters, as a Python UDF does.
 */
export const TEST_OPERATOR_METADATA: OperatorMetadata = {
  operators: [
    testOperatorType("TestScan", 0),
    testOperatorType("TestOp", 1),
    testOperatorType("TestJoinOp", 2),
    testOperatorType("TestSplit", 1, TEST_SETTINGS_SCHEMA, 2),
    testOperatorType("TestFileScan", 0, {
      ...TEST_SETTINGS_SCHEMA,
      properties: { ...TEST_SETTINGS_SCHEMA.properties, fileName: { type: "string" } },
      required: ["fileName"],
    }),
    testOperatorType("TestLister", 0, {
      ...TEST_SETTINGS_SCHEMA,
      properties: { datasetVersionPath: { type: "string" } },
      required: ["datasetVersionPath"],
    }),
    testOperatorType("TestUDF", 1, {
      ...TEST_SETTINGS_SCHEMA,
      properties: { code: { type: "string" }, uiParameters: { type: "array" } },
    }),
  ],
  groups: [],
};

/** A metadata store that knows the test types, as one that read a deployment's types knows those. */
export function testMetadata(store: WorkflowSystemMetadata = new WorkflowSystemMetadata()): WorkflowSystemMetadata {
  store.loadFromMetadata(TEST_OPERATOR_METADATA);
  return store;
}

/** An operation with `input-<i>` and `output-<i>` ports. */
export function operation(
  id: string,
  operatorType = "TestOp",
  options: {
    inputs?: number;
    outputs?: number;
    settings?: Record<string, unknown>;
    name?: string;
    disabled?: boolean;
    position?: Point;
    /** Whether its data ports take one result each. */
    single?: boolean;
  } = {}
): OperationNode {
  const inputs = options.inputs ?? { TestScan: 0, TestFileScan: 0, TestLister: 0, TestJoinOp: 2 }[operatorType] ?? 1;
  const outputs = options.outputs ?? (operatorType === "TestSplit" ? 2 : 1);
  const port = (side: "input" | "output", index: number) => ({
    portID: `${side}-${index}`,
    displayName: "",
    disallowMultiInputs: side === "input" && options.single === true,
    isDynamicPort: false,
  });
  return {
    id,
    operatorType,
    operatorVersion: "1.0",
    ...(options.name !== undefined && { name: options.name }),
    settings: options.settings ?? {},
    inputPorts: Array.from({ length: inputs }, (_, index) => port("input", index)),
    outputPorts: Array.from({ length: outputs }, (_, index) => port("output", index)),
    ...(options.disabled !== undefined && { disabled: options.disabled }),
    position: options.position ?? { x: 0, y: 0 },
  };
}

/** The result an output port of an operation makes. */
export function result(operationId: string, port = "output-0", kept = false): ResultNode {
  return { id: `${operationId}:${port}`, operation: operationId, port, kept, position: { x: 0, y: 0 } };
}

/** A read of a resource, by its id, into a port of an operation. */
export function read(
  resource: string,
  operationId: string,
  port = "input-0",
  named: { file?: string; symbol?: string } = {}
): Read {
  return { id: `read-${resource}-${operationId}-${port}`, resource, operation: operationId, port, ...named };
}

/** A version of a dataset or of a model on the workflow, by its ids. */
/** The catalog as a batch asks it for a version: every version is there, and the person may read it. */
export async function anyVersion(rid: number, vno: number): Promise<Version> {
  return { rid, vno, creationTime: "2026-12-21T00:00:00Z" };
}

export function version(id: string, rid: number, vno: number): VersionNode {
  return { id, rid, vno, position: { x: 0, y: 0 } };
}

/** A version of a result a workflow keeps, on the workflow, by its ids. */
export function resultVersion(id: string, rid: number, vno: number): ResultVersionNode {
  return { id, rid, vno, position: { x: 0, y: 0 } };
}

/** An external resource on the workflow, pinned at a revision. */
export function externalResource(id: string, rid: number, name = "repo", revision = "abc123"): ExternalResourceNode {
  return { id, rid, name, revision, position: { x: 0, y: 0 } };
}

/**
 * A workflow of these operations, each with the results its output ports make, and these reads and resources.
 *
 * @param parts.kept the ids of the results the workflow keeps
 */
export function workflowOf(parts: {
  operations: OperationNode[];
  reads?: Read[];
  versions?: VersionNode[];
  externalResources?: ExternalResourceNode[];
  resultVersions?: ResultVersionNode[];
  kept?: string[];
}): WorkflowContent {
  const kept = new Set(parts.kept ?? []);
  return {
    ...emptyWorkflow(),
    operations: parts.operations,
    results: parts.operations.flatMap(each =>
      each.outputPorts.map(port => result(each.id, port.portID, kept.has(`${each.id}:${port.portID}`)))
    ),
    reads: parts.reads ?? [],
    versions: parts.versions ?? [],
    externalResources: parts.externalResources ?? [],
    resultVersions: parts.resultVersions ?? [],
  };
}

/** A scan that a filter reads, which an aggregate reads: op1 → op2 → op3. */
export function pipeline(): WorkflowContent {
  return workflowOf({
    operations: [operation("op1", "TestScan"), operation("op2"), operation("op3")],
    reads: [read("op1:output-0", "op2"), read("op2:output-0", "op3")],
  });
}

/** The reads of a workflow, each as `resource→operation:port`, in its order. */
export function readsOf(content: WorkflowContent): string[] {
  return content.reads.map(each => `${each.resource}→${each.operation}:${each.port}`);
}
