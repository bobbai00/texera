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
import { Subscription } from "rxjs";
import { WorkflowState } from "./workflow-state";
import { emptyWorkflow } from "../api/workflow-api";
import type { WorkflowContent } from "../types/workflow";
import {
  externalResource,
  operation,
  pipeline,
  read,
  resultVersion,
  version,
  workflowOf,
} from "../testing/workflow.fixture";

/** A state that holds a workflow, as one read from its room. */
function holding(content: WorkflowContent): WorkflowState {
  const state = new WorkflowState();
  state.setWorkflowContent(content);
  return state;
}

/** A scan that reads version 3 of dataset 12, which op2 reads, which op3 reads. */
function scanned(): WorkflowContent {
  return workflowOf({
    operations: [
      operation("op1", "TestFileScan", { settings: { limit: 5, title: "x" } }),
      operation("op2"),
      operation("op3"),
    ],
    versions: [version("v1", 12, 3)],
    reads: [
      read("v1", "op1", "setting:fileName", { file: "sales.csv" }),
      read("op1:output-0", "op2"),
      read("op2:output-0", "op3"),
    ],
  });
}

describe("WorkflowState: the workflow it holds", () => {
  test("starts as the empty workflow, with the settings a new workflow has, and goes back to it", () => {
    const state = holding(pipeline());
    expect(new WorkflowState().getWorkflowContent()).toEqual(emptyWorkflow());

    state.reset();
    expect(state.getWorkflowContent()).toEqual(emptyWorkflow());
  });

  test("holds a copy of what it is given, and gives a copy of what it holds", () => {
    const content = pipeline();
    const state = holding(content);
    content.operations[0].name = "changed after it was given";
    const given = state.getWorkflowContent();
    given.reads = [];

    expect(state.getWorkflowContent()).toEqual(pipeline());
  });

  test("tells of a change a tool made, and not of a workflow it read", () => {
    const state = new WorkflowState();
    let told = 0;
    state.getWorkflowChangedStream().subscribe(() => (told += 1));

    state.setWorkflowContent(pipeline());
    expect(told).toBe(0);

    const changed = state.getWorkflowContent();
    changed.operations[1].name = "Keep 2024";
    state.changeWorkflowContent(changed);
    expect(told).toBe(1);
    expect(state.getWorkflowContent().operations[1].name).toBe("Keep 2024");
  });

  test("gives a copy of the workflow, which a change to it leaves as it is", () => {
    const state = holding(pipeline());

    state.getWorkflowContent().operations[1].name = "Changed in the copy";

    expect(state.getWorkflowContent().operations[1].name).toBe(pipeline().operations[1].name);
  });

  test("says where any node stands, and nothing of one it does not have", () => {
    const content = scanned();
    content.operations[1].position = { x: 300, y: 40 };
    content.results[1].position = { x: 356, y: 34 };
    content.versions[0].position = { x: -300, y: 34 };
    content.notes = [{ id: "note-1", comments: [], position: { x: 10, y: 400 } }];
    const state = holding(content);

    expect(state.positionOf("op2")).toEqual({ x: 300, y: 40 });
    expect(state.positionOf("op2:output-0")).toEqual({ x: 356, y: 34 });
    expect(state.positionOf("v1")).toEqual({ x: -300, y: 34 });
    expect(state.positionOf("note-1")).toEqual({ x: 10, y: 400 });
    expect(state.positionOf("missing")).toBeUndefined();
  });

  test("ends what was subscribed with it, and its stream of changes, when it is destroyed", () => {
    const state = holding(pipeline());
    const subscription = new Subscription();
    state.addSubscription(subscription);
    let ended = false;
    state.getWorkflowChangedStream().subscribe({ complete: () => (ended = true) });

    state.destroy();

    expect(subscription.closed).toBe(true);
    expect(ended).toBe(true);
    expect(state.getWorkflowContent()).toEqual(emptyWorkflow());
  });
});

describe("WorkflowState: what an execution of an operation depends on", () => {
  /** The fingerprint of op2 once `change` was made to the scanned workflow. */
  const after = (change: (content: WorkflowContent) => void, of = "op2"): string => {
    const content = scanned();
    change(content);
    return holding(content).executionFingerprint(of);
  };
  const before = holding(scanned()).executionFingerprint("op2");

  test("changes when the operation, or one it reads from, changes", () => {
    expect(after(content => (content.operations[0].settings = { limit: 6, title: "x" }))).not.toBe(before);
    expect(after(content => (content.operations[1].settings = { title: "kept" }))).not.toBe(before);
    expect(after(content => (content.operations[0].operatorVersion = "2.0"))).not.toBe(before);
  });

  test("changes when what they read changes: another version, another file, a result no longer read", () => {
    expect(after(content => (content.versions[0].vno = 4))).not.toBe(before);
    expect(after(content => (content.reads[0].file = "other.csv"))).not.toBe(before);
    expect(after(content => (content.reads = content.reads.filter(each => each.operation !== "op2")))).not.toBe(before);
  });

  test("does not change for an operation after it, a name, a place, the order of settings, or code it reads", () => {
    expect(after(content => (content.operations[2].settings = { anything: 1 }))).toBe(before);
    expect(after(content => (content.operations[1].name = "renamed"))).toBe(before);
    expect(after(content => (content.operations[0].position = { x: 500, y: 500 }))).toBe(before);
    expect(after(content => (content.operations[0].settings = { title: "x", limit: 5 }))).toBe(before);
    expect(
      after(content => {
        content.externalResources = [externalResource("e1", 40)];
        content.reads.push(read("e1", "op2", "code", { file: "src/fit.py", symbol: "fit" }));
      })
    ).toBe(before);
  });

  test("changes when it reads another version of a kept result, which it names by its ids", () => {
    const reading = (vno: number, id = "result-version-1") =>
      after(content => {
        content.resultVersions = [resultVersion(id, 81, vno)];
        content.reads.push(read(id, "op2"));
      });
    expect(reading(2)).not.toBe(before);
    expect(reading(3)).not.toBe(reading(2));
    expect(reading(2, "result-version-9")).toBe(reading(2));
  });

  test("names a version by its ids, and not by the node that stands for it on the workflow", () => {
    const renamed = after(content => {
      content.versions[0].id = "v9";
      content.reads[0].resource = "v9";
    });
    expect(renamed).toBe(before);
  });

  test("leaves out a disabled operation it reads from, as an execution does", () => {
    const disabled = (content: WorkflowContent) => (content.operations[0].disabled = true);
    const whileDisabled = after(disabled);
    expect(whileDisabled).not.toBe(before);
    expect(
      after(content => {
        disabled(content);
        content.operations[0].settings = { limit: 99 };
      })
    ).toBe(whileDisabled);
  });
});
