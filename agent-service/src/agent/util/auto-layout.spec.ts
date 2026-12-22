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
import { autoLayoutWorkflow, placeNodes } from "./auto-layout";
import type { Point, WorkflowContent } from "../../types/workflow";
import { emptyWorkflow } from "../../api/workflow-api";
import { operation, pipeline, read, resultVersion, version, workflowOf } from "../../testing/workflow.fixture";

// The sizes the canvas draws nodes at (graphSizes in the app's layout.ts): an operation's mark is 32 wide and high,
// a result 176 by 44, a version 240 by 44; a result stands 24 after its mark, and columns are 64 apart, rows 28.
const mark = 32;
const stem = 24;
const resultWidth = 176;
const named = 240;
const columnGap = 64;
const rowGap = 28;
/** How much higher a result stands than its operation's mark: they are centred on one line. */
const lift = (44 - 32) / 2;

const positionOf = (content: WorkflowContent, id: string): Point => {
  const { versions, results, resultVersions, operations, notes } = content;
  return [...versions, ...results, ...resultVersions, ...operations, ...notes].find(node => node.id === id)!.position;
};

describe("autoLayoutWorkflow", () => {
  test("leaves a workflow without operations or resources as it is", () => {
    const content = emptyWorkflow();
    content.notes = [{ id: "note-1", comments: [], position: { x: 5, y: 7 } }];
    autoLayoutWorkflow(content);
    expect(content.notes[0].position).toEqual({ x: 5, y: 7 });
  });

  test("puts an operation's one result right after its mark, level with it, as one unit", () => {
    const content = workflowOf({ operations: [operation("op1", "TestScan")] });
    autoLayoutWorkflow(content);
    const op = positionOf(content, "op1");
    expect(positionOf(content, "op1:output-0")).toEqual({ x: op.x + mark + stem, y: op.y - lift });
  });

  test("lays a chain out from left to right, a column apart, on one line", () => {
    const content = pipeline();
    autoLayoutWorkflow(content);
    const [first, second, third] = ["op1", "op2", "op3"].map(id => positionOf(content, id));
    const unit = mark + stem + resultWidth;
    expect(second).toEqual({ x: first.x + unit + columnGap, y: first.y });
    expect(third).toEqual({ x: second.x + unit + columnGap, y: first.y });
  });

  test("puts a version a column before the operation that reads it", () => {
    const content = workflowOf({
      operations: [operation("op1", "TestFileScan")],
      versions: [version("v1", 12, 3)],
      reads: [read("v1", "op1", "setting:fileName", { file: "a.csv" })],
    });
    autoLayoutWorkflow(content);
    expect(positionOf(content, "op1").x).toBe(positionOf(content, "v1").x + named + columnGap);
  });

  test("puts a version of a kept result a column before the operation that reads it, as a version", () => {
    const content = workflowOf({
      operations: [operation("op1")],
      resultVersions: [resultVersion("result-version-1", 81, 2)],
      reads: [read("result-version-1", "op1")],
    });
    autoLayoutWorkflow(content);
    expect(positionOf(content, "op1").x).toBe(positionOf(content, "result-version-1").x + named + columnGap);
  });

  test("puts two operations that read one result in one column, one under the other", () => {
    const content = workflowOf({
      operations: [operation("op1", "TestScan"), operation("op2"), operation("op3")],
      reads: [read("op1:output-0", "op2"), read("op1:output-0", "op3")],
    });
    autoLayoutWorkflow(content);
    const [second, third] = [positionOf(content, "op2"), positionOf(content, "op3")];
    expect(second.x).toBe(third.x);
    expect(Math.abs(second.y - third.y)).toBeGreaterThanOrEqual(44 + rowGap);
  });

  test("puts the results of an operation that makes several in a column after it", () => {
    const content = workflowOf({
      operations: [operation("op1", "TestScan"), operation("op2", "TestSplit")],
      reads: [read("op1:output-0", "op2")],
    });
    autoLayoutWorkflow(content);
    const [split, first, second] = ["op2", "op2:output-0", "op2:output-1"].map(id => positionOf(content, id));
    expect(first.x).toBe(second.x);
    expect(first.x).toBeGreaterThan(split.x + mark);
    expect(Math.abs(first.y - second.y)).toBeGreaterThanOrEqual(44);
  });

  test("places what reads nothing as well, apart from the rest, and moves everything but the notes", () => {
    const content = workflowOf({ operations: [operation("op1", "TestScan"), operation("op2", "TestScan")] });
    for (const node of [...content.operations, ...content.results]) node.position = { x: 999, y: 999 };
    content.notes = [{ id: "note-1", comments: [], position: { x: 5, y: 7 } }];
    autoLayoutWorkflow(content);
    const [first, second] = [positionOf(content, "op1"), positionOf(content, "op2")];
    expect(first).not.toEqual({ x: 999, y: 999 });
    expect(first).not.toEqual(second);
    expect(content.notes[0].position).toEqual({ x: 5, y: 7 });
  });
});

describe("placeNodes", () => {
  /** The pipeline's first operation at the top left, the others nowhere yet. */
  const started = (): WorkflowContent => {
    const content = workflowOf({ operations: [operation("op1", "TestScan")] });
    placeNodes(content, ["op1", "op1:output-0"]);
    return content;
  };

  test("puts the first operation of a workflow at its top left, with its result after it", () => {
    const content = started();
    expect(positionOf(content, "op1")).toEqual({ x: 0, y: lift });
    expect(positionOf(content, "op1:output-0")).toEqual({ x: mark + stem, y: 0 });
  });

  test("puts an operation a column after the result it reads, level with it, and moves nothing else", () => {
    const content = started();
    content.operations.push(operation("op2"));
    content.results.push({
      id: "op2:output-0",
      operation: "op2",
      port: "output-0",
      kept: false,
      position: { x: 0, y: 0 },
    });
    content.reads.push(read("op1:output-0", "op2"));

    placeNodes(content, ["op2", "op2:output-0"]);

    const x = mark + stem + resultWidth + columnGap;
    expect(positionOf(content, "op2")).toEqual({ x, y: lift });
    expect(positionOf(content, "op2:output-0")).toEqual({ x: x + mark + stem, y: 0 });
    expect(positionOf(content, "op1")).toEqual({ x: 0, y: lift });
  });

  test("puts a second operation that reads the same result below the first, clear of it", () => {
    const content = workflowOf({
      operations: [operation("op1", "TestScan"), operation("op2"), operation("op3")],
      reads: [read("op1:output-0", "op2"), read("op1:output-0", "op3")],
    });
    placeNodes(content, ["op1", "op1:output-0", "op2", "op2:output-0", "op3", "op3:output-0"]);
    expect(positionOf(content, "op3")).toEqual({ x: positionOf(content, "op2").x, y: lift + 44 + rowGap });
  });

  test("puts a new version a column before the operation that reads it, where that one stands already", () => {
    const content = workflowOf({
      operations: [operation("op1", "TestFileScan", { position: { x: 400, y: 100 } })],
      versions: [version("v1", 12, 3)],
      reads: [read("v1", "op1", "setting:fileName", { file: "a.csv" })],
    });
    placeNodes(content, ["v1"]);
    expect(positionOf(content, "v1")).toEqual({ x: 400 - columnGap - named, y: 100 - lift });
  });

  test("puts a version that a new operation reads at the top left, and the operation a column after it", () => {
    const content = workflowOf({
      operations: [operation("op1", "TestFileScan")],
      versions: [version("v1", 12, 3)],
      reads: [read("v1", "op1", "setting:fileName", { file: "a.csv" })],
    });
    placeNodes(content, ["v1", "op1", "op1:output-0"]);
    expect(positionOf(content, "v1")).toEqual({ x: 0, y: 0 });
    expect(positionOf(content, "op1")).toEqual({ x: named + columnGap, y: lift });
  });

  test("puts a new operation a column after the version of a kept result it reads, level with it", () => {
    const content = workflowOf({
      operations: [operation("op1")],
      resultVersions: [resultVersion("result-version-1", 81, 2)],
      reads: [read("result-version-1", "op1")],
    });
    placeNodes(content, ["result-version-1", "op1", "op1:output-0"]);
    expect(positionOf(content, "result-version-1")).toEqual({ x: 0, y: 0 });
    expect(positionOf(content, "op1")).toEqual({ x: named + columnGap, y: lift });
  });

  test("puts an operation that reads nothing under everything on the workflow", () => {
    const content = started();
    content.operations.push(operation("op2", "TestScan"));
    content.results.push({
      id: "op2:output-0",
      operation: "op2",
      port: "output-0",
      kept: false,
      position: { x: 0, y: 0 },
    });
    placeNodes(content, ["op2", "op2:output-0"]);
    expect(positionOf(content, "op2")).toEqual({ x: 0, y: 44 + rowGap + lift });
  });
});
