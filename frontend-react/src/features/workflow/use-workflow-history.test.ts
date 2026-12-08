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
import { link, operator, workflowContent } from "@/testing/workflow";
import { pastViewOf } from "./use-workflow-history";

// A workflow saved three times: a scan, then a limit after it, then the limit alone moved aside by a filter.
const first = workflowContent([operator("CSVFileScan", "scan")]);
const second = workflowContent([operator("CSVFileScan", "scan"), operator("Limit", "limit")], [link("scan", "limit")]);
const third = workflowContent(
  [operator("CSVFileScan", "scan"), operator("Filter", "filter")],
  [link("scan", "filter")]
);
const saves: [number, WorkflowContent][] = [
  [1000, first],
  [2000, second],
  [3000, third],
];
const history = historyOf(JSON.stringify(third), recordsOf(saves));

const ids = (content: WorkflowContent) => content.operators.map(each => each.operatorID).toSorted();

describe("pastViewOf", () => {
  it("shows the workflow as a version saved it, with nothing marked, when no change is asked for", () => {
    const view = pastViewOf(history, { version: 2 });

    expect(view?.shown).toEqual(second);
    expect(isUnchanged(view!.diff)).toBe(true);
  });

  it("marks what changed since a version, with what was removed put back to be drawn as removed", () => {
    const view = pastViewOf(history, { version: 3, since: 2 });

    expect(view?.diff.added.map(each => each.operatorID)).toEqual(["filter"]);
    expect(view?.diff.removed.map(each => each.operatorID)).toEqual(["limit"]);
    expect(ids(view!.shown)).toEqual(["filter", "limit", "scan"]);
    // A step that saved more than once changed what all its saves changed.
    expect(pastViewOf(history, { version: 3, since: 1 })?.diff.added.map(each => each.operatorID)).toEqual(["filter"]);
  });

  it("shows nothing in the workflow before its first version, and marks all of the first as added", () => {
    expect(pastViewOf(history, { version: 0 })?.shown).toEqual(emptyContent);
    expect(pastViewOf(history, { version: 1, since: 0 })?.diff.added.map(each => each.operatorID)).toEqual(["scan"]);
  });

  it("shows nothing of a version the workflow's versions do not hold", () => {
    expect(pastViewOf(history, { version: 9 })).toBeUndefined();
    expect(pastViewOf(history, { version: 3, since: 9 })).toBeUndefined();
  });
});
