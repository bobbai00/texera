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

import { renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { ComputingUnit } from "@/components/resource/api";
import { ExecutionClient, type ExecutionSnapshot } from "@/lib/execution/client";
import { sentWorkflow } from "@/lib/workflow/graph";
import type { WorkflowContent } from "@/lib/workflow/model";
import { operation, read, readFile, version, workflowContent } from "@/testing/workflow";
import type { Execution } from "./use-execution";
import { useExecutionUpTo } from "./use-execution-up-to";

const unit: ComputingUnit = {
  kind: "computing-unit",
  id: 1,
  name: "Small unit",
  description: "",
  owner: "texera",
  createdAt: Date.UTC(2026, 10, 12),
  access: "owner",
  status: "Running",
  type: "local",
};

/** A workflow with the result of each of these operations kept. */
const keeping = (workflow: WorkflowContent, ...operations: string[]): WorkflowContent => ({
  ...workflow,
  results: workflow.results.map(result => (operations.includes(result.operation) ? { ...result, kept: true } : result)),
});

/** A file of a version of penguins -> scan -> filter -> limit, with the scan's result kept. */
const content = keeping(
  workflowContent(
    [
      operation("CSVFileScan", "scan"),
      operation("Filter", "filter", { predicates: [{ attribute: "mass", condition: ">", value: "3600" }] }),
      operation("Limit", "limit", { limit: 5 }),
    ],
    [readFile("penguins", "scan", "penguins.csv"), read("scan", "filter"), read("filter", "limit")],
    [version("penguins", 3, 1)]
  ),
  "scan"
);

interface Setup {
  snapshot?: Partial<ExecutionSnapshot>;
  /** Without a client, as when no unit is running. */
  client?: false;
  warehouseMissing?: boolean;
  content?: WorkflowContent;
  problems?: Record<string, string>;
}

/** Executing up to an operation of a workflow as the setup says, on a client whose starts are only counted. */
function executionUpTo({ snapshot = {}, client: withClient, warehouseMissing = false, ...setup }: Setup = {}) {
  const client = new ExecutionClient(7, unit.id);
  const start = vi.spyOn(client, "start").mockResolvedValue(undefined);
  const execution: Execution = {
    units: [unit],
    unit,
    chooseUnit: () => {},
    warehouses: [{ id: 4, name: "default" }],
    warehouse: { id: 4, name: "default" },
    chooseWarehouse: () => {},
    warehouseMissing,
    client: withClient === false ? undefined : client,
    snapshot: { ...client.snapshot(), connected: true, settled: true, ...snapshot },
    closed: false,
  };
  const { result } = renderHook(() => useExecutionUpTo(execution, setup.content ?? content, setup.problems ?? {}));
  return { upTo: result.current, start };
}

describe("useExecutionUpTo", () => {
  it("sends the whole workflow with the operation's result as the target", () => {
    const { upTo, start } = executionUpTo();

    const filter = upTo("filter");
    expect(filter.problem).toBeUndefined();
    filter.start();

    expect(start).toHaveBeenCalledExactlyOnceWith(sentWorkflow(content), 4, "filter:output-0");
  });

  it.each<[string, Setup, string]>([
    ["there is no unit to execute on", { client: false }, "Start a computing unit to execute."],
    ["the unit cannot be reached yet", { snapshot: { connected: false } }, "Connecting to the computing unit…"],
    ["the unit has not yet told all it holds", { snapshot: { settled: false } }, "Connecting to the computing unit…"],
    ["an execution is under way on the unit", { snapshot: { state: "Running" } }, "An execution is under way."],
    [
      "the deployment requires a warehouse the user does not have",
      { warehouseMissing: true },
      "This deployment keeps each execution's results in a warehouse: create one first.",
    ],
    // The reason that comes first is the one the toolbar's Execute gives too: what the user must do, before what
    // passes by itself.
    [
      "a warehouse is missing and the unit cannot be reached yet",
      { warehouseMissing: true, snapshot: { connected: false } },
      "This deployment keeps each execution's results in a warehouse: create one first.",
    ],
    [
      "there is no unit, on a deployment whose warehouse the user does not have",
      { client: false, warehouseMissing: true },
      "Start a computing unit to execute.",
    ],
  ])("executes nothing while %s, and says so", (_, setup, problem) => {
    const { upTo, start } = executionUpTo(setup);

    const filter = upTo("filter");
    expect(filter.problem).toBe(problem);
    filter.start();

    expect(start).not.toHaveBeenCalled();
  });

  it("executes again while an execution its unit does not show is followed at the Dashboard service", () => {
    const { upTo } = executionUpTo({ snapshot: { state: "Running", followedAtDashboard: true } });

    expect(upTo("filter").problem).toBeUndefined();
  });

  it("sends the result of the port named as the target, or else the operation's first, of one that makes several", () => {
    const split = workflowContent(
      [operation("CSVFileScan", "scan"), operation("Split", "split", { k: 80, random: true, seed: 7 })],
      [readFile("penguins", "scan", "penguins.csv"), read("scan", "split")],
      [version("penguins", 3, 1)]
    );
    const { upTo, start } = executionUpTo({ content: split });

    upTo("split").start();
    upTo("split", "output-1").start();

    expect(start.mock.calls).toEqual([
      [sentWorkflow(split), 4, "split:output-0"],
      [sentWorkflow(split), 4, "split:output-1"],
    ]);
  });

  it("executes nothing up to an operation that is left out of executions", () => {
    const left = { ...content, operations: content.operations.map(each => ({ ...each, disabled: true })) };
    const { upTo, start } = executionUpTo({ content: left });

    const filter = upTo("filter");
    expect(filter.problem).toBe("It is left out of executions.");
    filter.start();

    expect(start).not.toHaveBeenCalled();
  });

  it("executes nothing up to an operation that makes no result", () => {
    const madeNothing = { ...content, results: content.results.filter(result => result.operation !== "limit") };
    const noOutput = {
      ...madeNothing,
      operations: madeNothing.operations.map(each => (each.id === "limit" ? { ...each, outputPorts: [] } : each)),
    };
    const { upTo, start } = executionUpTo({ content: noOutput });

    const limit = upTo("limit");
    expect(limit.problem).toBe("It makes no result to execute up to.");
    limit.start();

    expect(start).not.toHaveBeenCalled();
  });

  it("says what is wrong with the operation, or with one it needs, and minds no operation it does not need", () => {
    const { upTo, start } = executionUpTo({
      problems: { filter: "Predicates is not set.", limit: "Limit is not set." },
    });

    expect(upTo("filter").problem).toBe("Predicates is not set.");
    expect(upTo("limit").problem).toBe("Limit is not set.");
    upTo("filter").start();
    expect(start).not.toHaveBeenCalled();

    const before = executionUpTo({ problems: { scan: "File is not set." } });
    expect(before.upTo("filter").problem).toBe("An operation it needs cannot be executed as it is.");
    const after = executionUpTo({ problems: { limit: "Limit is not set." } });
    expect(after.upTo("filter").problem).toBeUndefined();
  });
});
