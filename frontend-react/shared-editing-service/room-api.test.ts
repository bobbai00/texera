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

import { describe, expect, it, onTestFinished, vi } from "vitest";
import { codeProperty } from "@/lib/workflow/code";
import { WorkflowDocument } from "@/lib/workflow/document";
import {
  codePort,
  type ExternalResourceNode,
  type Read,
  type WorkflowContent,
  type WorkflowPiece,
} from "@/lib/workflow/model";
import { WorkflowRoom } from "@/lib/workflow/room";
import { admin, newcomer, reader, type TestUser } from "@/testing/fixtures";
import { db } from "@/testing/mock-api";
import { askRoom, openRooms, startSharedEditing } from "@/testing/mock-api/shared-editing";
import { addWorkflow } from "@/testing/mock-api/workflow";
import { signedInUserFor, signInAs } from "@/testing/sign-in";
import {
  operation,
  piece,
  read,
  readFile,
  readResultVersion,
  resultVersion,
  version,
  workflowContent,
} from "@/testing/workflow";

// What someone who is not in a workflow's room asks of it over HTTP, as the agent does, is tested as it is used: the
// service is asked as the user whose token is presented, works with the fake backend, and whoever is in the room
// meanwhile is there with the app's own WorkflowRoom.

/**
 * Version 1 of the admin's penguins, a scan of its file, the heavier penguins and the first five of those:
 * version -> scan -> filter -> limit. Each part is in the order of its ids, as a document gives it back.
 */
const saved = workflowContent(
  [
    operation("Filter", "filter", { predicates: [{ attribute: "mass", condition: ">", value: "3600" }] }),
    operation("Limit", "limit", { limit: 5 }),
    operation("CSVFileScan", "scan"),
  ],
  [read("filter", "limit"), readFile("penguins", "scan", "penguins.csv"), read("scan", "filter")],
  [version("penguins", 3, 1)]
);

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

const ids = (content: WorkflowContent) => content.operations.map(each => each.id);
const savedContent = (wid: number) =>
  JSON.parse(db.workflows.find(workflow => workflow.wid === wid)!.content) as WorkflowContent;

const bearer = (user: TestUser) => `Bearer ${signedInUserFor(user).token}`;
const readRoom = (user: TestUser, wid: number) =>
  askRoom({ method: "GET", path: `/rooms/${wid}`, authorization: bearer(user) });
const change = (user: TestUser, wid: number, base: WorkflowContent, content: WorkflowContent) =>
  askRoom({
    method: "POST",
    path: `/rooms/${wid}/changes`,
    authorization: bearer(user),
    body: JSON.stringify({ base, content }),
  });
const contentOf = (answer: { body: unknown }) => (answer.body as { content: WorkflowContent }).content;

/** A workflow with a piece more, as the agent makes it: each part with the piece's after its own. */
const plus = (content: WorkflowContent, more: Partial<WorkflowPiece>): WorkflowContent => ({
  ...content,
  versions: [...content.versions, ...(more.versions ?? [])],
  externalResources: [...content.externalResources, ...(more.externalResources ?? [])],
  results: [...content.results, ...(more.results ?? [])],
  resultVersions: [...content.resultVersions, ...(more.resultVersions ?? [])],
  operations: [...content.operations, ...(more.operations ?? [])],
  reads: [...content.reads, ...(more.reads ?? [])],
  notes: [...content.notes, ...(more.notes ?? [])],
});

/** The first five, sorted: an operation that reads the limit's result, with the result it makes. */
const sorted = piece([operation("Sort", "sort")], [read("limit", "sort")], { sort: { x: 900, y: 0 } });
/** The first five read back into the filter that comes before them: a read that closes a cycle. */
const backwards = read("limit", "filter");
const cycle = "That would close a cycle: Filter → Limit → Filter.";

describe("the rooms' API, for someone outside the room", () => {
  it("reads what the room holds, saved or not", async () => {
    const { wid } = addWorkflow(db, { name: "Heavy penguins", content: saved });
    const ada = await open(admin, wid);
    ada.document.add(piece([operation("Distinct", "distinct")], [], { distinct: { x: 0, y: 300 } }));

    const answer = await readRoom(admin, wid);

    expect(answer.status).toBe(200);
    expect(answer.body).toMatchObject({ readonly: false });
    expect(contentOf(answer)).toEqual(ada.document.content());
    expect(ids(contentOf(answer))).toEqual(["distinct", "filter", "limit", "scan"]);
  });

  it("makes a change that keeps the rules in the room, where everyone sees it at once, keeps what changed meanwhile, and saves", async () => {
    const { wid } = addWorkflow(db, { name: "Heavy penguins", content: saved });
    const ada = await open(admin, wid);
    const base = contentOf(await readRoom(admin, wid));
    // Meanwhile Ada renames the scan.
    ada.document.patchOperation("scan", { name: "Read the penguins" });

    const answer = await change(admin, wid, base, plus(base, sorted));

    expect(answer.status).toBe(200);
    await vi.waitFor(() => expect(ids(ada.document.content())).toEqual(["filter", "limit", "scan", "sort"]));
    const content = ada.document.content();
    expect(content.operations.find(each => each.id === "scan")?.name).toBe("Read the penguins");
    expect(content.results.map(each => each.id)).toContain("sort:output-0");
    expect(content.reads).toContainEqual(read("limit", "sort"));
    expect(contentOf(answer)).toEqual(content);
    expect(ada.document.refused()).toBeUndefined();
    await vi.waitFor(() => expect(savedContent(wid)).toEqual(ada.document.content()));
  });

  it("refuses a change that would close a cycle, with why, changes nothing, and tells everyone in the room", async () => {
    const { wid } = addWorkflow(db, { name: "Heavy penguins", content: saved });
    const ada = await open(admin, wid);
    const base = contentOf(await readRoom(admin, wid));
    // In the same change, an operation that keeps the rules: the change is taken whole, or not at all.
    const content = plus(base, { ...sorted, reads: [...sorted.reads, backwards] });

    expect(await change(admin, wid, base, content)).toEqual({ status: 409, body: { error: cycle } });

    // Everyone in the room is told why, and the room holds what it held.
    await vi.waitFor(() => expect(ada.document.refused()?.message).toBe(cycle));
    expect(ada.document.content()).toEqual(saved);
    expect(contentOf(await readRoom(admin, wid))).toEqual(saved);
    expect(savedContent(wid)).toEqual(saved);
  });

  it("refuses a change that would break any other rule of the workflow's shape, in its words", async () => {
    const { wid } = addWorkflow(db, { name: "Heavy penguins", content: saved });
    const ada = await open(admin, wid);
    const base = contentOf(await readRoom(admin, wid));
    const into = (port: string): Read => ({ id: "into-scan", resource: "limit:output-0", operation: "scan", port });

    // A scan reads no result, and an operation comes with the results it makes.
    expect(await change(admin, wid, base, plus(base, { reads: [into("input-0")] }))).toEqual({
      status: 409,
      body: { error: "CSV File Scan has no port input-0." },
    });
    expect(await change(admin, wid, base, plus(base, { operations: sorted.operations }))).toEqual({
      status: 409,
      body: { error: "Output 1 of Sort makes no result." },
    });
    await vi.waitFor(() => expect(ada.document.refused()?.message).toBe("Output 1 of Sort makes no result."));
    expect(ada.document.content()).toEqual(saved);
  });

  it("keeps what an operation's code was made from, through a change of its code, and saves it", async () => {
    const { wid } = addWorkflow(db, { name: "Densities", content: saved });
    const ada = await open(admin, wid);
    const repository: ExternalResourceNode = {
      id: "brainglobe-utils",
      rid: 21,
      name: "brainglobe-utils",
      revision: "9f3b2c1d8e7a6b5c4d3e2f1a0b9c8d7e6f5a4b3c",
      position: { x: 0, y: 300 },
    };
    const madeFrom: Read = {
      id: "brainglobe-utils->densities:code",
      resource: repository.id,
      operation: "densities",
      port: codePort,
      file: "brainglobe_utils/brainmapper/analysis.py",
      symbol: "calculate_densities",
    };
    const udf = operation("PythonUDFV2", "densities", { [codeProperty]: "def densities():\n    pass\n" });
    const base = contentOf(await readRoom(admin, wid));

    const made = piece([udf], [read("filter", "densities"), madeFrom], { densities: { x: 600, y: 300 } });
    expect((await change(admin, wid, base, plus(base, { ...made, externalResources: [repository] }))).status).toBe(200);
    const added = contentOf(await readRoom(admin, wid));
    const recoded = added.operations.map(each =>
      each.id === "densities"
        ? { ...each, settings: { ...each.settings, [codeProperty]: "def densities():\n    return 2\n" } }
        : each
    );
    expect((await change(admin, wid, added, { ...added, operations: recoded })).status).toBe(200);

    await vi.waitFor(() => expect(ada.document.code("densities")?.toJSON()).toBe("def densities():\n    return 2\n"));
    expect(ada.document.content().externalResources).toEqual([repository]);
    expect(ada.document.content().reads).toContainEqual(madeFrom);
    await vi.waitFor(() => expect(savedContent(wid).reads).toContainEqual(madeFrom));
    expect(savedContent(wid).externalResources).toEqual([repository]);
  });

  it("puts a version of a result another workflow keeps on the workflow, reads it into an input, and saves both", async () => {
    const { wid } = addWorkflow(db, { name: "Heavy penguins", content: saved });
    const { document: ada } = await open(admin, wid);
    const counts = resultVersion("result-version-counts", 81, 2);
    const union = piece(
      [operation("Union", "union")],
      [read("limit", "union"), readResultVersion(counts.id, "union")],
      { union: { x: 900, y: 0 } }
    );

    const answer = await change(admin, wid, saved, plus(saved, { ...union, resultVersions: [counts] }));

    expect(answer.status).toBe(200);
    await vi.waitFor(() => expect(ada.content().resultVersions).toEqual([counts]));
    expect(ada.content().reads).toContainEqual(readResultVersion(counts.id, "union"));
    await vi.waitFor(() => expect(savedContent(wid).resultVersions).toEqual([counts]));
  });

  it("opens a room nobody is in for a change, saves it, and lets go of the room", async () => {
    const { wid } = addWorkflow(db, { name: "Heavy penguins", content: saved });

    const answer = await change(admin, wid, saved, plus(saved, sorted));

    expect(answer.status).toBe(200);
    expect(ids(savedContent(wid))).toEqual(["filter", "limit", "scan", "sort"]);
    await vi.waitFor(() => expect(openRooms()).toEqual([]));
  });

  it("opens a room nobody is in for a change it refuses, saves nothing of it, and lets go of the room", async () => {
    const workflow = addWorkflow(db, { name: "Heavy penguins", content: saved });

    const answer = await change(admin, workflow.wid, saved, plus(saved, { reads: [backwards] }));

    expect(answer).toEqual({ status: 409, body: { error: cycle } });
    await vi.waitFor(() => expect(openRooms()).toEqual([]));
    expect(savedContent(workflow.wid)).toEqual(saved);
    expect(workflow.saves).toHaveLength(1);
  });

  it("turns away someone who may not open the workflow, and a change by someone who may only look at it", async () => {
    const { wid } = addWorkflow(db, {
      name: "Heavy penguins",
      content: saved,
      grants: [{ uid: reader.uid, privilege: "READ" }],
    });

    expect((await readRoom(newcomer, wid)).status).toBeGreaterThanOrEqual(400);
    expect((await readRoom(reader, wid)).body).toMatchObject({ readonly: true });
    expect(await change(reader, wid, saved, plus(saved, sorted))).toEqual({
      status: 403,
      body: { error: "This user may only look at the workflow." },
    });
    expect(savedContent(wid)).toEqual(saved);
    expect((await askRoom({ method: "GET", path: `/rooms/${wid}` })).status).toBe(401);
  });

  it("saves what an editor changed in their name, though someone who only looks reads the room before it is saved", async () => {
    startSharedEditing({ saveDelayMs: 5000 });
    const { wid } = addWorkflow(db, {
      name: "Heavy penguins",
      content: saved,
      grants: [{ uid: reader.uid, privilege: "READ" }],
    });
    const ada = await open(admin, wid);
    const scanName = (content: WorkflowContent) => content.operations.find(each => each.id === "scan")?.name;
    ada.document.patchOperation("scan", { name: "Read the penguins" });

    // The reader reads the room once it holds Ada's change, long before the room would save it.
    await vi.waitFor(async () => expect(scanName(contentOf(await readRoom(reader, wid)))).toBe("Read the penguins"));

    await vi.waitFor(() => expect(scanName(savedContent(wid))).toBe("Read the penguins"));
    expect(ada.room.state().saveProblem).toBeUndefined();
  });

  it("turns away someone a public workflow is not shared with, as the room does", async () => {
    const { wid } = addWorkflow(db, { name: "Heavy penguins", content: saved, isPublic: true });

    expect(await readRoom(reader, wid)).toMatchObject({
      status: 403,
      body: { error: `Workflow ${wid} is not shared with this user.` },
    });
    expect((await change(reader, wid, saved, plus(saved, sorted))).status).toBe(403);
    expect(savedContent(wid)).toEqual(saved);
    // Its owner reads the room as ever.
    expect((await readRoom(admin, wid)).body).toMatchObject({ readonly: false });
  });

  it("refuses what is asked of it wrongly, and changes nothing", async () => {
    const { wid } = addWorkflow(db, { name: "Heavy penguins", content: saved });
    const ask = (method: string, path: string, body?: string) =>
      askRoom({ method, path, authorization: bearer(admin), body });
    const changes = `/rooms/${wid}/changes`;

    expect(await ask("POST", changes, "{ not JSON")).toEqual({
      status: 400,
      body: { error: "The request is not JSON." },
    });
    expect(await ask("POST", changes, JSON.stringify({ content: saved }))).toEqual({
      status: 400,
      body: { error: "Both base and content are needed." },
    });
    // A workflow of the old shape, which has none of the new one's parts.
    const old = { operators: [], operatorPositions: {}, links: [], commentBoxes: [] };
    expect((await ask("POST", changes, JSON.stringify({ base: saved, content: old }))).status).toBe(400);
    // An operation that lists no ports, which the rules cannot read.
    const portless = {
      ...saved,
      operations: saved.operations.map(operation => ({ ...operation, inputPorts: undefined })),
    };
    expect(await ask("POST", changes, JSON.stringify({ base: saved, content: portless }))).toEqual({
      status: 400,
      body: { error: `${saved.operations[0].name || saved.operations[0].operatorType} lists no input ports.` },
    });
    expect(await ask("DELETE", `/rooms/${wid}`)).toEqual({ status: 405, body: { error: "DELETE is not done here." } });
    expect(await ask("GET", "/rooms/heavy-penguins")).toEqual({
      status: 404,
      body: { error: "There is no such room." },
    });
    expect(savedContent(wid)).toEqual(saved);
  });

  it("shows who is at work in the room to everyone in it, until they are done", async () => {
    const { wid } = addWorkflow(db, { name: "Heavy penguins", content: saved });
    const ada = await open(admin, wid);
    const tell = (presence: unknown) =>
      askRoom({
        method: "PUT",
        path: `/rooms/${wid}/presence`,
        authorization: bearer(admin),
        body: JSON.stringify(presence),
      });

    const at = {
      name: "Texera Agent",
      selection: ["limit"],
      pointer: { x: 4, y: 5 },
      editing: { operatorId: "limit" },
    };
    expect((await tell(at)).status).toBe(200);
    await vi.waitFor(() => expect(ada.room.state().collaborators).toHaveLength(1));
    const [agent] = ada.room.state().collaborators;
    expect(agent).toMatchObject({ name: "Texera Agent", selection: ["limit"], pointer: { x: 4, y: 5 } });
    expect(agent.editing?.operatorId).toBe("limit");
    // One without a name is no one.
    expect(await tell({ selection: ["limit"] })).toEqual({ status: 400, body: { error: "A name is needed." } });

    await tell(null);
    await vi.waitFor(() => expect(ada.room.state().collaborators).toEqual([]));
  });
});
