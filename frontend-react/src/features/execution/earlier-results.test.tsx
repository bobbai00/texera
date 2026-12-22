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

import { QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw/http";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it } from "vitest";
import { createQueryClient } from "@/app/query-client";
import type { ExecutionSnapshot, OperatorResult, OperatorResults } from "@/lib/execution/client";
import { sentWorkflow } from "@/lib/workflow/graph";
import type { WorkflowContent } from "@/lib/workflow/model";
import { admin } from "@/testing/fixtures";
import { db } from "@/testing/mock-api";
import { addDataset } from "@/testing/mock-api/dataset";
import { addExecutionRecord, resultKeys } from "@/testing/mock-api/execution";
import { versionPathsOf } from "@/testing/mock-api/plan";
import { addWorkflow } from "@/testing/mock-api/workflow";
import { server } from "@/testing/server";
import { signInAs } from "@/testing/sign-in";
import { operation, read, readFile, version, workflowContent } from "@/testing/workflow";
import type { SavedResult } from "./api";
import { earlierResults, useResultsShown, withEarlier, withVersions } from "./earlier-results";

const penguins = {
  columns: [{ attributeName: "species", attributeType: "string" }],
  rows: [{ species: "Adelie" }, { species: "Gentoo" }, { species: "Chinstrap" }],
};
const bars = {
  columns: [{ attributeName: "html-content", attributeType: "string" }],
  rows: [{ "html-content": "<p>bars</p>" }],
};

/** The rid of the admin's dataset of penguins, whose version v1 the scan reads: each test adds it anew. */
let penguinsRid = 0;

/**
 * A scan of a file of the penguins' first version, whose result a limit and a chart read, each on a branch of its own:
 * the limit takes so many rows.
 */
const taking = (limit: number) =>
  workflowContent(
    [operation("CSVFileScan", "scan"), operation("Limit", "limit", { limit }), operation("BarChart", "chart")],
    [readFile("penguins", "scan", "penguins.csv"), read("scan", "limit"), read("scan", "chart")],
    [version("penguins", penguinsRid, 1)]
  );

/** A result an execution has of its own. */
const own = { kind: "table", totalRows: 2, revision: 1 } satisfies OperatorResult;

describe("earlierResults", () => {
  const saved: SavedResult[] = [
    { operatorId: "chart", port: 0, visualization: true, executionId: 4, endedAt: 5_000, totalRows: 1 },
    { operatorId: "limit", port: 0, visualization: false, executionId: 6, totalRows: 3 },
    { operatorId: "limit", port: 1, visualization: false, executionId: 6, totalRows: 5 },
  ];

  it("shows a table by the rows it is recorded to have and a visualization by its page, each as an earlier one", () => {
    expect(earlierResults(saved, {}, { chart: { 0: { kind: "visualization", html: "<p>bars</p>" } } })).toEqual({
      chart: {
        0: { kind: "visualization", html: "<p>bars</p>", revision: 0, earlier: { executionId: 4, endedAt: 5_000 } },
      },
      // Its execution's record is gone: when it ended is not said.
      limit: {
        0: { kind: "table", totalRows: 3, revision: 0, earlier: { executionId: 6 } },
        1: { kind: "table", totalRows: 5, revision: 0, earlier: { executionId: 6 } },
      },
    });
  });

  it("says the version of a result the workflow keeps that holds an earlier one", () => {
    expect(earlierResults([{ ...saved[1], version: 2 }], {}, {})).toEqual({
      limit: { 0: { kind: "table", totalRows: 3, revision: 0, earlier: { executionId: 6 }, version: 2 } },
    });
  });

  it("leaves out an output the execution shown has a result of, and a visualization whose page is not read", () => {
    expect(earlierResults(saved, { limit: { 0: own } }, {})).toEqual({
      limit: { 1: { kind: "table", totalRows: 5, revision: 0, earlier: { executionId: 6 } } },
    });
    expect(Object.keys(earlierResults(saved, {}, {}))).toEqual(["limit"]);
  });
});

describe("withEarlier", () => {
  it("shows the execution's own result of an output, and an earlier one of an output it has none of", () => {
    const earlier = { ...own, revision: 0, earlier: { executionId: 6 } };
    expect(withEarlier({ limit: { 0: own } }, { limit: { 1: earlier }, chart: { 0: earlier } })).toEqual({
      limit: { 0: own, 1: earlier },
      chart: { 0: earlier },
    });
  });
});

describe("withVersions", () => {
  it("gives the execution's own result the version that holds it, where the saved result of it is the execution's", () => {
    const saved: SavedResult[] = [
      { operatorId: "limit", port: 0, visualization: false, executionId: 9, totalRows: 2, version: 3 },
      // Found under the key the scan has now, though not the execution's: the scan changed since.
      { operatorId: "scan", port: 0, visualization: false, executionId: 4, totalRows: 2, version: 1 },
      { operatorId: "chart", port: 0, visualization: false, executionId: 9, totalRows: 1 },
    ];
    expect(withVersions({ limit: { 0: own }, scan: { 0: own }, chart: { 0: own } }, saved, 9)).toEqual({
      limit: { 0: { ...own, version: 3 } },
      scan: { 0: own },
      chart: { 0: own },
    });
  });
});

describe("useResultsShown", () => {
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={createQueryClient()}>{children}</QueryClientProvider>
  );
  /** What the page shows of an execution: one that completed, with these results of its own. */
  const showing = (results: Record<string, OperatorResults>, executionId = 9) => ({
    snapshot: {
      connected: true,
      settled: true,
      state: "Completed",
      executionId,
      followedAtDashboard: false,
      operators: {},
      results,
      errors: [],
      console: {},
    } satisfies ExecutionSnapshot,
    recorded: undefined,
    warehouse: undefined,
    closed: true,
  });
  const none = {};
  const ownLimit = { limit: { 0: own } } satisfies Record<string, OperatorResults>;

  /** A workflow of the admin's, with an execution of theirs that kept the limit's rows and the chart. */
  function executedOnce(content: WorkflowContent) {
    const { wid } = addWorkflow(db, { name: "Penguins" });
    const workflow = sentWorkflow(content);
    const { limit, chart } = resultKeys(workflow, versionPathsOf(db, workflow));
    const { eid } = addExecutionRecord(db, {
      wid,
      results: { limit: penguins, chart: bars },
      keys: { limit, chart },
      lastUpdateTime: 5_000,
    });
    return { wid, eid };
  }

  /** Counts the times the service is asked which results hold, and answers as it does. */
  function countingLookups() {
    const asked = { times: 0 };
    server.use(
      http.post("/api/executions/saved-results", () => {
        asked.times += 1;
        return undefined;
      })
    );
    return asked;
  }

  beforeEach(() => {
    signInAs(admin);
    penguinsRid = addDataset(db, { name: "penguins", versions: [{ name: "v1", files: { "penguins.csv": "" } }] }).did;
    db.files["/dataset/texera/penguins/v1/penguins.csv"] = penguins;
  });

  it("shows, for an operation the execution shown has no result of, the one an earlier execution kept", async () => {
    const content = taking(2);
    const { wid, eid } = executedOnce(content);
    // The execution shown was of the limit alone: it has no result of the chart, on the other branch.
    const execution = showing(ownLimit);

    const { result } = renderHook(() => useResultsShown(wid, content, none, execution), { wrapper });

    await waitFor(() =>
      expect(result.current).toEqual({
        ...ownLimit,
        chart: {
          0: { kind: "visualization", html: "<p>bars</p>", revision: 0, earlier: { executionId: eid, endedAt: 5_000 } },
        },
      })
    );
  });

  it("shows it no more once the operation has changed, and shows what does not depend on it still", async () => {
    const { wid } = executedOnce(taking(2));
    const execution = showing({});
    const { result, rerender } = renderHook(
      ({ content }: { content: WorkflowContent }) => useResultsShown(wid, content, none, execution),
      { wrapper, initialProps: { content: taking(2) } }
    );
    await waitFor(() => expect(Object.keys(result.current).sort()).toEqual(["chart", "limit"]));

    rerender({ content: taking(3) });

    // A moment after the change, the service is asked again: the limit as it is now has no result.
    await waitFor(() => expect(Object.keys(result.current)).toEqual(["chart"]), { timeout: 3_000 });
  });

  it("shows nothing of an operation that cannot be executed as it is, nor of one that depends on it", async () => {
    const content = taking(2);
    const { wid } = executedOnce(content);
    const execution = showing({});

    const { result } = renderHook(
      () => useResultsShown(wid, content, { limit: "The limit is not a number." }, execution),
      { wrapper }
    );

    await waitFor(() => expect(Object.keys(result.current)).toEqual(["chart"]));
  });

  it("asks nothing while the execution shown has a result of every output", async () => {
    const content = taking(2);
    const { wid } = executedOnce(content);
    const asked = countingLookups();
    const all = { ...ownLimit, scan: ownLimit.limit, chart: ownLimit.limit };

    const { result, rerender } = renderHook(
      ({ execution }: { execution: ReturnType<typeof showing> }) => useResultsShown(wid, content, none, execution),
      { wrapper, initialProps: { execution: showing(all) } }
    );
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(asked.times).toBe(0);
    expect(result.current).toEqual(all);

    // The execution shown next was of the limit alone: the others are asked about.
    rerender({ execution: showing(ownLimit, 10) });

    await waitFor(() => expect(Object.keys(result.current).sort()).toEqual(["chart", "limit"]));
    expect(asked.times).toBe(1);
  });

  it("asks, for a workflow that keeps a result, which version holds each result shown, and again once it is closed", async () => {
    const content = taking(2);
    content.results = content.results.map(result =>
      result.operation === "limit" ? { ...result, kept: true } : result
    );
    const { wid } = executedOnce(content);
    const asked = { times: 0 };
    server.use(
      http.post("/api/executions/saved-results", () => {
        asked.times += 1;
        // The close of execution 9 made what it kept of the limit the result's second version.
        const version = asked.times > 1 ? 2 : null;
        return HttpResponse.json([
          {
            operatorId: "limit",
            portIndex: 0,
            executionId: 9,
            endedAtMs: 5_000,
            outputMode: "SET_SNAPSHOT",
            rowCount: 2,
            version,
          },
        ]);
      })
    );
    const all = { ...ownLimit, scan: ownLimit.limit, chart: ownLimit.limit };

    const { result, rerender } = renderHook(
      ({ execution }: { execution: ReturnType<typeof showing> }) => useResultsShown(wid, content, none, execution),
      { wrapper, initialProps: { execution: { ...showing(all), closed: false } } }
    );
    await waitFor(() => expect(asked.times).toBe(1));
    expect(result.current).toEqual(all);

    rerender({ execution: showing(all) });

    await waitFor(() => expect(result.current.limit[0]).toEqual({ ...own, version: 2 }));
    expect(asked.times).toBe(2);
  });

  it("asks about the workflow as it is once it stops changing, and nothing of one with no operations", async () => {
    const { wid } = executedOnce(taking(2));
    const asked = countingLookups();
    const execution = showing({});
    const { result, rerender } = renderHook(
      ({ content }: { content: WorkflowContent }) => useResultsShown(wid, content, none, execution),
      { wrapper, initialProps: { content: workflowContent([], []) } }
    );
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(asked.times).toBe(0);

    // Its operations are added: it is asked about with them, and not as it was before.
    rerender({ content: taking(2) });

    await waitFor(() => expect(Object.keys(result.current).sort()).toEqual(["chart", "limit"]), { timeout: 3_000 });
    expect(asked.times).toBe(1);
  });

  it("shows nothing when the service cannot say what holds", async () => {
    const content = taking(2);
    const { wid } = executedOnce(content);
    let answered = false;
    server.use(
      http.post("/api/executions/saved-results", () => {
        answered = true;
        return HttpResponse.json(
          { code: 503, message: "The compiling service cannot take the workflow now." },
          { status: 503 }
        );
      })
    );

    const { result } = renderHook(() => useResultsShown(wid, content, none, showing({})), { wrapper });

    await waitFor(() => expect(answered).toBe(true));
    expect(result.current).toEqual({});
  });
});
