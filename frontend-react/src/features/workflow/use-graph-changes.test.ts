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

import { act, renderHook } from "@testing-library/react";
import { useSyncExternalStore } from "react";
import { describe, expect, it, vi } from "vitest";
import { underEverything } from "@/lib/resource-graph/places";
import { WorkflowDocument, writeContent } from "@/lib/workflow/document";
import { emptyContent, type WorkflowContent } from "@/lib/workflow/model";
import type { Collaborator } from "@/lib/workflow/presence";
import { operation, operatorMetadata, read, readFile, version, workflowContent } from "@/testing/workflow";
import { useGraphChanges } from "./use-graph-changes";

const schemas = new Map(operatorMetadata.operators.map(schema => [schema.operatorType, schema]));

type Options = Parameters<typeof useGraphChanges>[0];

/** The changes of a workflow's canvas, given what its document holds as an editor gives it: anew after each change. */
function useChangesOf(document: WorkflowDocument, options: Omit<Options, "document" | "content">) {
  const content = useSyncExternalStore(document.subscribe, document.content);
  return useGraphChanges({ ...options, document, content });
}

/** The changes made on the canvas of a workflow that holds this, with the operations held by someone else. */
function renderChanges(content: WorkflowContent, held: Options["held"] = new Map()) {
  const document = new WorkflowDocument();
  writeContent(document.doc, content);
  const onAdded = vi.fn<(id: string) => void>();
  const onPut = vi.fn<(id: string) => void>();
  const onRefused = vi.fn<(problem: string) => void>();
  const { result } = renderHook(() => useChangesOf(document, { schemas, held, onAdded, onPut, onRefused }));
  return { document, result, onAdded, onPut, onRefused };
}

const scan = operation("CSVFileScan", "scan");
const filter = operation("Filter", "filter");
const penguins = version("penguins", 7, 1);

/** The id that a read or a node put on the workflow is given, whichever it is: a string. */
const someId = expect.any(String) as string;

describe("useGraphChanges", () => {
  it("reads a result at once into the one input of an operation that is free for it", () => {
    const { document, result, onRefused } = renderChanges(workflowContent([scan, filter]));

    act(() => result.current.editing.onRead("scan:output-0", "filter"));

    expect(document.content().reads).toEqual([
      { id: someId, resource: "scan:output-0", operation: "filter", port: "input-0" },
    ]);
    expect(result.current.reading).toBeUndefined();
    expect(onRefused).not.toHaveBeenCalled();
  });

  it("waits, where several inputs are free, for the one chosen, and reads into that one", () => {
    const { document, result } = renderChanges(workflowContent([scan, operation("HashJoin", "join")]));

    act(() => result.current.editing.onRead("scan:output-0", "join"));
    expect(document.content().reads).toEqual([]);
    expect(result.current.reading).toEqual({
      resource: "scan:output-0",
      what: "the result of CSV File Scan",
      operation: "join",
      operationName: "Hash Join",
      ports: [
        { port: "input-0", label: "left", file: false },
        { port: "input-1", label: "right", file: false },
      ],
    });

    act(() => result.current.read("input-1"));
    expect(document.content().reads).toEqual([
      { id: someId, resource: "scan:output-0", operation: "join", port: "input-1" },
    ]);
    expect(result.current.reading).toBeUndefined();
  });

  it("waits for the file of a version that is read into a setting naming a file, and reads the file chosen", () => {
    const { document, result } = renderChanges(workflowContent([scan], [], [penguins]));

    act(() => result.current.editing.onRead("penguins", "scan"));
    expect(document.content().reads).toEqual([]);
    expect(result.current.reading).toEqual({
      resource: "penguins",
      what: "this version",
      version: penguins,
      operation: "scan",
      operationName: "CSV File Scan",
      ports: [{ port: "setting:fileName", label: "File", file: true }],
    });

    act(() => result.current.read("setting:fileName", "adelie.csv"));
    expect(document.content().reads).toEqual([
      { id: someId, resource: "penguins", operation: "scan", port: "setting:fileName", file: "adelie.csv" },
    ]);
    expect(result.current.reading).toBeUndefined();
  });

  it("gives up a read that waits for its port once someone removes the operation, even when an undo brings it back", () => {
    const { document, result } = renderChanges(workflowContent([scan, operation("HashJoin", "join")]));
    act(() => result.current.editing.onRead("scan:output-0", "join"));
    expect(result.current.reading).toMatchObject({ resource: "scan:output-0", operation: "join" });

    act(() => document.remove(["join"]));
    expect(result.current.reading).toBeUndefined();

    act(() => document.undo());
    expect(document.content().operations.map(each => each.id)).toEqual(["join", "scan"].toSorted());
    expect(result.current.reading).toBeUndefined();
  });

  it("draws nothing of a read that waits for its port when it is cancelled", () => {
    const { document, result } = renderChanges(workflowContent([scan, operation("HashJoin", "join")]));

    act(() => result.current.editing.onRead("scan:output-0", "join"));
    act(() => result.current.cancel());

    expect(result.current.reading).toBeUndefined();
    expect(document.content().reads).toEqual([]);
  });

  it("refuses a read that would close a cycle, says why, and changes nothing", () => {
    const limit = operation("Limit", "limit", { limit: 5 });
    const { document, result, onRefused } = renderChanges(
      workflowContent([scan, filter, limit], [read("scan", "filter"), read("filter", "limit")])
    );
    const before = document.content();

    act(() => result.current.editing.onRead("limit:output-0", "filter"));

    expect(onRefused).toHaveBeenCalledExactlyOnceWith("That would close a cycle: Filter → Limit → Filter.");
    expect(document.content()).toBe(before);
    expect(result.current.reading).toBeUndefined();
  });

  it("refuses a read into an operation that has no input or setting free for what is read", () => {
    const { document, result, onRefused } = renderChanges(
      workflowContent([scan, filter], [readFile("penguins", "scan", "adelie.csv")], [penguins, version("v2", 7, 2)])
    );
    const before = document.content();

    // A scan reads no result, a filter no version, and a scan that reads a file already reads no other.
    act(() => result.current.editing.onRead("filter:output-0", "scan"));
    act(() => result.current.editing.onRead("penguins", "filter"));
    act(() => result.current.editing.onRead("v2", "scan"));

    expect(onRefused.mock.calls).toEqual([
      ["CSV File Scan has no input or setting free to read the result of Filter."],
      ["Filter has no input or setting free to read this version."],
      ["CSV File Scan has no input or setting free to read this version."],
    ]);
    expect(document.content()).toBe(before);
  });

  it("puts a version under everything on the workflow, and shows the one already there instead of a second", () => {
    const { document, result, onPut } = renderChanges(
      workflowContent([scan], [readFile("penguins", "scan", "adelie.csv")], [penguins])
    );
    const under = underEverything(document.content());

    act(() => result.current.put({ kind: "version", rid: 7, vno: 2 }));
    const put = document.content().versions.find(each => each.vno === 2);
    expect(put).toEqual({ id: someId, rid: 7, vno: 2, position: under });
    expect(onPut).toHaveBeenLastCalledWith(put?.id);

    act(() => result.current.put({ kind: "version", rid: 7, vno: 1 }));
    expect(onPut).toHaveBeenLastCalledWith("penguins");
    expect(
      document
        .content()
        .versions.map(each => each.vno)
        .toSorted()
    ).toEqual([1, 2]);
  });

  it("puts a version of a result a workflow keeps on the workflow once, apart from a version of the same numbers", () => {
    const { document, result, onPut } = renderChanges(workflowContent([scan], [], [penguins]));
    const under = underEverything(document.content());

    act(() => result.current.put({ kind: "result-version", rid: 7, vno: 1 }));
    const [put] = document.content().resultVersions;
    expect(put).toEqual({ id: someId, rid: 7, vno: 1, position: under });
    expect(put.id).toMatch(/^result-version-/);
    expect(onPut).toHaveBeenLastCalledWith(put.id);
    // The version of a dataset with the same numbers is another node.
    expect(document.content().versions).toEqual([penguins]);

    act(() => result.current.put({ kind: "result-version", rid: 7, vno: 1 }));
    expect(document.content().resultVersions).toEqual([put]);
    expect(onPut).toHaveBeenLastCalledWith(put.id);
  });

  it("puts an external resource at a commit on the workflow once", () => {
    const { document, result, onPut } = renderChanges(emptyContent);
    const node = { rid: 40, name: "brainglobe-utils", revision: "0123456789abcdef" };
    const utils = { kind: "external-resource" as const, ...node };

    act(() => result.current.put(utils));
    const [put] = document.content().externalResources;
    expect(put).toEqual({ id: someId, ...node, position: underEverything(emptyContent) });
    expect(onPut).toHaveBeenLastCalledWith(put.id);

    act(() => result.current.put(utils));
    expect(document.content().externalResources).toEqual([put]);
    expect(onPut).toHaveBeenCalledTimes(2);
    expect(onPut).toHaveBeenLastCalledWith(put.id);

    // Another commit of the same repository is another resource.
    act(() => result.current.put({ ...utils, revision: "fedcba9876543210" }));
    expect(document.content().externalResources).toHaveLength(2);
  });

  it("adds an operation that reads the result it is added from, after it, and opens its card", () => {
    const { document, result, onAdded } = renderChanges(workflowContent([scan]));

    act(() => result.current.addFrom("scan:output-0"));
    expect(result.current.adding).toEqual({ result: "CSV File Scan" });

    act(() => result.current.add("Filter"));
    const added = document.content().operations.find(each => each.operatorType === "Filter");
    expect(added).toBeDefined();
    expect(onAdded).toHaveBeenCalledExactlyOnceWith(added?.id);
    expect(document.content().reads).toEqual([
      { id: someId, resource: "scan:output-0", operation: added?.id, port: "input-0" },
    ]);
    expect(
      document
        .content()
        .results.map(each => each.id)
        .toSorted()
    ).toEqual([`${added?.id}:output-0`, "scan:output-0"].toSorted());
    const scanResult = document.content().results.find(each => each.id === "scan:output-0");
    expect(added?.position.x).toBeGreaterThan(scanResult?.position.x ?? Infinity);
    expect(result.current.adding).toBeUndefined();
  });

  it("adds an operation that reads a file of the version it is added from, once a file is chosen", () => {
    const { document, result, onAdded } = renderChanges(workflowContent([], [], [penguins]));

    act(() => result.current.addFrom("penguins"));
    expect(result.current.adding).toEqual({ version: penguins });
    // Without a file, nothing is added.
    act(() => result.current.add("CSVFileScan"));
    expect(document.content().operations).toEqual([]);
    expect(result.current.adding).toBeUndefined();

    act(() => result.current.addFrom("penguins"));
    act(() => result.current.add("CSVFileScan", "adelie.csv"));
    const [added] = document.content().operations;
    expect(added.operatorType).toBe("CSVFileScan");
    expect(document.content().reads).toEqual([
      { id: someId, resource: "penguins", operation: added.id, port: "setting:fileName", file: "adelie.csv" },
    ]);
    expect(onAdded).toHaveBeenCalledExactlyOnceWith(added.id);
  });

  it("gives up adding from a version once someone removes it, even when an undo brings it back", () => {
    const { document, result } = renderChanges(workflowContent([], [], [penguins]));
    act(() => result.current.addFrom("penguins"));
    expect(result.current.adding).toEqual({ version: penguins });

    act(() => document.remove(["penguins"]));
    expect(result.current.adding).toBeUndefined();

    act(() => document.undo());
    expect(document.content().versions.map(each => each.id)).toEqual(["penguins"]);
    expect(result.current.adding).toBeUndefined();
  });

  it("adds an operation dropped on the canvas where it was dropped, with a result for each of its outputs", () => {
    const { document, result, onAdded } = renderChanges(emptyContent);

    act(() => result.current.editing.onAddOperation("Split", { x: 120, y: 80 }));

    const [split] = document.content().operations;
    expect(split).toMatchObject({ operatorType: "Split", name: "Split", position: { x: 120, y: 80 } });
    expect(
      document
        .content()
        .results.map(each => each.id)
        .toSorted()
    ).toEqual([`${split.id}:output-0`, `${split.id}:output-1`]);
    expect(onAdded).toHaveBeenCalledExactlyOnceWith(split.id);
  });

  it("adds an operator chosen from the menu under everything on the workflow", () => {
    const { document, result, onAdded } = renderChanges(workflowContent([scan, filter], [read("scan", "filter")]));
    const bottom = Math.max(...document.content().results.map(each => each.position.y + 44));

    act(() => result.current.addOperator("Limit"));

    const added = document.content().operations.find(each => each.operatorType === "Limit");
    expect(added?.position.y).toBeGreaterThan(bottom);
    expect(document.content().reads).toHaveLength(1);
    expect(onAdded).toHaveBeenCalledExactlyOnceWith(added?.id);
  });

  it("deletes what is chosen but the operations someone else holds, with what reads the results it takes away", () => {
    const grace: Collaborator = {
      clientId: 2,
      name: "Grace",
      color: 2,
      selection: ["filter"],
      editing: { operatorId: "filter", since: 1 },
    };
    const { document, result } = renderChanges(
      workflowContent([scan, filter], [read("scan", "filter")]),
      new Map([["filter", grace]])
    );

    act(() => result.current.editing.onDelete(["scan", "filter"]));

    expect(document.content().operations.map(each => each.id)).toEqual(["filter"]);
    expect(document.content().results.map(each => each.id)).toEqual(["filter:output-0"]);
    expect(document.content().reads).toEqual([]);
  });

  it("places each operation after what it reads when the workflow is arranged", () => {
    const content = workflowContent([scan, filter], [read("scan", "filter")]);
    const backwards = {
      ...content,
      operations: content.operations.map(each => ({ ...each, position: { x: each.id === "scan" ? 900 : 0, y: 0 } })),
    };
    const { document, result } = renderChanges(backwards);

    act(() => result.current.arrange());

    const x = (id: string) => document.content().operations.find(each => each.id === id)?.position.x ?? NaN;
    expect(x("scan")).toBeLessThan(x("filter"));
  });
});
