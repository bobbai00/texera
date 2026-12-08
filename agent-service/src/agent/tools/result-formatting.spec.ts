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
import { formatOperatorOutput, formatOperatorRecords, formatOperatorShape } from "./tools-utility";
import {
  ConsoleMessageType,
  OperatorState,
  type IndexedTuple,
  type OperatorExecutionSummary,
  type WebOutputMode,
  type Tuple,
} from "../../types/execution";

// Build an engine-style Tuple with an all-STRING schema from a column->value record,
// matching the adapter's representation of backend-truncated samples.
function recordToTuple(record: Record<string, any>): Tuple {
  return {
    schema: { attributes: Object.keys(record).map(name => ({ attributeName: name, attributeType: "string" })) },
    fields: Object.values(record),
  };
}

function toSampleTuples(records: ReadonlyArray<Record<string, any>>): ReadonlyArray<IndexedTuple> {
  return records.map((record, rowIndex) => [rowIndex, recordToTuple(record)]);
}

interface OpInfoOverrides {
  readonly state?: OperatorState;
  readonly outputTuples?: number;
  readonly totalTuplesCount?: number;
  readonly warnings?: ReadonlyArray<string>;
  readonly result?: ReadonlyArray<Record<string, any>>;
  readonly sampleTuples?: ReadonlyArray<IndexedTuple>;
  readonly resultMode?: WebOutputMode;
}

function makeOpInfo(overrides: OpInfoOverrides = {}): OperatorExecutionSummary {
  const hasResult = overrides.result !== undefined || overrides.sampleTuples !== undefined;
  const resultSummary = hasResult
    ? {
        resultMode: overrides.resultMode ?? ({ type: "PaginationMode" } as const),
        sampleTuples: overrides.sampleTuples ?? toSampleTuples(overrides.result ?? []),
        totalTuplesCount: overrides.totalTuplesCount ?? overrides.outputTuples ?? 0,
      }
    : undefined;
  const consoleMessages = overrides.warnings?.map(warning => ({
    msgType: ConsoleMessageType.PRINT,
    title: warning,
    message: "",
  }));

  return {
    state: overrides.state ?? OperatorState.COMPLETED,
    errorMessages: [],
    ...(resultSummary ? { resultSummary } : {}),
    // Warnings are derived from console messages whose title is "WARNING: ...".
    ...(consoleMessages ? { consoleMessages } : {}),
  };
}

// formatOperatorOutput is what get_operator_result shows the model for a kept result: its shape, its warnings and
// its records. An execution's answer gives the same in two parts: a line for each operator (formatOperatorShape),
// and the records of the ones it shows (formatOperatorRecords).
describe("formatOperatorOutput - early returns", () => {
  test("returns (no result data) when result is undefined", () => {
    const out = formatOperatorOutput(makeOpInfo());
    expect(out).toBe("(no result data)");
  });

  test("empty array result emits the zero-column shape only", () => {
    const out = formatOperatorOutput(makeOpInfo({ result: [], outputTuples: 0 }));
    expect(out.split("\n")).toEqual(["Output table shape: (0, 0)"]);
  });
});

describe("formatOperatorOutput - table shape and metadata", () => {
  test("uses outputTuples for row count when totalTuplesCount missing", () => {
    const out = formatOperatorOutput(makeOpInfo({ outputTuples: 7, result: [{ a: 1, b: 2 }] }));
    expect(out).toContain("Output table shape: (7, 2)");
  });

  test("totalTuplesCount overrides outputTuples in output shape", () => {
    const out = formatOperatorOutput(makeOpInfo({ outputTuples: 7, totalTuplesCount: 999, result: [{ a: 1, b: 2 }] }));
    expect(out).toContain("Output table shape: (999, 2)");
  });

  test("counts every result tuple key as a column", () => {
    const out = formatOperatorOutput(
      makeOpInfo({
        outputTuples: 1,
        result: [{ "html-content": "<x/>", label: "chart" }],
      })
    );
    expect(out).toContain("Output table shape: (1, 2)");
  });

  test("appends warnings after metadata lines", () => {
    const out = formatOperatorOutput(
      makeOpInfo({
        outputTuples: 1,
        result: [{ a: 1 }],
        warnings: ["WARNING: truncated to 1 row", "WARNING: something else"],
      })
    );
    const lines = out.split("\n");
    expect(lines[0]).toBe("Output table shape: (1, 1)");
    expect(lines[1]).toBe("WARNING: truncated to 1 row");
    expect(lines[2]).toBe("WARNING: something else");
  });
});

describe("formatOperatorOutput - visualization rows", () => {
  test("strips html-content and json-content payloads when result mode is visualization", () => {
    const out = formatOperatorOutput(
      makeOpInfo({
        outputTuples: 1,
        resultMode: { type: "SetSnapshotMode" },
        result: [
          {
            "html-content": "<div>hidden</div>",
            "json-content": '{"big":1}',
            label: "chart",
          },
        ],
      })
    );
    expect(out).toContain("<skipped: visualization content>");
    expect(out).not.toContain("<div>hidden</div>");
    expect(out).not.toContain('{"big":1}');
    expect(out).toContain("chart");
  });

  test("keeps the words of a chart that could not be drawn, which say what to fix", () => {
    const out = formatOperatorOutput(
      makeOpInfo({
        outputTuples: 1,
        resultMode: { type: "SetSnapshotMode" },
        result: [
          {
            "html-content":
              "<h1>Bar chart is not available.</h1>\n              <p>Reason is: Fields should not have the same value. </p>",
          },
        ],
      })
    );
    expect(out).toContain(
      "<chart not drawn: Bar chart is not available. Reason is: Fields should not have the same value.>"
    );
    expect(out).not.toContain("<h1>");
    expect(out).not.toContain("<skipped: visualization content>");
  });

  test("table result mode leaves visualization payload fields untouched", () => {
    const out = formatOperatorOutput(
      makeOpInfo({
        outputTuples: 1,
        resultMode: { type: "PaginationMode" },
        result: [{ "html-content": "<keep/>" }],
      })
    );
    expect(out).toContain("<keep/>");
    expect(out).not.toContain("<skipped: visualization content>");
  });

  test("table rows render all tuple columns and shape agrees", () => {
    const out = formatOperatorOutput(
      makeOpInfo({
        outputTuples: 1,
        result: [{ value: 1 }],
      })
    );
    const lines = out.split("\n");
    expect(out).toContain("Output table shape: (1, 1)");
    // The header line follows the shape line.
    expect(lines[1]).toBe("\tvalue");
    expect(lines[2]).toBe("0\t1");
  });
});

describe("jsonToTableFormat - cell coercion via formatOperatorOutput", () => {
  function tableLines(opInfo: OpInfoOverrides): string[] {
    const out = formatOperatorOutput(makeOpInfo({ outputTuples: 1, ...opInfo }));
    // Skip the shape line.
    return out.split("\n").slice(1);
  }

  test("null is rendered as NaN, undefined as empty cell", () => {
    const [header, row] = tableLines({ result: [{ a: null, b: undefined }] });
    expect(header).toBe("\ta\tb");
    expect(row).toBe("0\tNaN\t");
  });

  test('string "NULL" sentinel is normalized to NaN', () => {
    const [, row] = tableLines({ result: [{ x: "NULL" }] });
    expect(row).toBe("0\tNaN");
  });

  test("number and boolean cells are stringified directly", () => {
    const [, row] = tableLines({ result: [{ n: 3.5, b: true, f: false }] });
    expect(row).toBe("0\t3.5\ttrue\tfalse");
  });

  test("tabs and newlines inside string cells are escape-encoded", () => {
    const [, row] = tableLines({ result: [{ s: "a\tb\nc" }] });
    expect(row).toBe("0\ta\\tb\\nc");
  });

  test("object and array cells are JSON-stringified", () => {
    const [, row] = tableLines({ result: [{ obj: { k: 1 }, arr: [1, 2] }] });
    expect(row).toBe('0\t{"k":1}\t[1,2]');
  });
});

describe("jsonToTableFormat - row index gaps", () => {
  test("inserts ... separator when rowIndex skips ahead", () => {
    const out = formatOperatorOutput(
      makeOpInfo({
        outputTuples: 2,
        sampleTuples: [
          [0, recordToTuple({ v: "a" })],
          [5, recordToTuple({ v: "b" })],
        ],
      })
    );
    const lines = out.split("\n");
    // header, row0, gap marker, row5
    expect(lines[lines.length - 4]).toBe("\tv");
    expect(lines[lines.length - 3]).toBe("0\ta");
    expect(lines[lines.length - 2]).toBe("...\t...");
    expect(lines[lines.length - 1]).toBe("5\tb");
  });

  test("no separator is emitted between consecutive rowIndex values", () => {
    const out = formatOperatorOutput(
      makeOpInfo({
        outputTuples: 2,
        sampleTuples: [
          [0, recordToTuple({ v: "a" })],
          [1, recordToTuple({ v: "b" })],
        ],
      })
    );
    expect(out).not.toContain("...\t...");
  });

  test("non-zero starting rowIndex does not emit a leading gap marker", () => {
    const out = formatOperatorOutput(makeOpInfo({ outputTuples: 1, sampleTuples: [[9, recordToTuple({ v: "z" })]] }));
    expect(out).not.toContain("...\t...");
    expect(out.endsWith("9\tz")).toBe(true);
  });
});

describe("formatOperatorShape - an operator's line in an execution's answer", () => {
  test("gives the rows and the columns of the whole table, with the columns' names", () => {
    const one = formatOperatorShape("op1", makeOpInfo({ totalTuplesCount: 1, result: [{ region: "N" }] }));
    const many = formatOperatorShape(
      "op2",
      makeOpInfo({ totalTuplesCount: 1200, result: [{ region: "N", sales: 3 }] })
    );

    expect(one).toBe("- op1: 1 row, 1 column (region)");
    expect(many).toBe("- op2: 1200 rows, 2 columns (region, sales)");
  });

  test("names at most 24 columns, and counts the others", () => {
    const wide = Object.fromEntries(Array.from({ length: 26 }, (_, index) => [`c${index}`, index]));

    const line = formatOperatorShape("op1", makeOpInfo({ totalTuplesCount: 5, result: [wide] }));

    expect(line).toBe(
      `- op1: 5 rows, 26 columns (${Array.from({ length: 24 }, (_, index) => `c${index}`).join(", ")}, and 2 more)`
    );
  });

  test("gives the rows alone for a table without a sampled row, and says when there is no table", () => {
    expect(formatOperatorShape("op1", makeOpInfo({ result: [], totalTuplesCount: 0 }))).toBe("- op1: 0 rows");
    expect(formatOperatorShape("op1", makeOpInfo())).toBe("- op1: no output table");
  });

  test("puts the operator's warnings under its line", () => {
    const line = formatOperatorShape(
      "op1",
      makeOpInfo({ totalTuplesCount: 1, result: [{ a: 1 }], warnings: ["WARNING: truncated to 1 row", "just info"] })
    );

    expect(line).toBe("- op1: 1 row, 1 column (a)\n  WARNING: truncated to 1 row");
  });
});

describe("formatOperatorRecords - the records an execution's answer shows", () => {
  test("gives the sampled records alone: neither the shape nor the warnings, which the operator's line has", () => {
    const records = formatOperatorRecords(
      makeOpInfo({ totalTuplesCount: 9, result: [{ a: 1, b: "x" }], warnings: ["WARNING: truncated to 1 row"] })
    );

    expect(records).toBe("\ta\tb\n0\t1\tx");
  });

  test("is empty for a result without records, and for no result", () => {
    expect(formatOperatorRecords(makeOpInfo({ result: [], totalTuplesCount: 0 }))).toBe("");
    expect(formatOperatorRecords(makeOpInfo())).toBe("");
  });

  test("keeps the head and the tail of the records within a limit, and redacts a chart's page", () => {
    const rows = Array.from({ length: 12 }, (_, index) => ({ col: `value-${index}` }));
    expect(formatOperatorRecords(makeOpInfo({ result: rows }), 40).split("\n")).toEqual([
      "\tcol",
      "0\tvalue-0",
      "11\tvalue-11",
    ]);

    const chart = makeOpInfo({ resultMode: { type: "SetSnapshotMode" }, result: [{ "html-content": "<div>x</div>" }] });
    expect(formatOperatorRecords(chart)).toBe("\thtml-content\n0\t<skipped: visualization content>");
  });
});
