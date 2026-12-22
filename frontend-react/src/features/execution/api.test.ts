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

import { QueryClient } from "@tanstack/react-query";
import { describe, expect, it } from "vitest";
import { sentWorkflow } from "@/lib/workflow/graph";
import type { WorkflowContent } from "@/lib/workflow/model";
import { admin, reader } from "@/testing/fixtures";
import { db } from "@/testing/mock-api";
import { addDataset } from "@/testing/mock-api/dataset";
import { addComputingUnit, addExecutionRecord, resultKeys } from "@/testing/mock-api/execution";
import { versionPathsOf } from "@/testing/mock-api/plan";
import { addWorkflow } from "@/testing/mock-api/workflow";
import { signInAs } from "@/testing/sign-in";
import { operation, read, readFile, version, workflowContent } from "@/testing/workflow";
import {
  executionHistoryQuery,
  executionStatisticsQuery,
  historyRefetchInterval,
  keptResultPage,
  keptResultQuery,
  keptResultsQuery,
  openExecutionPollMs,
  ownLatestExecutionQuery,
  savedResults,
} from "./api";

describe("executionHistoryQuery", () => {
  it("names where each execution stands: one no unit has started yet, and one whose state was not read", async () => {
    signInAs(admin);
    const { wid } = addWorkflow(db, { name: "Iris" });
    // Oldest first: the history lists them the other way around.
    for (const status of [6, 0, 1, 2, 3, 4, 5, -1, 9]) addExecutionRecord(db, { wid, status });

    const executions = await new QueryClient().fetchQuery(executionHistoryQuery(wid));

    expect(executions.map(execution => execution.status)).toEqual([
      "Unknown",
      "Unknown",
      "Killed",
      "Failed",
      "Completed",
      "Paused",
      "Running",
      "Initializing",
      "Created",
    ]);
  });

  it("reads why an execution is in its status, and when it took it, also for one that is open", async () => {
    signInAs(admin);
    const { wid } = addWorkflow(db, { name: "Iris" });
    addExecutionRecord(db, { wid, status: 4, reason: "unit lost", startingTime: 1_000, lastUpdateTime: 5_000 });
    addExecutionRecord(db, { wid, status: 6, startingTime: 9_000, lastUpdateTime: null });

    const executions = await new QueryClient().fetchQuery(executionHistoryQuery(wid));

    expect(executions.map(({ status, reason, updatedAt }) => ({ status, reason, updatedAt }))).toEqual([
      { status: "Created", reason: undefined, updatedAt: 9_000 },
      { status: "Failed", reason: "unit lost", updatedAt: 5_000 },
    ]);
  });

  it("is asked for again while an execution in it has not ended, and no longer once each one has", async () => {
    signInAs(admin);
    const { wid } = addWorkflow(db, { name: "Iris" });
    addExecutionRecord(db, { wid, status: 3 });
    const queryClient = new QueryClient();
    const interval = async () =>
      historyRefetchInterval(await queryClient.fetchQuery({ ...executionHistoryQuery(wid), staleTime: 0 }));

    expect(await interval()).toBe(false);
    expect(historyRefetchInterval(undefined)).toBe(false);

    // The unit's record of a run that has just ended can land after its socket said so: it reads Running a moment.
    for (const status of [6, 0, 1, 2, -1]) {
      const { eid } = addExecutionRecord(db, { wid, status });
      expect(await interval()).toBe(openExecutionPollMs);
      db.executionRecords = db.executionRecords.filter(record => record.eid !== eid);
    }

    for (const status of [4, 5]) addExecutionRecord(db, { wid, status });
    expect(await interval()).toBe(false);
  });
});

describe("executionStatisticsQuery", () => {
  it("says where each operator stood when it was last sampled, whatever order the samples come in", async () => {
    signInAs(admin);
    const { wid } = addWorkflow(db, { name: "Iris" });
    const sample = (operatorId: string, timestamp: number, status: number, outputTupleCount: number) => ({
      operatorId,
      timestamp,
      inputTupleCount: 0,
      outputTupleCount,
      dataProcessingTime: 0,
      controlProcessingTime: 0,
      idleTime: 0,
      numWorkers: 1,
      status,
    });
    const { eid } = addExecutionRecord(db, {
      wid,
      statistics: [sample("scan", 2_000, 3, 3), sample("scan", 1_000, 1, 1), sample("filter", 1_000, 0, 0)],
    });

    const statistics = await new QueryClient().fetchQuery(executionStatisticsQuery(wid, eid));

    expect(statistics.map(({ operatorId, status, outputRows }) => ({ operatorId, status, outputRows }))).toEqual([
      { operatorId: "scan", status: "Completed", outputRows: 3 },
      // An operator that has not started has the code of an execution that is initializing.
      { operatorId: "filter", status: "Initializing", outputRows: 0 },
    ]);
  });
});

describe("ownLatestExecutionQuery", () => {
  it("names the newest execution of the workflow that the user started and that has ended, if there is one", async () => {
    const { wid } = addWorkflow(db, { name: "Iris", grants: [{ uid: reader.uid, privilege: "WRITE" }] });
    const mine = addExecutionRecord(db, { wid, status: 4 });
    // Newer ones: someone else's, and one of the user's own that is still under way.
    addExecutionRecord(db, { wid, uid: reader.uid });
    addExecutionRecord(db, { wid, status: 1 });
    const other = addWorkflow(db, { name: "Never executed" });
    signInAs(admin);

    expect(await new QueryClient().fetchQuery(ownLatestExecutionQuery(wid))).toBe(mine.eid);
    expect(await new QueryClient().fetchQuery(ownLatestExecutionQuery(other.wid))).toBeNull();
  });
});

describe("the results an execution keeps", () => {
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
  // A visualization is written as snapshots: its last row is the page to show.
  const chart = {
    columns: [{ attributeName: "html-content", attributeType: "string" }],
    rows: [{ "html-content": "<p>half drawn</p>" }, { "html-content": "<p>bars</p>" }],
  };

  it("lists them, and reads how many rows a table has and the page a visualization is", async () => {
    signInAs(admin);
    const { wid } = addWorkflow(db, { name: "Penguins" });
    const { eid } = addExecutionRecord(db, { wid, results: { limit: penguins, chart } });
    const queryClient = new QueryClient();

    const entries = await queryClient.fetchQuery(keptResultsQuery(eid));

    expect(entries).toEqual([
      { operatorId: "chart", port: 0, visualization: true },
      { operatorId: "limit", port: 0, visualization: false },
    ]);
    expect(await queryClient.fetchQuery(keptResultQuery(eid, entries[1]))).toEqual({ kind: "table", totalRows: 3 });
    expect(await queryClient.fetchQuery(keptResultQuery(eid, entries[0]))).toEqual({
      kind: "visualization",
      html: "<p>bars</p>",
    });
  });

  it("reads a result a page at a time, each with how many rows there are in all", async () => {
    signInAs(admin);
    const { wid } = addWorkflow(db, { name: "Penguins" });
    const { eid } = addExecutionRecord(db, { wid, results: { limit: penguins } });

    expect(await keptResultPage(eid, "limit", 0, 2, 2)).toEqual({
      rows: [{ species: "Chinstrap", mass: 3500 }],
      columns: penguins.columns,
      totalRows: 3,
    });
    await expect(keptResultPage(eid, "filter", 0, 1, 2)).rejects.toMatchObject({ status: 404 });
    // The mock keeps an operator's first output alone: another output of the same operator kept nothing.
    await expect(keptResultPage(eid, "limit", 1, 1, 2)).rejects.toMatchObject({ status: 404 });
  });

  it("refuses someone who neither started the execution nor may use its unit, though they may open the workflow", async () => {
    const { wid } = addWorkflow(db, { name: "Penguins", grants: [{ uid: reader.uid, privilege: "WRITE" }] });
    const mine = addComputingUnit(db, { name: "Mine" });
    const shared = addComputingUnit(db, { name: "Shared", grants: [{ uid: reader.uid, privilege: "READ" }] });
    const kept = { results: { limit: penguins } };
    const onMine = addExecutionRecord(db, { wid, cuid: mine.cuid, ...kept });
    const onShared = addExecutionRecord(db, { wid, cuid: shared.cuid, ...kept });
    const theirs = addExecutionRecord(db, { wid, cuid: mine.cuid, uid: reader.uid, ...kept });
    signInAs(reader);
    const read = (eid: number) => new QueryClient().fetchQuery(keptResultsQuery(eid));

    await expect(read(onMine.eid)).rejects.toMatchObject({ status: 403 });
    await expect(keptResultPage(onMine.eid, "limit", 0, 1, 1)).rejects.toMatchObject({ status: 403 });
    expect(await read(onShared.eid)).toHaveLength(1);
    expect(await read(theirs.eid)).toHaveLength(1);
    // An execution there is not is refused the same, so that ids cannot be probed.
    await expect(read(999)).rejects.toMatchObject({ status: 403 });
  });
});

describe("the results that still hold for a workflow", () => {
  const penguins = {
    columns: [{ attributeName: "species", attributeType: "string" }],
    rows: [{ species: "Adelie" }, { species: "Gentoo" }, { species: "Chinstrap" }],
  };
  const chart = {
    columns: [{ attributeName: "html-content", attributeType: "string" }],
    rows: [{ "html-content": "<p>bars</p>" }],
  };
  /** Where the file the scan reads is kept: in the admin's dataset of penguins, at its version v1. */
  const penguinsFile = "/dataset/texera/penguins/v1/penguins.csv";

  /**
   * The admin's dataset of penguins, and the workflow as it is sent that reads it: a scan of a file of its version v1,
   * whose result a limit and a chart read, the limit taking so many rows.
   */
  function addPenguins() {
    const { did } = addDataset(db, { name: "penguins", versions: [{ name: "v1", files: { "penguins.csv": "" } }] });
    const taking = (limit: number) =>
      sentWorkflow(
        workflowContent(
          [operation("CSVFileScan", "scan"), operation("Limit", "limit", { limit }), operation("BarChart", "chart")],
          [readFile("penguins", "scan", "penguins.csv"), read("scan", "limit"), read("scan", "chart")],
          [version("penguins", did, 1)]
        )
      );
    return { taking };
  }

  /** The key of each result of a workflow, as the backend keys a saved one. */
  const keysOf = (workflow: WorkflowContent) => resultKeys(workflow, versionPathsOf(db, workflow));

  it("reads, for each operation, the newest result an execution of the user's keeps of it as it is now", async () => {
    signInAs(admin);
    const { taking } = addPenguins();
    db.files[penguinsFile] = penguins;
    const { wid } = addWorkflow(db, { name: "Penguins" });
    const workflow = taking(2);
    const { limit, chart: chartKey } = keysOf(workflow);
    const first = addExecutionRecord(db, {
      wid,
      results: { limit: penguins, chart },
      keys: { limit, chart: chartKey },
      lastUpdateTime: 5_000,
    });
    // A later execution of the limit alone: its result is the newer one.
    const second = addExecutionRecord(db, {
      wid,
      results: { limit: penguins },
      keys: { limit },
      lastUpdateTime: 9_000,
    });

    expect(await savedResults(wid, workflow)).toEqual([
      { operatorId: "chart", port: 0, visualization: true, executionId: first.eid, endedAt: 5_000, totalRows: 1 },
      { operatorId: "limit", port: 0, visualization: false, executionId: second.eid, endedAt: 9_000, totalRows: 3 },
    ]);
    // Another limit: its result holds no more, and the chart's, which does not depend on it, does.
    expect((await savedResults(wid, taking(3))).map(each => each.operatorId)).toEqual(["chart"]);
  });

  it("finds nothing of an execution that is not closed yet, nor of another user's", async () => {
    signInAs(admin);
    const { taking } = addPenguins();
    db.files[penguinsFile] = penguins;
    const { wid } = addWorkflow(db, { name: "Penguins", grants: [{ uid: reader.uid, privilege: "READ" }] });
    const workflow = taking(2);
    const kept = { results: { limit: penguins }, keys: { limit: keysOf(workflow).limit } };
    const open = addExecutionRecord(db, { wid, ...kept, closed: false });

    expect(await savedResults(wid, workflow)).toEqual([]);
    open.closed = true;
    expect(await savedResults(wid, workflow)).toHaveLength(1);

    // The reader may open the workflow, and would compute its results anew.
    signInAs(reader);
    expect(await savedResults(wid, workflow)).toEqual([]);
  });

  it("leaves out an operation that does not compile, and is refused for a workflow the user may not open", async () => {
    signInAs(admin);
    const { taking } = addPenguins();
    const { wid } = addWorkflow(db, { name: "Penguins" });
    const workflow = taking(2);
    addExecutionRecord(db, { wid, results: { limit: penguins }, keys: { limit: keysOf(workflow).limit } });

    // The file is gone: the scan does not compile, and nothing that reads from it has a result that holds.
    expect(await savedResults(wid, workflow)).toEqual([]);

    signInAs(reader);
    await expect(savedResults(wid, workflow)).rejects.toMatchObject({ status: 403 });
  });
});
