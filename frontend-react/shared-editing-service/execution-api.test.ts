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
import { WorkflowDocument } from "@/lib/workflow/document";
import type { WorkflowContent } from "@/lib/workflow/model";
import { WorkflowRoom } from "@/lib/workflow/room";
import { admin, newcomer, reader, type TestUser } from "@/testing/fixtures";
import { db } from "@/testing/mock-api";
import { addDataset } from "@/testing/mock-api/dataset";
import { addComputingUnit } from "@/testing/mock-api/execution";
import { askExecutions, startSharedEditing } from "@/testing/mock-api/shared-editing";
import { addWorkflow } from "@/testing/mock-api/workflow";
import { server } from "@/testing/server";
import { signedInUserFor, signInAs } from "@/testing/sign-in";
import { operation, read as readOf, readFile, version, workflowContent } from "@/testing/workflow";
import type { Execution, ExecutionResult } from "@/lib/contract/gen/types.gen";

// A workflow's executions are tested as they are used: the service is asked for someone who is not at the canvas,
// and works with the fake backend and its fake engine.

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

/** Where the File Service keeps penguins.csv of version v1 of the admin's dataset penguins. */
const penguinsFile = "/dataset/texera/penguins/v1/penguins.csv";

const scan = operation("CSVFileScan", "scan");
const filter = operation("Filter", "filter", { predicates: [{ attribute: "mass", condition: ">", value: "3600" }] });
const limit = operation("Limit", "limit", { limit: 5 });
/** A workflow that scans penguins.csv of the version, and reads the scan's result into what `readers` add. */
const scanned = (
  rid: number,
  readers: Parameters<typeof workflowContent>[0],
  reads: Parameters<typeof workflowContent>[1]
) =>
  workflowContent(
    [...readers, scan],
    [readFile("penguins", "scan", "penguins.csv"), ...reads],
    [version("penguins", rid, 1)]
  );

const bearer = (user: TestUser) => `Bearer ${signedInUserFor(user).token}`;
const executions = (wid: number) => `/rooms/${wid}/executions`;

/** Asks for an execution of a workflow, as a user. */
const execute = (user: TestUser, wid: number, body: unknown) =>
  askExecutions({ method: "POST", path: executions(wid), authorization: bearer(user), body: JSON.stringify(body) });

/** Reads something under a workflow's executions, as a user. */
const read = (user: TestUser, wid: number, rest: string, query = "") =>
  askExecutions({ method: "GET", path: `${executions(wid)}/${rest}`, query, authorization: bearer(user) });

const workflow = (content: WorkflowContent, grants: { uid: number; privilege: "READ" | "WRITE" }[] = []) =>
  addWorkflow(db, { name: "Heavy penguins", content, grants }).wid;

/** The executions of a workflow that the fake backend recorded. */
const recorded = (wid: number) => db.executionRecords.filter(record => record.wid === wid);

let cuid: number;
/** Its id. */
let dataset: number;
/**
 * Version 1 of the penguins -> scan -> filter (mass > 3600) -> limit: two of the three penguins come out. The
 * workflow holds the operations in another order.
 */
let heavy: WorkflowContent;

beforeEach(() => {
  dataset = addDataset(db, {
    name: "penguins",
    versions: [{ name: "v1", files: { "penguins.csv": "species,mass\n" } }],
  }).did;
  // What the engine reads at the version's path.
  db.files[penguinsFile] = penguins;
  cuid = addComputingUnit(db, { name: "Small unit" }).cuid;
  heavy = scanned(dataset, [limit, filter], [readOf("scan", "filter"), readOf("filter", "limit")]);
});

describe("a workflow's executions", () => {
  it("executes a workflow, waits for it to end, and tells what each operation did, as the rows go through them", async () => {
    const wid = workflow(heavy);

    const answer = await execute(admin, wid, { computingUnit: cuid });

    expect(answer.status).toBe(200);
    const execution = answer.body as Execution;
    expect(execution).toMatchObject({
      eid: recorded(wid)[0].eid,
      workflow: wid,
      state: "completed",
      startedBy: admin.name,
      computingUnit: cuid,
      operators: [
        { operatorId: "scan", name: "CSV File Scan", state: "completed", inputRows: 0, outputRows: 3 },
        { operatorId: "filter", name: "Filter", state: "completed", inputRows: 3, outputRows: 2 },
        { operatorId: "limit", name: "Limit", state: "completed", inputRows: 2, outputRows: 2 },
      ],
    });
    expect(execution.error).toBeUndefined();
    expect(Date.parse(execution.endedAt!)).toBeGreaterThanOrEqual(Date.parse(execution.startedAt));
  });

  it("executes what the room holds, though it is not saved yet", async () => {
    // The service saves long after a change: what the person at the canvas did is in the room alone.
    startSharedEditing({ saveDelayMs: 60_000 });
    const wid = workflow(heavy);
    signInAs(admin);
    const document = new WorkflowDocument();
    const room = new WorkflowRoom(document, wid, admin.name);
    onTestFinished(() => room.leave());
    room.enter();
    await vi.waitFor(() => expect(room.state().entry).toBe("entered"));
    document.remove(["limit"]);

    const execution = (await execute(admin, wid, { computingUnit: cuid })).body as Execution;

    expect(execution.operators.map(each => each.operatorId)).toEqual(["scan", "filter"]);
  });

  it("answers with an execution that is still under way once it has waited, and tells how it went when it is read again", async () => {
    db.executionMs = 60_000;
    const wid = workflow(heavy);

    const started = (await execute(admin, wid, { computingUnit: cuid, waitSeconds: 0 })).body as Execution;

    expect(started.state).toBe("running");
    expect(started.endedAt).toBeUndefined();
    const reading = read(admin, wid, String(started.eid), "waitSeconds=10");
    db.executions[wid].finish();
    expect((await reading).body).toMatchObject({ eid: started.eid, state: "completed" });
  });

  it("starts no second execution while one is under way, and answers with the one there is", async () => {
    db.executionMs = 60_000;
    const wid = workflow(heavy, [{ uid: reader.uid, privilege: "READ" }]);
    const first = (await execute(admin, wid, { computingUnit: cuid, waitSeconds: 0 })).body as Execution;

    const again = (await execute(reader, wid, { computingUnit: cuid, waitSeconds: 0 })).body as Execution;

    expect(again).toMatchObject({ eid: first.eid, state: "running", startedBy: admin.name });
    expect(recorded(wid)).toHaveLength(1);
    // Once it has ended, the next one starts.
    db.executions[wid].finish();
    await vi.waitFor(async () =>
      expect((await read(admin, wid, String(first.eid))).body).toMatchObject({ state: "completed" })
    );
    db.executionMs = 0;
    expect(((await execute(admin, wid, { computingUnit: cuid })).body as Execution).eid).not.toBe(first.eid);
  });

  it("keeps the results in the first of the user's warehouses, where the deployment keeps them in one", async () => {
    let asked: unknown;
    server.use(
      http.post("/api/executions", async ({ request }) => {
        asked = await request.clone().json();
      })
    );
    db.warehouses = [
      { whid: 31, name: "first" },
      { whid: 32, name: "second" },
    ];
    const wid = workflow(heavy);

    await execute(admin, wid, { computingUnit: cuid });
    expect(asked).toMatchObject({ warehouseId: 31 });

    // Someone who has none is told so, and nothing is created.
    db.warehouses = [];
    expect(await execute(admin, wid, { computingUnit: cuid })).toMatchObject({
      status: 409,
      body: { code: "conflict" },
    });
    expect(recorded(wid)).toHaveLength(1);
  });

  it("tells what is wrong with each operation of a workflow that does not compile", async () => {
    db.files = {};
    const wid = workflow(heavy);

    const answer = await execute(admin, wid, { computingUnit: cuid });

    expect(answer.status).toBe(200);
    const execution = answer.body as Execution;
    expect(execution).toMatchObject({ state: "failed", operators: [{ operatorId: "scan", state: "failed" }] });
    expect(execution.error).toContain("compile error");
    expect(execution.operators[0].error).toBeTruthy();
  });

  it("reads the rows an operation kept, a page at a time", async () => {
    const wid = workflow(heavy);
    const { eid } = (await execute(admin, wid, { computingUnit: cuid })).body as Execution;

    const first = await read(admin, wid, `${eid}/operators/limit/result`, "limit=1");
    const second = await read(admin, wid, `${eid}/operators/limit/result`, "limit=1&page=2");

    expect(first.body).toEqual({
      columns: [
        { name: "species", type: "string" },
        { name: "mass", type: "integer" },
      ],
      rows: [{ species: "Adelie", mass: 3750 }],
      totalRows: 2,
    } satisfies ExecutionResult);
    expect((second.body as ExecutionResult).rows).toEqual([{ species: "Gentoo", mass: 5000 }]);
  });

  it("has no rows to read of a visualization, nor of an operation that kept nothing", async () => {
    const chart = operation("BarChart", "chart", { fields: "species", value: "mass" });
    const wid = workflow(scanned(dataset, [chart], [readOf("scan", "chart")]));
    const { eid } = (await execute(admin, wid, { computingUnit: cuid })).body as Execution;

    expect(await read(admin, wid, `${eid}/operators/chart/result`)).toMatchObject({
      status: 409,
      body: { code: "conflict" },
    });
    expect(await read(admin, wid, `${eid}/operators/scan/result`)).toMatchObject({
      status: 404,
      body: { code: "not_found" },
    });
  });

  it("passes on why the backend refuses a workflow that reads a version it does not have", async () => {
    const wid = workflow(scanned(dataset + 100, [], []));

    expect(await execute(admin, wid, { computingUnit: cuid })).toEqual({
      status: 400,
      body: { code: "bad_request", message: "Operation scan reads a version that is not there." },
    });
  });

  it("refuses what it cannot do, in the API's words", async () => {
    const wid = workflow(heavy, [{ uid: reader.uid, privilege: "READ" }]);
    const other = workflow(heavy);
    const { eid } = (await execute(admin, wid, { computingUnit: cuid })).body as Execution;

    // No token, and someone who may not open the workflow.
    expect(await askExecutions({ method: "POST", path: executions(wid), body: "{}" })).toMatchObject({
      status: 401,
      body: { code: "unauthorized" },
    });
    expect((await execute(newcomer, wid, { computingUnit: cuid })).status).toBeGreaterThanOrEqual(400);
    // A unit the user may not use: the backend's own words say so.
    expect(await execute(reader, wid, { computingUnit: cuid })).toMatchObject({
      status: 403,
      body: { code: "forbidden", message: `You may not run workflows on computing unit ${cuid}.` },
    });
    // What is asked wrongly.
    expect(await execute(admin, wid, {})).toMatchObject({ status: 400, body: { code: "bad_request" } });
    expect(await execute(admin, wid, { computingUnit: cuid, waitSeconds: 51 })).toMatchObject({ status: 400 });
    expect(await read(admin, wid, String(eid), "waitSeconds=soon")).toMatchObject({ status: 400 });
    expect(await execute(admin, workflow(workflowContent([])), { computingUnit: cuid })).toMatchObject({
      status: 400,
      body: { message: "The workflow has no operation to execute." },
    });
    // An execution is read under its own workflow only.
    expect(await read(admin, other, String(eid))).toMatchObject({ status: 404, body: { code: "not_found" } });
    expect(recorded(wid)).toHaveLength(1);
  });
});
