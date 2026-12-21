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
import history from "@/testing/fixtures/workflow-history.json";
import { recordsOf } from "@/testing/mock-api/workflow";
import { operation, read, workflowContent } from "@/testing/workflow";
import { emptyContent, type WorkflowContent } from "./model";
import { historyOf, stretchesOf, type WorkflowVersion } from "./versions";

const first = workflowContent([operation("CSVFileScan", "scan")]);
const second = workflowContent(
  [operation("CSVFileScan", "scan"), operation("Limit", "limit")],
  [read("scan", "limit")]
);
const third = workflowContent(
  [operation("CSVFileScan", "scan"), operation("Limit", "limit", { limit: 10 })],
  [read("scan", "limit")]
);

describe("historyOf", () => {
  it("reads every version, newest first whatever order they are listed in, each as it was saved", () => {
    const saves: [number, WorkflowContent][] = [
      [1000, first],
      [2000, second],
      [3000, third],
    ];

    // The backend lists them newest first; listed the other way round, they are read in the same order.
    const { versions } = historyOf(recordsOf(saves).toReversed());

    expect(versions.map(version => [version.savedAt, version.content])).toEqual([
      [3000, third],
      [2000, second],
      [1000, first],
    ]);
    // Each is known by its id and by its number in the workflow.
    expect(versions.map(version => [version.id, version.number])).toEqual([
      [3, 3],
      [2, 2],
      [1, 1],
    ]);
  });

  it("reads the versions a Texera backend lists, each the whole workflow that its save saved", () => {
    const { versions } = historyOf(history.versions);

    expect(versions.map(version => version.id)).toEqual([681, 680, 679, 678, 677, 676, 675]);
    expect(versions.map(version => version.number)).toEqual([7, 6, 5, 4, 3, 2, 1]);
    expect(versions.map(version => version.content.operations.length)).toEqual([5, 5, 4, 3, 2, 1, 0]);
    // Each operation comes with the one result it makes.
    expect(versions.map(version => version.content.results.length)).toEqual([5, 5, 4, 3, 2, 1, 0]);
    expect(versions.map(version => version.content.notes.length)).toEqual([1, 0, 0, 0, 0, 0, 0]);
    // The first version is the workflow as it was made: empty, with the backend's settings.
    expect(versions.at(-1)?.content).toEqual(emptyContent);
  });

  it("reads a version saved without some parts of a workflow as having none of them, and one saved empty as empty", () => {
    const saved = { operations: first.operations, results: first.results, settings: { executionMode: "MATERIALIZED" } };

    const [version] = historyOf([{ vId: 9, vNo: 1, creationTime: 1000, content: JSON.stringify(saved) }]).versions;

    expect(version.content).toEqual({
      ...emptyContent,
      operations: first.operations,
      results: first.results,
      settings: { ...emptyContent.settings, executionMode: "MATERIALIZED" },
    });
    expect(historyOf([{ vId: 9, vNo: 1, creationTime: 1000, content: "" }]).versions[0].content).toEqual(emptyContent);
  });

  it("has no versions when the backend lists none", () => {
    expect(historyOf([])).toEqual({ versions: [] });
  });
});

describe("stretchesOf", () => {
  const at = (minute: number, id = minute): WorkflowVersion => ({
    id,
    number: id,
    savedAt: minute * 60_000,
    content: first,
  });

  it("puts versions saved close together in one stretch, newest first", () => {
    const versions = [at(100), at(98), at(90), at(30), at(29), at(5)];

    const stretches = stretchesOf(versions, 15 * 60_000);

    expect(stretches.map(stretch => stretch.versions.map(version => version.id))).toEqual([
      [100, 98, 90],
      [30, 29],
      [5],
    ]);
    // Each stretch's changes lead from the version before it, which is the first of the next one.
    expect(stretches[0].before?.id).toBe(30);
    expect(stretches[2].before).toBeUndefined();
  });

  it("has no stretches without versions", () => {
    expect(stretchesOf([], 60_000)).toEqual([]);
  });
});
