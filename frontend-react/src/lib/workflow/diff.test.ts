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
import {
  externalResource,
  note,
  operation,
  piece,
  read,
  readFile,
  readResultVersion,
  resultVersion,
  version,
  workflowContent,
} from "@/testing/workflow";
import { diffContent, isUnchanged, marksOf, sameValue, shownWith, summaryOf } from "./diff";
import type { WorkflowContent } from "./model";

const scan = operation("CSVFileScan", "scan");
const filter = operation("Filter", "filter", { predicates: [{ attribute: "mass", condition: ">", value: "3600" }] });
const limit = operation("Limit", "limit", { limit: 5 });
/** Version 1 of the penguins -> scan of penguins.csv -> filter -> limit. */
const before = workflowContent(
  [scan, filter, limit],
  [readFile("penguins", "scan", "penguins.csv"), read("scan", "filter"), read("filter", "limit")],
  [version("penguins", 7, 1)]
);

const comment = note(
  "note",
  { x: 0, y: 300 },
  {
    content: "Grams?",
    creationTime: "2026-11-18T10:00:00.000Z",
    creatorName: "Ada",
    creatorID: 1,
  }
);

/** The workflow before, changed by a function. */
function changed(change: (content: WorkflowContent) => void): WorkflowContent {
  const after = structuredClone(before);
  change(after);
  return after;
}

/** Keeps a result of a workflow, by its id. */
function keep(content: WorkflowContent, id: string): void {
  content.results = content.results.map(each => (each.id === id ? { ...each, kept: true } : each));
}

/** Takes the limit off a workflow, with its result and the read into it. */
function withoutLimit(content: WorkflowContent): void {
  content.operations = content.operations.filter(each => each.id !== "limit");
  content.results = content.results.filter(each => each.operation !== "limit");
  content.reads = content.reads.filter(each => each.operation !== "limit");
}

/** Adds a sort that reads the filter's result to a workflow, with the result it makes. */
function withSort(content: WorkflowContent): void {
  const sorting = piece([operation("Sort", "sort")], [read("filter", "sort")], { sort: { x: 600, y: 100 } });
  content.operations.push(...sorting.operations);
  content.results.push(...sorting.results);
  content.reads.push(...sorting.reads);
}

describe("diffContent", () => {
  it("finds nothing between a workflow and itself, whatever order its keys are in", () => {
    const reordered = changed(content => {
      // The same operation, with its keys and its settings' keys in another order.
      const { settings, ...rest } = content.operations[2];
      content.operations[2] = { settings: Object.fromEntries(Object.entries(settings).reverse()), ...rest };
    });

    expect(isUnchanged(diffContent(before, reordered))).toBe(true);
    expect(summaryOf(diffContent(before, reordered))).toEqual(["No change"]);
  });

  it("finds the operations that were added and removed, and the reads that went with them", () => {
    const after = changed(content => {
      withoutLimit(content);
      withSort(content);
    });

    const diff = diffContent(before, after);

    expect(diff.added.map(each => each.id)).toEqual(["sort"]);
    expect(diff.removed.map(each => each.id)).toEqual(["limit"]);
    expect(diff.addedReads.map(each => each.id)).toEqual(["filter->sort:0"]);
    expect(diff.removedReads.map(each => each.id)).toEqual(["filter->limit:0"]);
    expect(summaryOf(diff)).toEqual(["Added Sort", "Removed Limit", "Added a read", "Removed a read"]);
  });

  it("says which settings of an operation changed, and how, and which of its own values", () => {
    const after = changed(content => {
      content.operations[1].settings.predicates = [{ attribute: "mass", condition: ">", value: "4000" }];
      content.operations[2].settings.limit = 10;
      content.operations[2].name = "First ten";
      content.operations[2].disabled = true;
    });

    const diff = diffContent(before, after);

    expect(diff.changed.map(each => each.operation.id)).toEqual(["filter", "limit"]);
    expect(diff.changed[1].settings).toEqual([{ key: "limit", before: 5, after: 10 }]);
    expect(diff.changed[1].fields).toEqual([
      { key: "disabled", before: undefined, after: true },
      { key: "name", before: "Limit", after: "First ten" },
    ]);
    expect(summaryOf(diff)).toEqual(["Changed Filter and First ten"]);
  });

  it("does not count what the backend changes on its own, nor where a node stands, as a change", () => {
    const after = changed(content => {
      content.operations[0].operatorVersion = "a-newer-build";
      content.operations[0].position = { x: -100, y: 50 };
      content.results[2].position = { x: 900, y: 0 };
      content.versions[0].position = { x: -600, y: 0 };
    });

    expect(isUnchanged(diffContent(before, after))).toBe(true);
  });

  it("finds the versions and external resources put on and taken off, a version at another number as another", () => {
    const after = changed(content => {
      content.versions = [{ ...content.versions[0], vno: 2 }];
      content.externalResources = [externalResource("repo", 21, "9f3b2c1")];
    });

    const diff = diffContent(before, after);

    expect(diff.put).toEqual([after.versions[0], after.externalResources[0]]);
    expect(diff.takenOff).toEqual(before.versions);
    expect(summaryOf(diff)).toEqual(["Put on 2 resources", "Took off a resource"]);
  });

  it("finds a version of a result put on, and the read of it, apart from the versions of datasets", () => {
    const after = changed(content => {
      content.resultVersions = [resultVersion("counts", 40, 3)];
      content.reads.push(readResultVersion("counts", "limit", 0));
    });

    const diff = diffContent(before, after);

    expect(diff.put).toEqual(after.resultVersions);
    expect(diff.takenOff).toEqual([]);
    expect(diff.addedReads.map(each => each.id)).toEqual(["counts->limit:0"]);
  });

  it("finds the results whose keeping changed, and a new one that is kept", () => {
    const after = changed(content => {
      keep(content, "filter:output-0");
      withSort(content);
      keep(content, "sort:output-0");
    });

    const diff = diffContent(before, after);

    expect(diff.kept.map(each => each.id)).toEqual(["filter:output-0", "sort:output-0"]);
    expect(summaryOf(diff)).toContain("Changed the keeping of 2 results");
  });

  it("finds a read that reads another file as one read removed and another added", () => {
    const after = changed(content => {
      content.reads[0] = { ...content.reads[0], file: "adelie.csv" };
    });

    const diff = diffContent(before, after);

    expect(diff.removedReads).toEqual([before.reads[0]]);
    expect(diff.addedReads).toEqual([after.reads[0]]);
    expect(summaryOf(diff)).toEqual(["Added a read", "Removed a read"]);
  });

  it("finds comments added, removed and replied to, and the settings that changed", () => {
    const withNote = { ...before, notes: [comment] };
    const replied = {
      ...withNote,
      notes: [{ ...comment, comments: [...comment.comments, { ...comment.comments[0], content: "Yes" }] }],
      settings: { ...before.settings, dataTransferBatchSize: 1000 },
    };

    expect(diffContent(before, withNote).notes.added).toEqual([comment]);
    expect(diffContent(withNote, before).notes.removed).toEqual([comment]);
    const diff = diffContent(withNote, replied);
    expect(diff.notes.changed.map(each => each.id)).toEqual(["note"]);
    expect(diff.settings).toEqual([{ key: "dataTransferBatchSize", before: 400, after: 1000 }]);
    expect(summaryOf(diff)).toEqual(["Changed a comment", "Changed the settings"]);
  });

  it("counts many operations rather than naming them all", () => {
    const after = changed(content => {
      for (const each of content.operations) each.settings.note = "changed";
    });

    expect(summaryOf(diffContent(before, after))).toEqual(["Changed 3 operations"]);
  });
});

describe("shownWith and marksOf", () => {
  it("puts what was removed back on the canvas, marked, beside what was added and changed", () => {
    const after = changed(content => {
      withoutLimit(content);
      content.operations[1].settings.predicates = [];
      withSort(content);
    });
    const diff = diffContent(before, after);

    const shown = shownWith(diff);

    expect(shown.operations.map(each => each.id).toSorted()).toEqual(["filter", "limit", "scan", "sort"]);
    const limitBefore = before.operations.find(each => each.id === "limit");
    expect(shown.operations.find(each => each.id === "limit")?.position).toEqual(limitBefore?.position);
    expect(shown.results.map(each => each.id).toSorted()).toEqual([
      "filter:output-0",
      "limit:output-0",
      "scan:output-0",
      "sort:output-0",
    ]);
    expect(shown.reads.map(each => each.id).toSorted()).toEqual([
      "filter->limit:0",
      "filter->sort:0",
      "penguins->scan:fileName",
      "scan->filter:0",
    ]);
    expect(marksOf(diff)).toEqual({
      sort: "added",
      "sort:output-0": "added",
      "filter->sort:0": "added",
      limit: "removed",
      "limit:output-0": "removed",
      "filter->limit:0": "removed",
      filter: "changed",
    });
  });

  it("puts a resource that was taken off back where it stood, marked, and marks a result whose keeping changed", () => {
    const after = changed(content => {
      content.versions = [];
      content.reads = content.reads.filter(each => each.resource !== "penguins");
      content.externalResources = [externalResource("repo", 21, "9f3b2c1")];
      keep(content, "limit:output-0");
    });
    const diff = diffContent(before, after);

    const shown = shownWith(diff);

    expect(shown.versions).toEqual(before.versions);
    expect(shown.reads.map(each => each.id)).toContain("penguins->scan:fileName");
    expect(marksOf(diff)).toEqual({
      penguins: "removed",
      "penguins->scan:fileName": "removed",
      repo: "added",
      "limit:output-0": "changed",
    });
  });

  it("puts a version of a result that was taken off back where it stood, with the reads of it, marked", () => {
    const counts = resultVersion("counts", 40, 3);
    const reading = changed(content => {
      content.resultVersions = [counts];
      content.reads.push(readResultVersion("counts", "limit", 0));
    });
    const diff = diffContent(reading, before);

    const shown = shownWith(diff);

    expect(shown.resultVersions).toEqual([counts]);
    expect(shown.reads.map(each => each.id)).toContain("counts->limit:0");
    expect(marksOf(diff)).toEqual({ counts: "removed", "counts->limit:0": "removed" });
  });
});

describe("sameValue", () => {
  it.each([
    [{ a: 1, b: [1, { c: "x" }] }, { b: [1, { c: "x" }], a: 1 }, true],
    [[1, 2], [2, 1], false],
    [{ a: 1 }, { a: 1, b: undefined }, true],
    [{ a: null }, { a: undefined }, false],
    ["1", 1, false],
  ])("compares %j with %j as %s", (a, b, same) => {
    expect(sameValue(a, b)).toBe(same);
  });
});
