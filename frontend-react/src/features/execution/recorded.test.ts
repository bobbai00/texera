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
import type { ExecutionStateAnswer } from "@/lib/execution/protocol";
import type { OperatorStatistics, PastExecutionStatus } from "./api";
import { recordedExecution } from "./recorded";

/** Where the service has execution 7 stand: closed, unless told otherwise. */
const standing = (status: number, reason: string | null = null, open = false): ExecutionStateAnswer => ({
  eid: 7,
  status,
  open,
  reason,
  timeMs: 5_000,
});

const did = (
  operatorId: string,
  status: PastExecutionStatus,
  inputRows: number,
  outputRows: number
): OperatorStatistics => ({ operatorId, inputRows, outputRows, processingMs: 1, workers: 1, samples: [], status });

const statesOf = (statistics: OperatorStatistics[], status: number, reason: string | null = null) =>
  Object.fromEntries(
    Object.entries(recordedExecution(standing(status, reason), statistics, {})!.operators).map(([id, { state }]) => [
      id,
      state,
    ])
  );

describe("recordedExecution", () => {
  it("tells an operator the execution reused, which completed with no worker", () => {
    const reused = { ...did("scan", "Completed", 0, 0), workers: 0 };
    const { operators } = recordedExecution(standing(3), [reused, did("limit", "Completed", 3, 3)], {})!;
    expect(operators.scan).toEqual({ state: "Completed", inputRows: 0, outputRows: 0, reused: true });
    expect(operators.limit.reused).toBeUndefined();
  });

  it("tells an execution that completed: each operator completed, with its rows, and the results it keeps", () => {
    const recorded = recordedExecution(
      standing(3),
      // The last sample of an operator can be older than the end of its execution.
      [did("scan", "Completed", 0, 3), did("filter", "Running", 3, 2)],
      // The chart is a second output of its operator.
      { filter: { 0: { kind: "table", totalRows: 2 } }, chart: { 1: { kind: "visualization", html: "<p>bars</p>" } } }
    );

    expect(recorded).toEqual({
      id: 7,
      endedAt: 5_000,
      state: "Completed",
      operators: {
        scan: { state: "Completed", inputRows: 0, outputRows: 3 },
        filter: { state: "Completed", inputRows: 3, outputRows: 2 },
      },
      results: {
        filter: { 0: { kind: "table", totalRows: 2, revision: 0 } },
        chart: { 1: { kind: "visualization", html: "<p>bars</p>", revision: 0 } },
      },
      errors: [],
      kept: "read",
    });
  });

  it("tells an execution that failed with why, and ends as it did each operator that was still at work", () => {
    const statistics = [
      did("scan", "Completed", 0, 3),
      did("filter", "Running", 3, 1),
      did("limit", "Initializing", 0, 0),
    ];

    expect(recordedExecution(standing(4, "unit lost"), statistics, {})!.errors).toEqual([{ message: "unit lost" }]);
    expect(statesOf(statistics, 4, "unit lost")).toEqual({ scan: "Completed", filter: "Failed", limit: "Failed" });
  });

  it("gives a stopped execution no error, though its record says why it was stopped", () => {
    const recorded = recordedExecution(standing(5, "killed by the user"), [did("scan", "Paused", 0, 1)], {})!;

    expect(recorded.state).toBe("Killed");
    expect(recorded.errors).toEqual([]);
    expect(recorded.operators.scan.state).toBe("Killed");
  });

  it("takes an execution the service closed without an ending for one that failed", () => {
    // Closed while its log still said running, as when its unit was lost.
    expect(recordedExecution(standing(1, "unit lost"), [], {})).toMatchObject({
      state: "Failed",
      errors: [{ message: "unit lost" }],
    });
  });

  it("tells nothing of an execution that has not ended", () => {
    expect(recordedExecution(standing(1, null, true), [did("scan", "Running", 0, 1)], {})).toBeUndefined();
    // Created, and started by no unit yet.
    expect(recordedExecution(standing(6, null, true), [], {})).toBeUndefined();
  });

  it("says how far its results are read", () => {
    expect(recordedExecution(standing(3), [], {}, "reading")!.kept).toBe("reading");
    expect(recordedExecution(standing(3), [], {}, "unreadable")!.kept).toBe("unreadable");
  });
});
