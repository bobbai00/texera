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

import { describe, expect, test } from "bun:test";
import {
  createErrorResult,
  formatOperatorOutput,
  formatSampleTuplesAsTsv,
  getOperatorErrorText,
  tupleColumns,
  tupleToRecord,
  isErrorResult,
} from "./tools-utility";
import {
  OperatorState,
  WorkflowFatalErrorType,
  type IndexedTuple,
  type OperatorExecutionSummary,
  type Tuple,
  type WebOutputMode,
  type WorkflowFatalError,
} from "../../types/execution";

function makeFatal(message: string): WorkflowFatalError {
  return {
    type: { name: WorkflowFatalErrorType.EXECUTION_FAILURE },
    timestamp: { seconds: 0, nanos: 0 },
    message,
    details: "",
    operatorId: "",
    workerId: "",
  };
}

// Build an engine-style Tuple with an all-STRING schema from a column->value record.
function recordToTuple(record: Record<string, unknown>): Tuple {
  return {
    schema: { attributes: Object.keys(record).map(name => ({ attributeName: name, attributeType: "string" })) },
    fields: Object.values(record),
  };
}

function toSampleTuples(records: ReadonlyArray<Record<string, unknown>>): ReadonlyArray<IndexedTuple> {
  return records.map((record, rowIndex) => [rowIndex, recordToTuple(record)]);
}

function makeResultOpInfo(
  records: ReadonlyArray<Record<string, unknown>>,
  resultMode: WebOutputMode = { type: "PaginationMode" }
): OperatorExecutionSummary {
  return {
    state: OperatorState.COMPLETED,
    errorMessages: [],
    resultSummary: { resultMode, sampleTuples: toSampleTuples(records), totalTuplesCount: records.length },
  };
}

describe("getOperatorErrorText", () => {
  test("joins the messages of every fatal error", () => {
    const opInfo = { state: OperatorState.FAILED, errorMessages: [makeFatal("e1"), makeFatal("e2")] };
    expect(getOperatorErrorText(opInfo)).toBe("e1; e2");
  });

  test("ignores errors whose message is empty", () => {
    const opInfo = { state: OperatorState.FAILED, errorMessages: [makeFatal(""), makeFatal("real")] };
    expect(getOperatorErrorText(opInfo)).toBe("real");
  });

  test("returns an empty string when every error message is empty", () => {
    const opInfo = { state: OperatorState.COMPLETED, errorMessages: [makeFatal("")] };
    expect(getOperatorErrorText(opInfo)).toBe("");
  });

  test("returns an empty string when there are no errors", () => {
    const opInfo = { state: OperatorState.COMPLETED, errorMessages: [] };
    expect(getOperatorErrorText(opInfo)).toBe("");
  });
});

describe("tupleColumns / tupleToRecord", () => {
  const tuple: Tuple = {
    schema: {
      attributes: [
        { attributeName: "z", attributeType: "string" },
        { attributeName: "a", attributeType: "string" },
      ],
    },
    fields: [1, 2],
  };

  test("tupleColumns returns column names in schema order", () => {
    expect(tupleColumns(tuple)).toEqual(["z", "a"]);
  });

  test("tupleToRecord projects fields back onto their column names", () => {
    expect(tupleToRecord(tuple)).toEqual({ z: 1, a: 2 });
  });

  test("tupleColumns is empty for a schema with no attributes", () => {
    expect(tupleColumns({ schema: { attributes: [] }, fields: [] })).toEqual([]);
  });
});

describe("formatSampleTuplesAsTsv", () => {
  test("returns empty string for no tuples or tuples with no columns", () => {
    expect(formatSampleTuplesAsTsv([])).toBe("");
    expect(formatSampleTuplesAsTsv([[0, { schema: { attributes: [] }, fields: [] }]])).toBe("");
  });

  test("formats tab-separated header and row values with index column", () => {
    const rows = [
      { colA: "val1", colB: 10, colC: null, colD: true },
      { colA: "line\nbreak", colB: 20, colC: "NULL", colD: false },
    ];
    const lines = formatSampleTuplesAsTsv(toSampleTuples(rows)).split("\n");
    expect(lines[0]).toBe("\tcolA\tcolB\tcolC\tcolD");
    expect(lines[1]).toBe("0\tval1\t10\tNaN\ttrue");
    expect(lines[2]).toBe("1\tline\\nbreak\t20\tNaN\tfalse");
  });
});

describe("formatOperatorOutput - charLimit truncation", () => {
  const rows = Array.from({ length: 100 }, (_, i) => ({ a: i, b: "x".repeat(20) }));
  const opInfo = makeResultOpInfo(rows);

  test("without charLimit keeps every row", () => {
    const out = formatOperatorOutput(opInfo);
    expect(out).toContain("\n0\t0\t");
    expect(out).toContain("\n50\t50\t");
    expect(out).toContain("\n99\t99\t");
  });

  test("charLimit keeps head and tail rows and drops the middle", () => {
    const out = formatOperatorOutput(opInfo, 300);
    expect(out).toContain("Output table shape: (100, 2)");
    expect(out).toContain("\ta\tb");
    expect(out).toContain("\n0\t0\t");
    expect(out).toContain("\n99\t99\t");
    expect(out).not.toContain("\n50\t50\t");
  });

  test("charLimit larger than the table leaves it untouched", () => {
    expect(formatOperatorOutput(opInfo, 1_000_000)).toBe(formatOperatorOutput(opInfo));
  });

  test("tiny charLimit still keeps at least one row", () => {
    const out = formatOperatorOutput(opInfo, 1);
    expect(out).toContain("\n0\t0\t");
  });

  test("visualization content is skipped even when charLimit is set", () => {
    const html = "<html>" + "y".repeat(5000) + "</html>";
    const vizInfo = makeResultOpInfo([{ "html-content": html }], { type: "SetSnapshotMode" });
    const out = formatOperatorOutput(vizInfo, 100_000);
    expect(out).not.toContain("<html>");
    expect(out).toContain("<skipped: visualization content>");
  });
});

describe("createErrorResult", () => {
  test("wraps the error with the [ERROR] prefix", () => {
    expect(createErrorResult("boom")).toBe("[ERROR] boom");
  });

  test("keeps the prefix even for empty error text", () => {
    expect(createErrorResult("")).toBe("[ERROR] ");
  });
});

describe("isErrorResult", () => {
  test("recognizes output produced by createErrorResult", () => {
    expect(isErrorResult(createErrorResult("boom"))).toBe(true);
  });

  test("does not classify ordinary strings or non-string output as errors", () => {
    expect(isErrorResult("ok")).toBe(false);
    expect(isErrorResult({ error: "boom" })).toBe(false);
  });

  test("reads the words of a result that carries more than words, which a failed call's start with [ERROR]", () => {
    expect(isErrorResult({ text: createErrorResult("boom"), execution: { id: 3 } })).toBe(true);
    // A change that stands is no failure, whatever the execution after it gave.
    expect(isErrorResult({ text: "Changed the workflow:\n- op1: deleted\n\n[ERROR] Execution failed" })).toBe(false);
  });
});
