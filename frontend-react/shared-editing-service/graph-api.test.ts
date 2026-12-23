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

import { http } from "msw";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import type { EditedWorkflow, Execution, WorkflowEdit, WorkflowGraph } from "@/lib/contract/gen/types.gen";
import { codeProperty } from "@/lib/workflow/code";
import { WorkflowDocument } from "@/lib/workflow/document";
import type { WorkflowContent } from "@/lib/workflow/model";
import { WorkflowRoom } from "@/lib/workflow/room";
import { admin, newcomer, reader, type TestUser } from "@/testing/fixtures";
import { db } from "@/testing/mock-api";
import { errorResponse } from "@/testing/mock-api/access";
import { addDataset } from "@/testing/mock-api/dataset";
import { addComputingUnit } from "@/testing/mock-api/execution";
import { askSharedEditing, openRooms, startSharedEditing } from "@/testing/mock-api/shared-editing";
import { addWorkflow } from "@/testing/mock-api/workflow";
import { server } from "@/testing/server";
import { signedInUserFor, signInAs } from "@/testing/sign-in";
import {
  externalResource,
  operation,
  read,
  readCode,
  readFile,
  readResultVersion,
  resultVersion,
  version,
  workflowContent,
} from "@/testing/workflow";

// A workflow's graph is read and changed here as an agent does it: the service is asked as the user whose token is
// presented, and works with the fake backend, while whoever is in the workflow's room meanwhile is there with the
// app's own WorkflowRoom. What a batch may say is in edit.test.ts.

const penguins = {
  columns: [
    { attributeName: "species", attributeType: "string" },
    { attributeName: "mass", attributeType: "integer" },
  ],
  rows: [
    { species: "Adelie", mass: 3750 },
    { species: "Gentoo", mass: 5000 },
    { species: "Chinstrap", mass: 3500 },
  ],
};
const columns = [
  { name: "species", type: "string" },
  { name: "mass", type: "integer" },
];
const heavy = { predicates: [{ attribute: "mass", condition: ">", value: "3600" }] };

let dataset: number;
/**
 * Version 1 of the penguins -> scan -> filter (mass > 3600) -> limit: two of the three penguins come out. Each part is
 * in the order of its ids, as a document gives it back.
 */
let saved: WorkflowContent;

beforeEach(() => {
  dataset = addDataset(db, {
    name: "penguins",
    versions: [{ name: "v1", files: { "penguins.csv": "species,mass\n" } }],
  }).did;
  db.files["/dataset/texera/penguins/v1/penguins.csv"] = penguins;
  saved = workflowContent(
    [operation("Filter", "filter", heavy), operation("Limit", "limit", { limit: 5 }), operation("CSVFileScan", "scan")],
    [read("filter", "limit"), readFile("penguins", "scan", "penguins.csv"), read("scan", "filter")],
    [version("penguins", dataset, 1)]
  );
});

/** Someone who opens a workflow: their document, and their place in its room, which they leave when the test ends. */
async function open(user: TestUser, workflowId: number) {
  signInAs(user);
  const document = new WorkflowDocument();
  const room = new WorkflowRoom(document, workflowId, user.name);
  onTestFinished(() => room.leave());
  room.enter();
  await vi.waitFor(() => expect(room.state().entry).toBe("entered"));
  return { document, room };
}

const bearer = (user: TestUser) => `Bearer ${signedInUserFor(user).token}`;
const ask = (user: TestUser, wid: number, method: string, body?: string) =>
  askSharedEditing({ method, path: `/rooms/${wid}/graph`, authorization: bearer(user), body });
const readGraph = async (user: TestUser, wid: number) => (await ask(user, wid, "GET")).body as WorkflowGraph;
const edit = (user: TestUser, wid: number, batch: WorkflowEdit) => ask(user, wid, "PATCH", JSON.stringify(batch));
const edited = async (user: TestUser, wid: number, batch: WorkflowEdit) =>
  (await edit(user, wid, batch)).body as EditedWorkflow;

const ids = (content: WorkflowContent) => content.operations.map(each => each.id);
const savedContent = (wid: number) =>
  JSON.parse(db.workflows.find(workflow => workflow.wid === wid)!.content) as WorkflowContent;

/** The first five, sorted: a new operation that reads the limit. */
const sorted: WorkflowEdit = {
  operations: [
    {
      id: "new1",
      operatorType: "Sort",
      settings: { attributes: [{ attribute: "mass", sortPreference: "DESC" }] },
      reads: { "input-0": [{ result: "limit" }] },
    },
  ],
};

describe("a workflow's graph", () => {
  it("is its resources, and its operations as the rows go through them, with what each reads and makes", async () => {
    const { wid } = addWorkflow(db, { name: "Heavy penguins", content: saved });

    expect(await readGraph(admin, wid)).toEqual({
      workflow: wid,
      resources: [{ id: "penguins", kind: "version", rid: dataset, vno: 1 }],
      operations: [
        {
          id: "scan",
          operatorType: "CSVFileScan",
          name: "CSV File Scan",
          settings: { fileEncoding: "UTF_8", customDelimiter: ",", hasHeader: true },
          reads: { "setting:fileName": [{ rid: dataset, vno: 1, file: "penguins.csv" }] },
          results: [{ id: "scan:output-0", kept: false, columns }],
        },
        {
          id: "filter",
          operatorType: "Filter",
          name: "Filter",
          settings: heavy,
          reads: { "input-0": [{ result: "scan:output-0" }] },
          results: [{ id: "filter:output-0", kept: false, columns }],
        },
        {
          id: "limit",
          operatorType: "Limit",
          name: "Limit",
          settings: { limit: 5 },
          reads: { "input-0": [{ result: "filter:output-0" }] },
          results: [{ id: "limit:output-0", kept: false, columns }],
        },
      ],
    } satisfies WorkflowGraph);
  });

  it("is what the room holds, saved or not", async () => {
    startSharedEditing({ saveDelayMs: 60_000 });
    const { wid } = addWorkflow(db, { name: "Heavy penguins", content: saved });
    const ada = await open(admin, wid);
    ada.document.remove(["limit"]);
    expect(ids(savedContent(wid))).toContain("limit");

    expect((await readGraph(admin, wid)).operations.map(each => each.id)).toEqual(["scan", "filter"]);
  });

  it("names each kind of resource as an operation reads it", async () => {
    const content: WorkflowContent = {
      ...workflowContent(
        [operation("Union", "union", {}, { x: 0, y: 0 })],
        [readResultVersion("counts", "union"), readCode("utils", "union", "src/union.py", "union")]
      ),
      resultVersions: [resultVersion("counts", 81, 2)],
      externalResources: [externalResource("utils", 21, "4bd7d1c")],
    };
    const { wid } = addWorkflow(db, { name: "Counts", content });

    const { resources, operations } = await readGraph(admin, wid);

    expect(resources).toEqual([
      { id: "counts", kind: "result-version", rid: 81, vno: 2 },
      { id: "utils", kind: "external-resource", rid: 21, name: "brainglobe-utils", revision: "4bd7d1c" },
    ]);
    expect(operations[0].reads).toEqual({
      // A version of a kept result is read by its id on the workflow, as a result is.
      "input-0": [{ result: "counts" }],
      code: [{ rid: 21, file: "src/union.py", symbol: "union" }],
    });
  });

  it("says what each operation that cannot be executed lacks, and which is left out", async () => {
    const content = workflowContent(
      [
        operation("Filter", "filter", { predicates: [{ attribute: "weight", condition: ">", value: "1" }] }),
        operation("Limit", "limit"),
        operation("CSVFileScan", "scan"),
        {
          ...operation("Sort", "sort", { attributes: [{ attribute: "mass", sortPreference: "ASC" }] }),
          disabled: true,
        },
      ],
      [
        readFile("penguins", "scan", "penguins.csv"),
        read("scan", "filter"),
        read("scan", "limit"),
        read("scan", "sort"),
      ],
      [version("penguins", dataset, 1)]
    );
    const { wid } = addWorkflow(db, { name: "Not ready", content });

    const { operations, notCompiled } = await readGraph(admin, wid);

    const problems = Object.fromEntries(operations.map(each => [each.id, each.problem]));
    // The limit has no limit, which its settings tell; that the filter's column is not there, only compiling finds.
    expect(problems).toEqual({
      scan: undefined,
      filter: expect.stringContaining("weight") as unknown,
      limit: "Limit is not set.",
      sort: undefined,
    });
    expect(operations.filter(each => each.disabled).map(each => each.id)).toEqual(["sort"]);
    expect(notCompiled).toBeUndefined();
  });

  it("is told without what compiling finds where the workflow could not be compiled, with why", async () => {
    server.use(http.post("/api/compile", () => errorResponse(503, "The compiling service is away.")));
    const { wid } = addWorkflow(db, { name: "Heavy penguins", content: saved });

    const { operations, notCompiled } = await readGraph(admin, wid);

    expect(notCompiled).toBe("The compiling service is away.");
    expect(operations.flatMap(each => each.results.map(result => result.columns))).toEqual([
      undefined,
      undefined,
      undefined,
    ]);
  });

  it("says which execution still has each result, and how many rows it has, unless it is a chart", async () => {
    const content = workflowContent(
      [operation("BarChart", "chart", { fields: "species", value: "mass" }), ...saved.operations],
      [...saved.reads, read("scan", "chart")],
      saved.versions
    );
    const { wid } = addWorkflow(db, { name: "Heavy penguins", content });
    const computingUnit = addComputingUnit(db, { name: "Small unit" }).cuid;
    const execute = () =>
      askSharedEditing({
        method: "POST",
        path: `/rooms/${wid}/executions`,
        authorization: bearer(admin),
        body: JSON.stringify({ computingUnit }),
      });
    const { eid } = (await execute()).body as Execution;
    // The service closes an execution a moment after it has ended, and knows what it kept from then on.
    db.executionRecords.find(each => each.eid === eid)!.closed = true;

    const holds = (graph: WorkflowGraph) =>
      Object.fromEntries(
        graph.operations.flatMap(each => each.results.map(({ id, execution, rows }) => [id, [execution, rows]]))
      );
    expect(holds(await readGraph(admin, wid))).toEqual({
      "scan:output-0": [undefined, undefined],
      "filter:output-0": [undefined, undefined],
      "limit:output-0": [eid, 2],
      "chart:output-0": [eid, undefined],
    });
    // Once the filter lets others through, what the limit kept no longer holds.
    const more = { predicates: [{ attribute: "mass", condition: ">", value: "1" }] };
    await edit(admin, wid, { operations: [{ id: "filter", settings: more }] });
    expect(holds(await readGraph(admin, wid))["limit:output-0"]).toEqual([undefined, undefined]);
  });
});

describe("a change of a workflow's graph", () => {
  it("is made in the room, where everyone sees it at once, keeps what changed meanwhile, and is saved", async () => {
    const { wid } = addWorkflow(db, {
      name: "Heavy penguins",
      content: saved,
      grants: [{ uid: reader.uid, privilege: "WRITE" }],
    });
    const ada = await open(admin, wid);
    ada.document.patchOperation("scan", { name: "Read the penguins" });

    const answer = await edited(reader, wid, sorted);

    const [made] = answer.operations;
    expect(answer).toEqual({
      workflow: wid,
      version: 2,
      operations: [
        {
          id: expect.stringMatching(/^Sort-operator-/) as string,
          writtenAs: "new1",
          operatorType: "Sort",
          name: "Sort",
          reads: { "input-0": [{ result: "limit:output-0" }] },
          results: [{ id: `${made.id}:output-0`, kept: false, columns }],
        },
      ],
      takenOff: [],
    } satisfies EditedWorkflow);
    await vi.waitFor(() => expect(ids(ada.document.content())).toContain(made.id));
    const content = ada.document.content();
    expect(content.operations.find(each => each.id === "scan")?.name).toBe("Read the penguins");
    expect(ada.document.refused()).toBeUndefined();
    expect(savedContent(wid)).toEqual(content);
  });

  it("tells what the workflow lacks since, of the operations it wrote and of those that lost what they read", async () => {
    const { wid } = addWorkflow(db, { name: "Heavy penguins", content: saved });

    const { operations, takenOff } = await edited(admin, wid, {
      operations: [
        { id: "new1", operatorType: "Limit" },
        { id: "scan", settings: { limit: 2 }, reads: { "setting:fileName": [] } },
      ],
      delete: ["filter"],
    });

    expect(operations.map(({ id, writtenAs, problem }) => [writtenAs ?? id, problem])).toEqual([
      ["new1", "Limit is not set."],
      ["scan", "File is not set."],
      ["limit", "An input reads nothing."],
    ]);
    // Nothing reads the version any more.
    expect(takenOff).toEqual([{ id: "penguins", kind: "version", rid: dataset, vno: 1 }]);
    expect(savedContent(wid).versions).toEqual([]);
  });

  it("is refused with its mistakes, changes nothing, and is told to nobody in the room", async () => {
    const { wid } = addWorkflow(db, { name: "Heavy penguins", content: saved });
    const ada = await open(admin, wid);

    // In the same batch, an operation that is right: the batch is taken whole, or not at all.
    const answer = await edit(admin, wid, {
      operations: [...sorted.operations!, { id: "filter", reads: { "input-0": [{ result: "limit" }] } }],
    });

    expect(answer).toEqual({
      status: 400,
      body: {
        code: "bad_request",
        message:
          "Nothing was changed: the batch has 1 mistake.\n- That would close a cycle: Filter → Limit → Filter.\n" +
          "Fix it and send the whole batch again.",
      },
    });
    expect(ada.document.content()).toEqual(saved);
    expect(ada.document.refused()).toBeUndefined();
    expect(savedContent(wid)).toEqual(saved);
  });

  it("keeps what an operation's code was made from through a change of its code, which others see as it is typed", async () => {
    const code = operation("PythonUDFV2", "densities", { [codeProperty]: "def densities():\n    pass\n" });
    const madeFrom = readCode("utils", "densities", "analysis.py", "calculate_densities");
    const { wid } = addWorkflow(db, {
      name: "Densities",
      content: {
        ...workflowContent([code], [madeFrom]),
        externalResources: [externalResource("utils", 21, "4bd7d1c")],
      },
    });
    const ada = await open(admin, wid);
    const typed = ada.document.code("densities")!;

    const recoded = "def densities():\n    return 2\n";
    await edit(admin, wid, { operations: [{ id: "densities", settings: { [codeProperty]: recoded } }] });

    await vi.waitFor(() => expect(typed.toJSON()).toBe(recoded));
    expect(savedContent(wid).reads).toEqual([madeFrom]);
  });

  it("opens a room nobody is in, saves the change, and lets go of the room", async () => {
    const workflow = addWorkflow(db, { name: "Heavy penguins", content: saved });

    const { version } = await edited(admin, workflow.wid, sorted);

    expect(version).toBe(2);
    expect(savedContent(workflow.wid).operations).toHaveLength(4);
    await vi.waitFor(() => expect(openRooms()).toEqual([]));
    // One that is refused leaves nothing to save.
    await edit(admin, workflow.wid, { delete: ["ghost"] });
    await vi.waitFor(() => expect(openRooms()).toEqual([]));
    expect(workflow.saves).toHaveLength(2);
  });

  it("is told as made where the backend says nothing of the workflow afterwards", async () => {
    const away = () => errorResponse(503, "The service is away.");
    server.use(http.get("/api/v1/workflows/:rid/versions", away), http.post("/api/compile", away));
    const { wid } = addWorkflow(db, { name: "Heavy penguins", content: saved });

    const { version, operations, notCompiled } = await edited(admin, wid, sorted);

    expect([version, notCompiled]).toEqual([undefined, "The service is away."]);
    expect(operations).toHaveLength(1);
    expect(savedContent(wid).operations).toHaveLength(4);
  });

  it("is saved in the name of whoever made it, though someone who only looks reads the workflow before it is", async () => {
    startSharedEditing({ saveDelayMs: 5000 });
    const { wid } = addWorkflow(db, {
      name: "Heavy penguins",
      content: saved,
      grants: [{ uid: reader.uid, privilege: "READ" }],
    });
    const ada = await open(admin, wid);
    ada.document.patchOperation("scan", { name: "Read the penguins" });

    // The reader reads the room once it holds Ada's change, long before the room would save it.
    await vi.waitFor(async () => expect((await readGraph(reader, wid)).operations[0].name).toBe("Read the penguins"));

    await vi.waitFor(() =>
      expect(savedContent(wid).operations.find(each => each.id === "scan")?.name).toBe("Read the penguins")
    );
    expect(ada.room.state().saveProblem).toBeUndefined();
  });
});

describe("the workflow's door", () => {
  it("lets someone who may only look read the workflow, and refuses their change", async () => {
    const { wid } = addWorkflow(db, {
      name: "Heavy penguins",
      content: saved,
      grants: [{ uid: reader.uid, privilege: "READ" }],
    });

    expect((await readGraph(reader, wid)).operations).toHaveLength(3);
    expect(await edit(reader, wid, sorted)).toEqual({
      status: 403,
      body: { code: "forbidden", message: "This user may only look at the workflow." },
    });
    expect(savedContent(wid)).toEqual(saved);
  });

  it("is closed to someone who may not open the workflow, or whom it is only public to, and to no one's token", async () => {
    const { wid } = addWorkflow(db, { name: "Heavy penguins", content: saved, isPublic: true });

    for (const method of ["GET", "PATCH"]) {
      expect(await ask(reader, wid, method, JSON.stringify(sorted))).toEqual({
        status: 403,
        body: { code: "forbidden", message: `Workflow ${wid} is not shared with this user.` },
      });
    }
    const unshared = addWorkflow(db, { name: "Own", content: saved }).wid;
    expect((await ask(newcomer, unshared, "GET")).status).toBeGreaterThanOrEqual(400);
    expect(await askSharedEditing({ method: "GET", path: `/rooms/${wid}/graph` })).toEqual({
      status: 401,
      body: { code: "unauthorized", message: "A token is needed." },
    });
  });

  it("refuses what is asked wrongly", async () => {
    const { wid } = addWorkflow(db, { name: "Heavy penguins", content: saved });

    expect(await ask(admin, wid, "PATCH", "{ not JSON")).toMatchObject({
      status: 400,
      body: { message: "The request is not JSON." },
    });
    for (const empty of [undefined, "{}", '{"operations":[],"delete":[]}']) {
      expect(await ask(admin, wid, "PATCH", empty)).toMatchObject({
        status: 400,
        body: { message: "The batch is empty: give operations to write, things to delete, or both." },
      });
    }
    expect(await ask(admin, wid, "DELETE")).toEqual({
      status: 405,
      body: { code: "not_allowed", message: "DELETE is not done here." },
    });
    expect(savedContent(wid)).toEqual(saved);
  });
});
