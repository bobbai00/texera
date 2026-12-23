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
import { note, operation, read, readFile, version, workflowContent } from "@/testing/workflow";
import { executablePart, pathBetween, readingOrder, sentWorkflow, upstreamFirst } from "./graph";
import type { WorkflowContent } from "./model";

/** Penguins scanned, the scan's result filtered and limited, both results joined, and the join's result sorted. */
const content = workflowContent(
  [
    operation("CSVFileScan", "scan"),
    operation("Filter", "filter"),
    operation("Limit", "limit", { limit: 10 }),
    operation("HashJoin", "join"),
    operation("Sort", "sort"),
  ],
  [
    readFile("penguins", "scan", "penguins.csv"),
    read("scan", "filter"),
    read("filter", "limit"),
    read("scan", "join", 0),
    read("filter", "join", 1),
    read("join", "sort"),
  ],
  [version("penguins", 7, 1)]
);

/** The workflow with these operations disabled, as the person left them out of executions. */
const withDisabled = (workflow: WorkflowContent, ...ids: string[]): WorkflowContent => ({
  ...workflow,
  operations: workflow.operations.map(each => (ids.includes(each.id) ? { ...each, disabled: true } : each)),
});
const problemsOf = (...ids: string[]) => Object.fromEntries(ids.map(id => [id, "It cannot be executed."]));
const disabledIn = (workflow: WorkflowContent) =>
  workflow.operations.filter(each => each.disabled === true).map(each => each.id);

describe("pathBetween", () => {
  it("names the operations from one to another, each reading a result of the one before it", () => {
    expect(pathBetween(content, "filter", "sort")).toEqual(["filter", "join", "sort"]);
    expect(pathBetween(content, "scan", "limit")).toEqual(["scan", "filter", "limit"]);
  });

  it("names the one operation alone from itself, and none to an operation that does not come after", () => {
    expect(pathBetween(content, "join", "join")).toEqual(["join"]);
    expect(pathBetween(content, "sort", "filter")).toBeUndefined();
    expect(pathBetween(content, "limit", "join")).toBeUndefined();
  });

  it("follows the reads of a workflow that has a cycle, and still ends", () => {
    const circle = { ...content, reads: [...content.reads, read("sort", "filter")] };

    expect(pathBetween(circle, "sort", "join")).toEqual(["sort", "filter", "join"]);
    expect(pathBetween(circle, "join", "scan")).toBeUndefined();
  });
});

describe("executablePart", () => {
  it("disables an operation with problems and every operation that reads from it only through it", () => {
    // The limit and the join read from the filter, and the sort reads only the join's result.
    expect(disabledIn(executablePart(content, problemsOf("filter")))).toEqual(["filter", "limit", "join", "sort"]);
  });

  it("keeps what does not read from the operation, as a branch beside it", () => {
    expect(disabledIn(executablePart(content, problemsOf("limit")))).toEqual(["limit"]);
  });

  it("leaves out what reads only from an operation the person disabled, which the services could not connect", () => {
    expect(disabledIn(executablePart(withDisabled(content, "join"), {}))).toEqual(["join", "sort"]);
  });

  it("keeps an operation whose port also reads a result of an operation that is executed", () => {
    const union = workflowContent(
      [operation("CSVFileScan", "scan"), operation("Filter", "filter"), operation("Union", "union")],
      [read("scan", "filter"), read("filter", "union"), read("scan", "union")]
    );

    expect(disabledIn(executablePart(union, problemsOf("filter")))).toEqual(["filter"]);
    expect(disabledIn(executablePart(union, problemsOf("scan")))).toEqual(["scan", "filter", "union"]);
  });

  it("leaves out an operation one of whose ports reads only what is left out, though another port reads more", () => {
    // The join's left reads the scan's result, which is executed; its right reads only the filter's.
    expect(disabledIn(executablePart(content, problemsOf("filter")))).toContain("join");
  });

  it("is the workflow itself when it leaves out nothing that is not disabled already", () => {
    // A problem of an operation the workflow does not have, as one that is gone, takes nothing away.
    expect(executablePart(content, { elsewhere: "It is not on the workflow." })).toBe(content);
    const sortDisabled = withDisabled(content, "sort");
    expect(executablePart(sortDisabled, {})).toBe(sortDisabled);
  });
});

describe("upstreamFirst", () => {
  it("lists the operations that are executed, each after those whose results it reads", () => {
    const backwards = { ...content, operations: content.operations.toReversed() };

    expect(upstreamFirst(backwards)).toEqual(["scan", "filter", "join", "sort", "limit"]);
  });

  it("up to an operation, lists only it and those it needs, the operation last", () => {
    expect(upstreamFirst(content, "join")).toEqual(["scan", "filter", "join"]);
  });

  it("leaves out an operation that is disabled, and lists nothing up to one", () => {
    const limitDisabled = withDisabled(content, "limit");

    expect(upstreamFirst(limitDisabled)).toEqual(["scan", "filter", "join", "sort"]);
    expect(upstreamFirst(limitDisabled, "limit")).toEqual([]);
  });
});

describe("readingOrder", () => {
  it("lists every operation, a disabled one too, each after those whose results it reads", () => {
    const backwards = withDisabled({ ...content, operations: content.operations.toReversed() }, "filter");

    expect(readingOrder(backwards)).toEqual(["scan", "filter", "join", "sort", "limit"]);
  });
});

describe("sentWorkflow", () => {
  const ada = { content: "Grams?", creationTime: "2026-11-18T10:00:00.000Z", creatorName: "Ada", creatorID: 1 };

  it("stands every node at the origin and leaves out the notes, as neither changes what is compiled", () => {
    const sent = sentWorkflow({ ...content, notes: [note("note", { x: 0, y: 300 }, ada)] });

    const nodes = [...sent.versions, ...sent.externalResources, ...sent.results, ...sent.operations];
    expect(nodes.every(node => node.position.x === 0 && node.position.y === 0)).toBe(true);
    expect(sent.notes).toEqual([]);
  });

  it("sends everything else as it is: the operations with their settings, the results, the reads and the settings", () => {
    const sent = sentWorkflow(content);

    const atOrigin = <T extends object>(each: T) => ({ ...each, position: { x: 0, y: 0 } });
    expect(sent.operations).toEqual(content.operations.map(atOrigin));
    expect(sent.results).toEqual(content.results.map(atOrigin));
    expect(sent.versions).toEqual(content.versions.map(atOrigin));
    expect(sent.reads).toEqual(content.reads);
    expect(sent.settings).toEqual(content.settings);
  });

  it("asks the services nothing new when only a node moved or a note was written", () => {
    const moved = {
      ...content,
      operations: content.operations.map(each => ({ ...each, position: { x: each.position.x + 40, y: 80 } })),
      notes: [note("note", { x: 0, y: 300 }, ada)],
    };

    expect(sentWorkflow(moved)).toEqual(sentWorkflow(content));
  });
});
