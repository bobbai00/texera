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

import { describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import {
  externalResource,
  note,
  operation,
  piece,
  read,
  readCode,
  readFile,
  readParameter,
  readResultVersion,
  resultVersion,
  version,
  workflowContent,
} from "@/testing/workflow";
import { freshPiece, pieceOf } from "./clipboard";
import { codeProperty } from "./code";
import {
  applyChanges,
  isAt,
  keepRules,
  lineageOf,
  progressOf,
  readContent,
  refusalOf,
  WorkflowDocument,
  writeContent,
} from "./document";
import {
  codePort,
  defaultSettings,
  emptyContent,
  type NoteComment,
  type OperationNode,
  placesOf,
  type Read,
  settingPort,
  type WorkflowContent,
} from "./model";

const scan = operation("CSVFileScan", "scan");
const filter = operation("Filter", "filter", { predicates: [{ attribute: "mass", condition: ">", value: "3600" }] });
const limit = operation("Limit", "limit", { limit: 10 });
const penguins = version("penguins", 7, 1);
const resnet = version("resnet", 9, 3);
const repo = externalResource("repo", 21, "9f3b2c1");
/** Version 3 of a result another workflow keeps. */
const counts = resultVersion("counts", 40, 3);
/** A UDF whose code declares a parameter that takes the weights of a model. */
const udf = operation("PythonUDFV2", "udf", {
  [codeProperty]: "yield tuple_\n",
  uiParameters: [{ attribute: { attributeName: "weights", attributeType: "string" }, value: "", inputType: "model" }],
});

const fromAda: NoteComment = {
  content: "Use cm",
  creationTime: "2026-11-18T10:00:00.000Z",
  creatorName: "Ada",
  creatorID: 1,
};
const fromGrace: NoteComment = {
  content: "Agreed",
  creationTime: "2026-11-18T10:05:00.000Z",
  creatorName: "Grace",
  creatorID: 2,
};
const fromAlan: NoteComment = {
  content: "And grams",
  creationTime: "2026-11-18T10:05:00.000Z",
  creatorName: "Alan",
  creatorID: 3,
};

/** The penguins' file of version 1 scanned, filtered and limited. */
const pipelineContent = (): WorkflowContent =>
  workflowContent(
    [scan, filter, limit],
    [readFile("penguins", "scan", "penguins.csv"), read("scan", "filter"), read("filter", "limit")],
    [penguins]
  );

/** A document filled with a workflow, as the shared editing service fills one. */
function writtenAs(content: WorkflowContent): Y.Doc {
  const doc = new Y.Doc();
  writeContent(doc, content);
  return doc;
}

/** The pipeline as a person's canvas holds it, of which nothing is theirs to undo yet. */
const pipeline = () => new WorkflowDocument(writtenAs(pipelineContent()));

/**
 * The pipeline with what else there is to read and to read into: a model and a repository, the UDF, and a second scan
 * that reads no file yet.
 */
const workshop = () =>
  new WorkflowDocument(
    writtenAs({
      ...workflowContent([scan, filter, limit, udf, operation("CSVFileScan", "adelie")], pipelineContent().reads, [
        penguins,
        resnet,
      ]),
      externalResources: [repo],
    })
  );

/** The pipeline, with a sample of the scan's result beside the filter. */
const sampledContent = (): WorkflowContent =>
  workflowContent(
    [scan, filter, limit, { ...operation("Limit", "sample"), name: "Sample" }],
    [...pipelineContent().reads, read("scan", "sample")],
    [penguins]
  );

const ids = (nodes: readonly { id: string }[]) => nodes.map(node => node.id);
const byId = (a: { id: string }, b: { id: string }) => (a.id < b.id ? -1 : 1);
const operationOf = (document: WorkflowDocument, id: string) =>
  document.content().operations.find(each => each.id === id);

/** Another person's copy of a document as it is now: neither hears of what the other changes until they exchange. */
function copyOf(document: WorkflowDocument): WorkflowDocument {
  const other = new WorkflowDocument();
  Y.applyUpdate(other.doc, Y.encodeStateAsUpdate(document.doc));
  return other;
}

/** Each of two copies hears of what was changed in the other. */
function exchange(a: WorkflowDocument, b: WorkflowDocument): void {
  Y.applyUpdate(b.doc, Y.encodeStateAsUpdate(a.doc));
  Y.applyUpdate(a.doc, Y.encodeStateAsUpdate(b.doc));
}

/** A second person's copy of a document, kept in step with it in both directions. */
function coEditorOf(document: WorkflowDocument): WorkflowDocument {
  const other = copyOf(document);
  document.doc.on("update", (update: Uint8Array, origin: unknown) => {
    if (origin !== "sync") Y.applyUpdate(other.doc, update, "sync");
  });
  other.doc.on("update", (update: Uint8Array, origin: unknown) => {
    if (origin !== "sync") Y.applyUpdate(document.doc, update, "sync");
  });
  return other;
}

/** Waits until the next change is a step of its own to undo: changes made within a moment of each other are one. */
const apart = () => new Promise(resolve => setTimeout(resolve, 350));

/** What someone outside the room read of it a moment ago, and what they made of their copy since. */
function edited(content: WorkflowContent, edit: (copy: WorkflowContent) => WorkflowContent) {
  const base = structuredClone(content);
  return { base, next: edit(structuredClone(base)) };
}

/** A room as the shared editing service keeps one: filled with a workflow, and kept to its rules from then on. */
function roomOf(content: WorkflowContent): Y.Doc {
  const room = writtenAs(content);
  keepRules(room);
  return room;
}

/** The last change a room refused, as every canvas in it reads it. */
function refusedIn(room: Y.Doc) {
  const canvas = new WorkflowDocument(room);
  const refused = canvas.refused();
  canvas.destroy();
  return refused;
}

/** A note on the pipeline, below it, with its first comment. */
const noteBy = (comment: NoteComment) => note("note", { x: 0, y: 300 }, comment);

/** Someone who comes into a room: their canvas holds what the room holds. */
function enter(room: Y.Doc): WorkflowDocument {
  const person = new WorkflowDocument();
  Y.applyUpdate(person.doc, Y.encodeStateAsUpdate(room));
  return person;
}

/** The room hears what each person changed, one after another, and then each of them hears what it holds. */
function sync(room: Y.Doc, ...people: WorkflowDocument[]): void {
  for (const person of people) Y.applyUpdate(room, Y.encodeStateAsUpdate(person.doc, Y.encodeStateVector(room)));
  for (const person of people) Y.applyUpdate(person.doc, Y.encodeStateAsUpdate(room, Y.encodeStateVector(person.doc)));
}

describe("WorkflowDocument", () => {
  it("gives back the workflow that was written into it, each part in the order of its ids", () => {
    const content: WorkflowContent = {
      ...pipelineContent(),
      externalResources: [repo],
      notes: [note("note", { x: 0, y: 300 }, fromAda)],
      settings: { dataTransferBatchSize: 100, executionMode: "MATERIALIZED" },
    };

    const document = new WorkflowDocument(writtenAs(content));

    expect(document.content()).toEqual({
      ...content,
      results: content.results.toSorted(byId),
      operations: content.operations.toSorted(byId),
      reads: content.reads.toSorted(byId),
    });
    expect(readContent(document.doc)).toEqual(document.content());
  });

  it("holds the empty workflow before one is written into it", () => {
    const document = new WorkflowDocument();

    expect(document.content()).toEqual(emptyContent);
    expect(document.refused()).toBeUndefined();
  });

  it("returns the same content object until something changes", () => {
    const document = pipeline();
    const before = document.content();

    expect(document.content()).toBe(before);
    document.patchOperation("limit", { name: "First ten" });

    expect(document.content()).not.toBe(before);
    expect(operationOf(document, "limit")?.name).toBe("First ten");
  });

  it("tells its listeners of every change, its own and anyone's, until they stop listening", () => {
    const document = pipeline();
    const other = coEditorOf(document);
    const listener = vi.fn();
    const stop = document.subscribe(listener);

    document.move({ scan: { x: 5, y: 5 } });
    expect(listener).toHaveBeenCalled();
    listener.mockClear();
    other.move({ filter: { x: 300, y: 5 } });
    expect(listener).toHaveBeenCalled();

    stop();
    listener.mockClear();
    document.move({ scan: { x: 9, y: 9 } });
    expect(listener).not.toHaveBeenCalled();
  });

  it("tells no one of anything once it stops following its document", () => {
    const document = pipeline();
    const other = coEditorOf(document);
    const listener = vi.fn();
    document.subscribe(listener);

    document.destroy();
    other.move({ scan: { x: 5, y: 5 } });

    expect(listener).not.toHaveBeenCalled();
  });

  describe("resources", () => {
    it("puts versions and external resources on the workflow", () => {
      const document = pipeline();

      expect(document.add({ versions: [resnet], externalResources: [repo] })).toBeUndefined();

      expect(document.content().versions).toEqual([penguins, resnet]);
      expect(document.content().externalResources).toEqual([repo]);
    });

    it("takes a resource off with every read of it, and leaves what read it", () => {
      const document = workshop();
      document.read(readCode("repo", "udf", "analysis.py"));

      document.remove(["penguins", "repo"]);

      expect(ids(document.content().versions)).toEqual(["resnet"]);
      expect(document.content().externalResources).toEqual([]);
      expect(ids(document.content().reads)).toEqual(["filter->limit:0", "scan->filter:0"]);
      expect(ids(document.content().operations)).toEqual(["adelie", "filter", "limit", "scan", "udf"]);
    });

    it("puts a version of a result on the workflow, reads it into a data port, and takes it off with its reads", () => {
      const document = pipeline();

      expect(document.add({ resultVersions: [counts] })).toBeUndefined();
      expect(document.read(readResultVersion("counts", "limit"))).toBeUndefined();

      expect(document.content().resultVersions).toEqual([counts]);
      expect(ids(document.content().reads)).toContain("counts->limit:0");
      document.remove(["counts"]);
      expect(document.content().resultVersions).toEqual([]);
      expect(ids(document.content().reads)).not.toContain("counts->limit:0");
      expect(ids(document.content().operations)).toEqual(["filter", "limit", "scan"]);
    });

    it("refuses a node whose id is on the workflow already, says why, and puts nothing on", () => {
      const document = pipeline();
      const before = document.content();

      expect(document.add({ versions: [version("scan", 9, 3)] })).toBe("Two things on the workflow are scan.");

      expect(document.content()).toBe(before);
    });
  });

  describe("operations", () => {
    it("adds an operation with its results, its reads and its place, as one step to undo", () => {
      const document = pipeline();
      const before = document.content();
      const sorting = piece([operation("Sort", "sort")], [read("limit", "sort")], { sort: { x: 900, y: 0 } });

      expect(document.add(sorting)).toBeUndefined();

      expect(operationOf(document, "sort")).toEqual(sorting.operations[0]);
      expect(document.content().results).toContainEqual(sorting.results[0]);
      expect(document.content().reads).toContainEqual(read("limit", "sort"));
      document.undo();
      expect(document.content()).toEqual(before);
    });

    it("removes an operation with its results, the reads into it and the reads of what it makes", () => {
      const document = pipeline();

      document.remove(["filter"]);

      expect(ids(document.content().operations)).toEqual(["limit", "scan"]);
      expect(ids(document.content().results)).toEqual(["limit:output-0", "scan:output-0"]);
      expect(ids(document.content().reads)).toEqual(["penguins->scan:fileName"]);
    });

    it("removes a read and leaves what it joined", () => {
      const document = pipeline();

      document.remove(["scan->filter:0"]);

      expect(ids(document.content().reads)).toEqual(["filter->limit:0", "penguins->scan:fileName"]);
      expect(ids(document.content().operations)).toEqual(["filter", "limit", "scan"]);
      expect(ids(document.content().results)).toEqual(["filter:output-0", "limit:output-0", "scan:output-0"]);
    });

    it("removes a result only with the operation that makes it, and nothing for an id it does not have", () => {
      const document = pipeline();
      const listener = vi.fn();
      document.subscribe(listener);

      document.remove(["scan:output-0", "gone"]);

      expect(listener).not.toHaveBeenCalled();
      expect(ids(document.content().results)).toEqual(["filter:output-0", "limit:output-0", "scan:output-0"]);
      expect(document.history().canUndo).toBe(false);
    });

    it("renames an operation, and turns it off and on again", () => {
      const document = pipeline();

      document.patchOperation("limit", { name: "First ten", disabled: true });
      expect(operationOf(document, "limit")).toMatchObject({ name: "First ten", disabled: true });

      document.patchOperation("limit", { disabled: undefined });
      expect(operationOf(document, "limit")).not.toHaveProperty("disabled");
    });

    it("keeps no `disabled` of an operation turned on again, so that turning it off and on changes nothing", () => {
      const document = pipeline();
      const before = document.content();

      document.patchOperation("limit", { disabled: true });
      document.patchOperation("limit", { disabled: false });

      expect(operationOf(document, "limit")).not.toHaveProperty("disabled");
      expect(document.content()).toEqual(before);
    });

    it("keeps a result when the workflow is executed, or stops keeping it, and changes nothing that is so already", () => {
      const document = pipeline();
      const kept = () => document.content().results.find(each => each.id === "limit:output-0")?.kept;

      document.keep("limit:output-0", true);
      expect(kept()).toBe(true);

      const listener = vi.fn();
      document.subscribe(listener);
      document.keep("limit:output-0", true);
      document.keep("gone", true);
      expect(listener).not.toHaveBeenCalled();

      document.keep("limit:output-0", false);
      expect(kept()).toBe(false);
    });
  });

  describe("reads", () => {
    it("reads a result into a data port, a file into a setting, a version into a parameter and a file into the code", () => {
      const document = workshop();
      const reads = [
        read("limit", "udf"),
        readFile("penguins", "adelie", "adelie.csv"),
        readParameter("resnet", "udf", "weights"),
        readCode("repo", "udf", "analysis.py", "count_points"),
      ];

      for (const each of reads) expect(document.read(each)).toBeUndefined();

      expect(document.content().reads).toEqual(expect.arrayContaining(reads));
    });

    it.each<[string, Read, string]>([
      [
        "a version into a data port",
        { id: "penguins->filter:0", resource: "penguins", operation: "filter", port: "input-0" },
        "Filter reads only results and versions of results into input 1.",
      ],
      [
        "a result into a setting",
        { id: "scan->adelie:fileName", resource: "scan:output-0", operation: "adelie", port: settingPort("fileName") },
        "CSV File Scan reads a version of a dataset or a model into its setting fileName.",
      ],
      [
        "an external resource into a parameter",
        readParameter("repo", "udf", "weights"),
        "Python UDF reads a version of a dataset or a model into its parameter weights.",
      ],
      [
        "a file of a version into a parameter",
        { ...readParameter("resnet", "udf", "weights"), file: "weights.pt" },
        "Python UDF reads a whole version into its parameter weights, not a file of it.",
      ],
      [
        "a version into the code",
        { id: "resnet->udf:code", resource: "resnet", operation: "udf", port: codePort },
        "Python UDF reads its code from an external resource.",
      ],
      [
        "a second file into a setting",
        readFile("resnet", "scan", "labels.csv"),
        "CSV File Scan reads one resource into its setting fileName.",
      ],
      ["something into a port the operation does not have", read("scan", "filter", 1), "Filter has no port input-1."],
      ["what is not on the workflow", read("gone", "filter"), "Filter reads something that is not on the workflow."],
      [
        "a result of what reads from the reader (rule 5)",
        read("limit", "filter"),
        "That would close a cycle: Filter → Limit → Filter.",
      ],
      ["an operation's own result (rule 5)", read("filter", "filter"), "That would close a cycle: Filter → Filter."],
    ])("refuses a read of %s, says why, and changes nothing", (_, refused, problem) => {
      const document = workshop();
      const before = document.content();
      const listener = vi.fn();
      document.subscribe(listener);

      expect(document.read(refused)).toBe(problem);

      expect(document.content()).toBe(before);
      expect(listener).not.toHaveBeenCalled();
      expect(document.history().canUndo).toBe(false);
    });

    it("refuses a piece as a whole when one of its reads breaks a rule", () => {
      const document = pipeline();
      const before = document.content();
      const sorting = piece([operation("Sort", "sort")], [read("limit", "sort"), read("sort", "filter")]);

      expect(document.add(sorting)).toBe("That would close a cycle: Sort → Filter → Limit → Sort.");

      expect(document.content()).toBe(before);
    });

    it("refuses a piece whose operation is not in the shape the rules read, as one pasted from elsewhere may be", () => {
      const document = pipeline();
      const before = document.content();
      const portless = { ...operation("Sort", "sort"), inputPorts: undefined } as unknown as OperationNode;

      expect(document.add(piece([portless]))).toBe("Sort lists no input ports.");

      expect(document.content()).toBe(before);
    });
  });

  describe("notes", () => {
    it("starts a note at a place with its first comment, and adds replies after it", () => {
      const document = pipeline();

      expect(document.add({ notes: [noteBy(fromAda)] })).toBeUndefined();
      document.addComment("note", fromGrace);

      expect(document.content().notes).toEqual([note("note", { x: 0, y: 300 }, fromAda, fromGrace)]);
    });

    it("changes what a comment says, removes one, and removes a note with its last comment", () => {
      const document = pipeline();
      document.add({ notes: [noteBy(fromAda)] });
      document.addComment("note", fromGrace);
      const comments = () => document.content().notes[0]?.comments;

      document.editComment("note", fromGrace, "Use mm");
      expect(comments()).toEqual([fromAda, { ...fromGrace, content: "Use mm" }]);

      document.removeComment("note", fromAda);
      expect(comments()).toEqual([{ ...fromGrace, content: "Use mm" }]);

      document.removeComment("note", fromGrace);
      expect(document.content().notes).toEqual([]);
    });

    it("moves a note and removes it as it does any node", () => {
      const document = pipeline();
      document.add({ notes: [noteBy(fromAda)] });

      document.move({ note: { x: 40, y: 400 } });
      expect(document.content().notes[0]?.position).toEqual({ x: 40, y: 400 });

      document.remove(["note"]);
      expect(document.content().notes).toEqual([]);
    });
  });

  describe("settings", () => {
    it("sets one setting of an operation, and clears one", () => {
      const document = pipeline();

      document.setSetting("limit", "limit", 25);
      document.setSetting("limit", "offset", 5);
      expect(operationOf(document, "limit")?.settings).toEqual({ ...limit.settings, limit: 25, offset: 5 });

      document.setSetting("limit", "offset", undefined);
      expect(operationOf(document, "limit")?.settings).toEqual({ ...limit.settings, limit: 25 });
    });

    it("takes the read into a parameter that no longer takes a version with it, as one step to undo", async () => {
      const document = workshop();
      document.read(readParameter("resnet", "udf", "weights"));
      await apart();
      const [weights] = udf.settings.uiParameters as { inputType?: string }[];
      const weighted = document.content();

      document.setSetting("udf", "uiParameters", [{ ...weights, inputType: undefined }]);
      expect(ids(document.content().reads)).not.toContain("resnet->udf:weights");

      document.undo();
      expect(document.content()).toEqual(weighted);
    });

    it("keeps an operation's code as text to type into, and saves it as the setting it is", () => {
      const document = workshop();
      const code = () => operationOf(document, "udf")?.settings[codeProperty];

      document.code("udf")?.insert(0, "# mine\n");
      expect(code()).toBe("# mine\nyield tuple_\n");

      // The code is typed, never set: a form that reports it changes nothing.
      document.setSetting("udf", codeProperty, "replaced");
      expect(code()).toBe("# mine\nyield tuple_\n");
      expect(document.code("scan")).toBeUndefined();
    });

    it("undoes what it types into code with the canvas's changes, and not what is typed in the code editor", () => {
      const document = workshop();

      document.code("udf")?.insert(0, "# mine\n");
      expect(document.history().canUndo).toBe(false);

      document.typeCode("udf", 0, "# weights\n");
      expect(document.code("udf")?.toJSON()).toBe("# weights\n# mine\nyield tuple_\n");
      document.undo();
      expect(document.code("udf")?.toJSON()).toBe("# mine\nyield tuple_\n");
    });

    it("changes the workflow's settings as one step to undo", () => {
      const document = pipeline();

      document.setSettings({ dataTransferBatchSize: 1000, executionMode: "MATERIALIZED" });
      expect(document.content().settings).toEqual({ dataTransferBatchSize: 1000, executionMode: "MATERIALIZED" });

      document.undo();
      expect(document.content().settings).toEqual(defaultSettings);
    });
  });

  describe("places", () => {
    it("moves nodes of every kind, and ignores the place of one that is not there", () => {
      const document = pipeline();
      document.add({ notes: [noteBy(fromAda)] });
      const places = {
        scan: { x: 40, y: 40 },
        "scan:output-0": { x: 120, y: 40 },
        penguins: { x: -200, y: 40 },
        note: { x: 0, y: 400 },
      };

      document.move({ ...places, gone: { x: 1, y: 1 } });

      expect(placesOf(document.content())).toMatchObject(places);
      expect(placesOf(document.content())).not.toHaveProperty("gone");
    });

    it("changes nothing when a node is moved to where it stands", () => {
      const document = pipeline();
      const listener = vi.fn();
      document.subscribe(listener);

      document.move({ scan: placesOf(document.content()).scan });

      expect(listener).not.toHaveBeenCalled();
      expect(document.history().canUndo).toBe(false);
    });
  });

  describe("undo and redo", () => {
    it("undoes and redoes this user's changes, one step at a time", async () => {
      const document = pipeline();
      const original = document.content();
      expect(document.history()).toEqual({ canUndo: false, canRedo: false });

      document.remove(["limit"]);
      await apart();
      document.patchOperation("scan", { disabled: true });
      expect(document.history()).toEqual({ canUndo: true, canRedo: false });

      document.undo();
      expect(operationOf(document, "scan")).not.toHaveProperty("disabled");
      expect(ids(document.content().operations)).toEqual(["filter", "scan"]);

      document.undo();
      expect(document.content()).toEqual(original);
      expect(document.history()).toEqual({ canUndo: false, canRedo: true });

      document.redo();
      expect(ids(document.content().operations)).toEqual(["filter", "scan"]);
      expect(ids(document.content().results)).toEqual(["filter:output-0", "scan:output-0"]);
    });

    it("does not undo someone else's change", () => {
      const mine = pipeline();
      const theirs = coEditorOf(mine);

      theirs.remove(["limit"]);

      expect(ids(mine.content().operations)).toEqual(["filter", "scan"]);
      expect(mine.history().canUndo).toBe(false);
      mine.undo();
      expect(ids(mine.content().operations)).toEqual(["filter", "scan"]);
    });

    it("undoes this user's change and keeps someone else's made since", () => {
      const mine = pipeline();
      const theirs = coEditorOf(mine);

      mine.setSetting("limit", "limit", 25);
      theirs.setSetting("scan", "hasHeader", false);
      mine.undo();

      expect(operationOf(theirs, "limit")?.settings.limit).toBe(10);
      expect(operationOf(mine, "scan")?.settings.hasHeader).toBe(false);
    });
  });

  describe("two people at once", () => {
    it("keeps both of two people's changes to different settings of one operation", () => {
      const mine = pipeline();
      const theirs = copyOf(mine);

      // Neither has heard of the other's change yet.
      mine.setSetting("scan", "hasHeader", false);
      theirs.setSetting("scan", "customDelimiter", ";");
      exchange(mine, theirs);

      expect(operationOf(mine, "scan")?.settings).toMatchObject({ hasHeader: false, customDelimiter: ";" });
      expect(theirs.content()).toEqual(mine.content());
    });

    it("keeps both of two comments made in one note at the same moment", () => {
      const mine = pipeline();
      mine.add({ notes: [noteBy(fromAda)] });
      const theirs = copyOf(mine);

      // Neither has heard of the other's comment yet.
      mine.addComment("note", fromGrace);
      theirs.addComment("note", fromAlan);
      exchange(mine, theirs);

      const [{ comments }] = mine.content().notes;
      expect(comments).toHaveLength(3);
      expect(comments).toEqual(expect.arrayContaining([fromAda, fromGrace, fromAlan]));
      expect(theirs.content()).toEqual(mine.content());
    });

    it("saves the same content whoever added an operation first", () => {
      const mine = new WorkflowDocument();
      const theirs = coEditorOf(mine);

      theirs.add(piece([operation("Limit", "b")]));
      mine.add(piece([operation("Limit", "a")]));

      expect(ids(mine.content().operations)).toEqual(["a", "b"]);
      expect(JSON.stringify(theirs.content())).toBe(JSON.stringify(mine.content()));
    });
  });

  describe("restoring and pasting", () => {
    it("restores an earlier workflow in place of what is there, as one step to undo", () => {
      const document = pipeline();
      const original = document.content();
      const earlier: WorkflowContent = {
        ...workflowContent(
          [scan, operation("Filter", "filter", { predicates: [] }), operation("Sort", "sort")],
          [readFile("penguins", "scan", "penguins.csv"), read("scan", "filter"), read("filter", "sort")],
          [penguins]
        ),
        externalResources: [repo],
        resultVersions: [counts],
        notes: [note("note", { x: 0, y: 300 }, fromAda)],
        settings: { dataTransferBatchSize: 1000 },
      };

      document.restore(earlier);

      expect(document.content()).toEqual(readContent(writtenAs(earlier)));
      document.undo();
      expect(document.content()).toEqual(original);
    });

    it("retypes only the letters of code that differ, in the text that is there, so whoever has it open stays in it", () => {
      const code = (text: string) => operation("PythonUDFV2", "udf", { [codeProperty]: text });
      const document = new WorkflowDocument(writtenAs(workflowContent([code("x = 1\nyield tuple_\n")])));
      const text = document.code("udf");
      const changes: unknown[] = [];
      text?.observe(event => changes.push(event.delta));

      document.restore(workflowContent([code("x = 2\nyield tuple_\n")]));

      expect(document.code("udf")).toBe(text);
      expect(text?.toJSON()).toBe("x = 2\nyield tuple_\n");
      expect(changes).toEqual([[{ retain: 4 }, { delete: 1 }, { insert: "2" }]]);
    });

    it("leaves someone else's change to a part that the restored workflow has the same", () => {
      const mine = pipeline();
      const theirs = copyOf(mine);
      const content = mine.content();
      const earlier = {
        ...content,
        operations: content.operations.filter(each => each.id !== "limit"),
        results: content.results.filter(each => each.operation !== "limit"),
        reads: content.reads.filter(each => each.operation !== "limit"),
      };

      // Neither has heard of the other's change yet.
      theirs.setSetting("scan", "hasHeader", false);
      mine.restore(earlier);
      exchange(mine, theirs);

      expect(ids(mine.content().operations)).toEqual(["filter", "scan"]);
      expect(operationOf(mine, "scan")?.settings).toMatchObject({ hasHeader: false });
    });

    it("puts a pasted piece on the workflow beside what it was copied from, as one step to undo", () => {
      const document = pipeline();
      const before = document.content();
      const pasted = freshPiece(pieceOf(before, ["filter", "limit"]), before);

      expect(document.add(pasted)).toBeUndefined();

      expect(document.content().operations).toEqual(expect.arrayContaining(pasted.operations));
      expect(document.content().results).toEqual(expect.arrayContaining(pasted.results));
      expect(document.content().reads).toEqual(expect.arrayContaining(pasted.reads));
      // The copy of the filter reads the scan's result, as the filter does.
      const copied = pasted.operations.find(each => each.operatorType === "Filter");
      expect(pasted.reads).toContainEqual(
        expect.objectContaining({ resource: "scan:output-0", operation: copied?.id })
      );
      document.undo();
      expect(document.content()).toEqual(before);
    });
  });

  describe("lineage and progress", () => {
    it("starts a lineage each time a document is filled, also from the same workflow", () => {
      const first = pipeline();
      const second = pipeline();

      expect(lineageOf(new WorkflowDocument().doc)).toBeUndefined();
      expect(lineageOf(first.doc)).toBeDefined();
      expect(lineageOf(second.doc)).not.toBe(lineageOf(first.doc));
      expect(second.content()).toEqual(first.content());
    });

    it("marks how far a document has come, to tell whether another is exactly there", () => {
      const mine = pipeline();
      const theirs = coEditorOf(mine);
      const mark = progressOf(theirs.doc);
      expect(isAt(mine.doc, mark)).toBe(true);

      // Something put in is beyond the mark, and so is something taken out.
      mine.patchOperation("limit", { name: "First ten" });
      expect(isAt(mine.doc, mark)).toBe(false);
      const renamed = progressOf(theirs.doc);
      expect(isAt(mine.doc, renamed)).toBe(true);
      mine.remove(["limit"]);
      expect(isAt(mine.doc, renamed)).toBe(false);
      expect(isAt(mine.doc, progressOf(theirs.doc))).toBe(true);
    });
  });
});

describe("applyChanges", () => {
  it("makes the changes of someone outside the room, as one change to everyone in it and no one's to undo", () => {
    const mine = pipeline();
    const theirs = coEditorOf(mine);
    const listener = vi.fn();
    theirs.subscribe(listener);
    const sorting = piece([operation("Sort", "sort")], [read("limit", "sort")], { sort: { x: 900, y: 0 } });
    const { base, next } = edited(mine.content(), copy => ({
      ...copy,
      operations: [
        ...copy.operations.map(each => (each.id === "limit" ? { ...each, name: "First five" } : each)),
        ...sorting.operations,
      ],
      results: [...copy.results, ...sorting.results],
      reads: [...copy.reads, ...sorting.reads],
    }));

    applyChanges(mine.doc, base, next, "agent");

    expect(listener).toHaveBeenCalledTimes(1);
    expect(theirs.content()).toEqual(readContent(mine.doc));
    expect(ids(theirs.content().operations)).toEqual(["filter", "limit", "scan", "sort"]);
    expect(operationOf(theirs, "sort")?.position).toEqual({ x: 900, y: 0 });
    expect(operationOf(theirs, "limit")?.name).toBe("First five");
    expect(theirs.content().results).toContainEqual(sorting.results[0]);
    expect(theirs.content().reads).toContainEqual(read("limit", "sort"));
    expect(mine.history().canUndo).toBe(false);
  });

  it("keeps what someone in the room changed since it was read, unless it changed the very same thing", () => {
    const mine = pipeline();
    const { base, next } = edited(mine.content(), copy => ({
      ...copy,
      operations: copy.operations.map(each =>
        each.id === "limit" ? { ...each, settings: { ...each.settings, limit: 5 } } : each
      ),
    }));
    // Meanwhile, in the room: the same setting, another setting of the same operation, another operation, and one more.
    mine.setSetting("limit", "limit", 7);
    mine.setSetting("limit", "label", "head");
    mine.patchOperation("filter", { name: "Heavy" });
    mine.add(piece([operation("Distinct", "distinct")], [], { distinct: { x: 0, y: 300 } }));

    applyChanges(mine.doc, base, next);

    expect(operationOf(mine, "limit")?.settings).toMatchObject({ limit: 5, label: "head" });
    expect(operationOf(mine, "filter")?.name).toBe("Heavy");
    expect(ids(mine.content().operations)).toContain("distinct");
    expect(ids(mine.content().results)).toContain("distinct:output-0");
  });

  it("removes what it removed with its results and reads, and leaves a node removed meanwhile removed", () => {
    const mine = pipeline();
    const { base, next } = edited(mine.content(), copy => ({
      ...copy,
      operations: copy.operations
        .filter(each => each.id !== "limit")
        .map(each => (each.id === "scan" ? { ...each, name: "Read" } : each)),
      results: copy.results.filter(each => each.operation !== "limit"),
      reads: copy.reads.filter(each => each.operation !== "limit"),
    }));
    mine.remove(["scan"]);

    applyChanges(mine.doc, base, next);

    expect(ids(mine.content().operations)).toEqual(["filter"]);
    expect(ids(mine.content().results)).toEqual(["filter:output-0"]);
    expect(mine.content().reads).toEqual([]);
    expect(mine.content().versions).toEqual([penguins]);
  });

  it("retypes code where it differs, so that someone typing elsewhere in it keeps their typing", () => {
    const code = (text: string) => operation("PythonUDFV2", "udf", { [codeProperty]: text });
    const mine = new WorkflowDocument(writtenAs(workflowContent([code("def a():\n    pass\n")])));
    const { base, next } = edited(mine.content(), copy => ({
      ...copy,
      operations: copy.operations.map(each => ({
        ...each,
        settings: { ...each.settings, [codeProperty]: "def a():\n    return 1\n" },
      })),
    }));
    mine.code("udf")?.insert(0, "# mine\n");

    applyChanges(mine.doc, base, next);

    expect(mine.code("udf")?.toJSON()).toBe("# mine\ndef a():\n    return 1\n");
  });

  it("puts on and takes off resources as it was given them, and leaves those put on meanwhile", () => {
    const mine = new WorkflowDocument(writtenAs({ ...pipelineContent(), versions: [penguins, resnet] }));
    const { base, next } = edited(mine.content(), copy => ({
      ...copy,
      versions: copy.versions.filter(each => each.id !== "resnet"),
      externalResources: [repo],
      resultVersions: [counts],
    }));
    mine.add({ versions: [version("adelie", 7, 2)] });

    applyChanges(mine.doc, base, next);

    expect(ids(mine.content().versions)).toEqual(["adelie", "penguins"]);
    expect(mine.content().externalResources).toEqual([repo]);
    expect(mine.content().resultVersions).toEqual([counts]);
  });

  it("changes the workflow's settings, and nothing at all when nothing changed", () => {
    const mine = pipeline();
    const listener = vi.fn();
    mine.subscribe(listener);
    const before = progressOf(mine.doc);
    const unchanged = edited(mine.content(), copy => copy);
    applyChanges(mine.doc, unchanged.base, unchanged.next);
    expect(isAt(mine.doc, before)).toBe(true);
    expect(listener).not.toHaveBeenCalled();

    const { base, next } = edited(mine.content(), copy => ({
      ...copy,
      settings: { ...copy.settings, dataTransferBatchSize: 50 },
    }));
    applyChanges(mine.doc, base, next);

    expect(mine.content().settings.dataTransferBatchSize).toBe(50);
    expect(isAt(mine.doc, before)).toBe(false);
  });

  it("leaves removed what someone else removed meanwhile: a node, a read into it, and its place", () => {
    const mine = pipeline();
    const { base, next } = edited(mine.content(), copy => ({
      ...copy,
      operations: copy.operations.map(each =>
        each.id === "limit" ? { ...each, name: "First ten", position: { x: 900, y: 0 } } : each
      ),
      reads: copy.reads.map(each => (each.id === "filter->limit:0" ? { ...each, port: "input-1" } : each)),
    }));
    // Meanwhile the limit goes, with the read of the filter's result into it.
    mine.remove(["limit"]);

    applyChanges(mine.doc, base, next);

    expect(ids(mine.content().operations)).not.toContain("limit");
    expect(ids(mine.content().reads)).not.toContain("filter->limit:0");
    expect(mine.doc.getMap("positions").has("limit")).toBe(false);
  });

  it("changes a note's comments one by one, keeping one someone else added meanwhile", () => {
    const mine = pipeline();
    mine.add({ notes: [noteBy(fromAda)] });
    const { base, next } = edited(mine.content(), copy => ({
      ...copy,
      notes: copy.notes.map(each => ({ ...each, comments: [{ ...fromAda, content: "Use mm" }] })),
    }));
    mine.addComment("note", fromGrace);

    applyChanges(mine.doc, base, next);

    expect(mine.content().notes[0]?.comments).toEqual([{ ...fromAda, content: "Use mm" }, fromGrace]);
  });
});

describe("refusalOf", () => {
  it("says why the room would refuse changes, and changes nothing", () => {
    const mine = pipeline();
    const before = progressOf(mine.doc);
    const { base, next } = edited(mine.content(), copy => ({
      ...copy,
      reads: [...copy.reads, read("limit", "filter")],
    }));

    expect(refusalOf(mine.doc, base, next)).toBe("That would close a cycle: Filter → Limit → Filter.");

    expect(isAt(mine.doc, before)).toBe(true);
  });

  it("finds nothing wrong with changes that keep the rules", () => {
    const mine = pipeline();
    const { base, next } = edited(mine.content(), copy => ({
      ...copy,
      operations: copy.operations.map(each => ({ ...each, name: `${each.name} again` })),
    }));

    expect(refusalOf(mine.doc, base, next)).toBeUndefined();
  });

  it("judges changes against the room as it is now, with what others changed since they were read", () => {
    const mine = new WorkflowDocument(writtenAs(sampledContent()));
    const { base, next } = edited(mine.content(), copy => ({
      ...copy,
      reads: [...copy.reads, read("sample", "filter")],
    }));
    expect(refusalOf(mine.doc, base, next)).toBeUndefined();

    // Meanwhile, in the room: the sample reads the limit's result too, which closes a cycle with the change.
    mine.read(read("limit", "sample"));

    expect(refusalOf(mine.doc, base, next)).toBe("That would close a cycle: Filter → Limit → Sample → Filter.");
  });
});

describe("keepRules", () => {
  it("takes back a change that breaks a rule, whoever made it, and says why in the room, and when", () => {
    const start = Date.now();
    const room = roomOf(pipelineContent());
    const { base, next } = edited(readContent(room), copy => ({
      ...copy,
      reads: [...copy.reads, read("limit", "filter")],
    }));

    applyChanges(room, base, next, "agent");

    expect(readContent(room)).toEqual(base);
    expect(refusedIn(room)?.message).toBe("That would close a cycle: Filter → Limit → Filter.");
    expect(refusedIn(room)?.at).toBeGreaterThanOrEqual(start);
  });

  it("takes back the change of two people that breaks a rule together, though each kept the rules alone", () => {
    const room = roomOf(sampledContent());
    const ada = enter(room);
    const grace = enter(room);

    // Neither has heard of the other's read yet, and neither read closes a cycle on its own.
    expect(ada.read(read("sample", "filter"))).toBeUndefined();
    expect(grace.read(read("limit", "sample"))).toBeUndefined();
    sync(room, ada, grace);

    expect(ids(readContent(room).reads)).toContain("sample->filter:0");
    expect(ids(readContent(room).reads)).not.toContain("limit->sample:0");
    expect(ada.content()).toEqual(readContent(room));
    expect(grace.content()).toEqual(readContent(room));
    // Everyone in the room is told why.
    expect(grace.refused()?.message).toBe("That would close a cycle: Sample → Filter → Limit → Sample.");
    expect(ada.refused()).toEqual(grace.refused());
  });

  it("takes back only the part of a change that breaks a rule, as of what someone changed while offline", () => {
    const room = roomOf(pipelineContent());
    const ada = enter(room);
    const grace = enter(room);
    const sort = operation("Sort", "sort");

    // Ada renames the limit and adds a sort of the filter's result, while Grace removes the filter.
    ada.patchOperation("limit", { name: "First ten" });
    expect(ada.add(piece([sort], [read("filter", "sort")]))).toBeUndefined();
    grace.remove(["filter"]);
    sync(room, grace);
    sync(room, ada);

    const kept = readContent(room);
    expect(kept.operations.find(each => each.id === "limit")?.name).toBe("First ten");
    expect(ids(kept.operations)).toEqual(["limit", "scan", "sort"]);
    expect(ids(kept.reads)).not.toContain("filter->sort:0");
    expect(refusedIn(room)?.message).toBe("Sort reads something that is not on the workflow.");
    expect(ada.content()).toEqual(kept);
  });

  it("takes back an operation that a client wrote in a shape the rules cannot read, with what it makes", () => {
    const room = roomOf(pipelineContent());
    const before = readContent(room);
    const sort = operation("Sort", "sort");

    // A client writes the document as it likes: here an operation with no settings, and the result it makes.
    room.transact(() => {
      room
        .getMap<Y.Map<unknown>>("operations")
        .set("sort", new Y.Map<unknown>(Object.entries({ ...sort, settings: null })));
      room
        .getMap<unknown>("results")
        .set("sort:output-0", { id: "sort:output-0", operation: "sort", port: "output-0", kept: false });
    }, "a client");

    expect(readContent(room)).toEqual(before);
    expect(refusedIn(room)?.message).toBe("Sort has no settings.");
  });

  it("checks no filling, and takes back only what breaks a rule anew, as of a workflow saved broken", () => {
    const broken = { ...pipelineContent(), reads: [...pipelineContent().reads, read("limit", "filter")] };
    const room = new Y.Doc();
    keepRules(room);

    writeContent(room, broken);
    expect(readContent(room).reads).toContainEqual(read("limit", "filter"));

    const person = enter(room);
    person.patchOperation("limit", { name: "First ten" });
    sync(room, person);

    expect(readContent(room).operations.find(each => each.id === "limit")?.name).toBe("First ten");
    expect(refusedIn(room)).toBeUndefined();
  });

  it("makes its take-backs with the origin it is given, so that whoever keeps the room can tell them from anyone's", () => {
    const room = writtenAs(pipelineContent());
    const takingBack = { by: "the room" };
    keepRules(room, takingBack);
    const origins: unknown[] = [];
    room.on("afterTransaction", (transaction: Y.Transaction) => origins.push(transaction.origin));
    const { base, next } = edited(readContent(room), copy => ({
      ...copy,
      reads: [...copy.reads, read("limit", "filter")],
    }));

    applyChanges(room, base, next, "agent");

    expect(origins).toEqual(["agent", takingBack]);
    expect(readContent(room)).toEqual(base);
  });

  it("keeps the rules no longer once it is stopped", () => {
    const room = writtenAs(pipelineContent());
    const stop = keepRules(room);
    stop();
    const { base, next } = edited(readContent(room), copy => ({
      ...copy,
      reads: [...copy.reads, read("limit", "filter")],
    }));

    applyChanges(room, base, next);

    expect(readContent(room).reads).toContainEqual(read("limit", "filter"));
    expect(refusedIn(room)).toBeUndefined();
  });
});
