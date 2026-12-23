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

// What executions recorded of the operations of a workflow, as the catalog answers it, for the tests and stories of an
// operation's executions and a result's history: a workflow that scans the penguins, counts them by island in Python
// and charts the counts. Execution 100, Alice's, failed at the count. Execution 101, which the agent asked for in her
// chat and she approved, scanned a newer version of the penguins and kept the counts as a version of a result.
// Execution 102 reused those counts and charted them.

import type { OperatorExecution, OperatorExecutionRef, OperatorRead } from "@/components/resource/catalog";

export const recordIds = {
  workflow: 34,
  penguins: 3,
  unit: 55,
  chat: 57,
  counts: 61,
  executions: { failed: 100, asked: 101, charted: 102 },
} as const;

const { executions } = recordIds;
const at = (minute: number) => new Date(Date.UTC(2026, 11, 22, 9, minute)).toISOString();
const alice = { uid: 2, name: "Alice" };
const unit = { rid: recordIds.unit, kind: "computing-unit", name: "Big unit" } as const;
const tools = { environment: 81, name: "penguin tools", vno: 2, python: "3.12.8", gpu: false };

/** The operators on the canvas, by their ids, with their names there. */
export const operatorNames: Record<string, string> = {
  scan: "Penguins",
  count: "Count by island",
  chart: "Island chart",
};

const made = (eid: number, operatorId: string): OperatorExecutionRef => ({
  workflow: recordIds.workflow,
  eid,
  operatorId,
});

/** The scan's read of a version of the penguins, by the file it names. */
const penguins = (vno: number): OperatorRead => ({
  port: "setting:fileName",
  node: `penguins-v${vno}`,
  rid: recordIds.penguins,
  kind: "dataset",
  name: "penguins",
  vno,
  file: "biscoe.csv",
});

/** A read of what another operation of the workflow makes, which the execution named made. */
const resultOf = (operatorId: string, by?: number): OperatorRead => ({
  port: "input-0",
  node: `${operatorId}:output-0`,
  operation: operatorId,
  ...(by !== undefined && { madeBy: made(by, operatorId) }),
});

/** What an execution recorded of an operation, as it ran, with what else is given. */
const record = (
  eid: number,
  operatorId: string,
  minute: number,
  rest: Partial<OperatorExecution>
): OperatorExecution => ({
  ...made(eid, operatorId),
  vno: 1,
  operatorType: { scan: "CSVFileScan", count: "PythonUDFV2", chart: "BarChart" }[operatorId] ?? operatorId,
  operatorVersion: "N/A",
  name: operatorNames[operatorId],
  settings: {},
  reused: false,
  outcome: "completed",
  startedAt: at(minute),
  endedAt: at(minute + 1),
  askedBy: alice,
  computingUnit: unit,
  reads: [],
  outputs: [],
  ...rest,
});

const counting = "def process_table(self, table, port):\n    yield table.groupby('island').size()";

/** What each execution recorded of each operation, by execution and then operation. */
export const records = {
  failed: {
    scan: record(executions.failed, "scan", 0, { settings: { fileName: "biscoe.csv" }, reads: [penguins(1)] }),
    count: record(executions.failed, "count", 0, {
      outcome: "failed",
      error: "NameError: name 'table_' is not defined",
      settings: { code: counting },
      environment: tools,
      reads: [resultOf("scan", executions.failed)],
    }),
  },
  asked: {
    scan: record(executions.asked, "scan", 10, {
      vno: 2,
      settings: { fileName: "biscoe.csv" },
      agent: "Texera Agent",
      askedIn: { conversation: recordIds.chat, seq: 3 },
      approvedBy: alice,
      reads: [penguins(2)],
    }),
    count: record(executions.asked, "count", 10, {
      vno: 2,
      settings: { code: counting },
      agent: "Texera Agent",
      askedIn: {
        conversation: recordIds.chat,
        seq: 3,
        message: {
          seq: 3,
          role: "user",
          content: [{ type: "text", text: "Count the penguins on each island." }],
          sender: alice,
          creationTime: at(9),
        },
      },
      approvedBy: alice,
      environment: tools,
      reads: [resultOf("scan", executions.asked)],
      outputs: [
        {
          node: "count:output-0",
          port: 0,
          rows: 3,
          version: { rid: recordIds.counts, vno: 1, creationTime: at(11), name: "Counts by island" },
        },
      ],
    }),
  },
  charted: {
    count: record(executions.charted, "count", 20, {
      vno: 2,
      reused: true,
      settings: { code: counting },
      reads: [resultOf("scan")],
      outputs: [{ node: "count:output-0", port: 0, rows: 3, reusedFrom: executions.asked }],
    }),
    chart: record(executions.charted, "chart", 20, {
      vno: 2,
      settings: { x: "island", y: "count" },
      reads: [resultOf("count", executions.asked)],
      outputs: [{ node: "chart:output-0", port: 0, rows: 1 }],
    }),
  },
} satisfies Record<string, Record<string, OperatorExecution>>;

/** The executions of the count, newest first, as its card lists them. */
export const countExecutions: OperatorExecution[] = [records.charted.count, records.asked.count, records.failed.count];

/** The history of the chart in execution 102: its record, then the counts it read, from 101, then what they read. */
export const chartHistory: OperatorExecution[] = [records.charted.chart, records.asked.count, records.asked.scan];
