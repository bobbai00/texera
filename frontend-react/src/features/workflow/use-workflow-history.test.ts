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
import { isUnchanged } from "@/lib/workflow/diff";
import { emptyContent, type WorkflowContent } from "@/lib/workflow/model";
import { historyOf } from "@/lib/workflow/versions";
import { recordsOf } from "@/testing/mock-api/workflow";
import { operation, read, workflowContent } from "@/testing/workflow";
import { pastViewOf } from "./use-workflow-history";

// A workflow saved three times: a scan, then a limit that reads its result, then a filter in the limit's place.
const first = workflowContent([operation("CSVFileScan", "scan")]);
const second = workflowContent(
  [operation("CSVFileScan", "scan"), operation("Limit", "limit")],
  [read("scan", "limit")]
);
const third = workflowContent(
  [operation("CSVFileScan", "scan"), operation("Filter", "filter")],
  [read("scan", "filter")]
);
const saves: [number, WorkflowContent][] = [
  [1000, first],
  [2000, second],
  [3000, third],
];
const versions = historyOf(recordsOf(saves));

const ids = (nodes: { id: string }[]) => nodes.map(each => each.id).toSorted();

describe("pastViewOf", () => {
  it("shows the workflow as a version saved it, with nothing marked, when no change is asked for", () => {
    const view = pastViewOf(versions, { version: 2 });

    expect(view?.shown).toEqual(second);
    expect(isUnchanged(view!.diff)).toBe(true);
    expect(view?.marks).toEqual({});
  });

  it("marks what changed since a version, with what was removed put back to be drawn as removed", () => {
    const view = pastViewOf(versions, { version: 3, since: 2 });

    expect(ids(view!.diff.added)).toEqual(["filter"]);
    expect(ids(view!.diff.removed)).toEqual(["limit"]);
    // The limit is drawn with the result it made and the read of the scan's result it had.
    expect(ids(view!.shown.operations)).toEqual(["filter", "limit", "scan"]);
    expect(ids(view!.shown.results)).toEqual(["filter:output-0", "limit:output-0", "scan:output-0"]);
    expect(ids(view!.shown.reads)).toEqual(["scan->filter:0", "scan->limit:0"]);
    expect(view?.marks).toMatchObject({
      filter: "added",
      "filter:output-0": "added",
      "scan->filter:0": "added",
      limit: "removed",
      "scan->limit:0": "removed",
    });
    expect(view?.marks).not.toHaveProperty("scan");
    // A step that saved more than once changed what all its saves changed.
    expect(ids(pastViewOf(versions, { version: 3, since: 1 })!.diff.added)).toEqual(["filter"]);
  });

  it("shows nothing in the workflow before its first version, and marks all of the first as added", () => {
    expect(pastViewOf(versions, { version: 0 })?.shown).toEqual(emptyContent);
    expect(ids(pastViewOf(versions, { version: 1, since: 0 })!.diff.added)).toEqual(["scan"]);
  });

  it("shows nothing of a version the workflow's versions do not hold", () => {
    expect(pastViewOf(versions, { version: 9 })).toBeUndefined();
    expect(pastViewOf(versions, { version: 3, since: 9 })).toBeUndefined();
  });
});
