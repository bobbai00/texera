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
import { WorkflowState } from "../workflow-state";
import type { WorkflowContent } from "../../types/workflow";
import { CompileRefused, type WorkflowCompilationResponse, type WorkflowFatalError } from "../../api/compile-api";
import {
  OperatorState,
  WorkflowFatalErrorType,
  type OperatorExecutionSummary,
  type Tuple,
} from "../../types/execution";
import {
  createGetOperatorResultTool,
  createGetWorkflowTool,
  describeWorkflow,
  operatorResult,
  type WorkflowReadContext,
} from "./workflow-read-tools";
import { formatOperatorOutput } from "./tools-utility";
import {
  externalResource,
  operation,
  pipeline,
  read,
  resultVersion,
  version,
  workflowOf,
} from "../../testing/workflow.fixture";

/** A tool as the SDK calls it. */
type Callable = { execute: (input: object, options: object) => Promise<unknown> };

function fatalError(message: string, operatorId = "op1"): WorkflowFatalError {
  return {
    type: { name: WorkflowFatalErrorType.EXECUTION_FAILURE },
    timestamp: { seconds: 0, nanos: 0 },
    message,
    details: "",
    operatorId,
    workerId: "",
  };
}

function tuple(row: Record<string, unknown>): Tuple {
  return {
    schema: { attributes: Object.keys(row).map(name => ({ attributeName: name, attributeType: "string" })) },
    fields: Object.values(row),
  };
}

function completed(rows: Record<string, unknown>[], total = rows.length): OperatorExecutionSummary {
  return {
    state: OperatorState.COMPLETED,
    errorMessages: [],
    resultSummary: {
      resultMode: { type: "PaginationMode" },
      sampleTuples: rows.map((row, i) => [i, tuple(row)] as const),
      totalTuplesCount: total,
    },
  };
}

function failed(message: string): OperatorExecutionSummary {
  return { state: OperatorState.FAILED, errorMessages: [fatalError(message)] };
}

/** An operation the unit only counted the rows of: its result was not kept. */
const counted = (rows: number): OperatorExecutionSummary => ({
  state: OperatorState.COMPLETED,
  errorMessages: [],
  outputTuples: rows,
});

/** A failure as the execute tool stores it: a fixed header, a section label, then the traceback. */
const PYTHON_FAILURE = [
  "Execution failed due to the following error:",
  "Execution error:",
  "  op1: Traceback (most recent call last):",
  '  File "udf.py", line 3, in process_tuple',
  "    yield tuple_['a'] / 0",
  "ZeroDivisionError: division by zero",
].join("\n");

const holding = (content: WorkflowContent): WorkflowState => {
  const state = new WorkflowState();
  state.setWorkflowContent(content);
  return state;
};

/** A read context over a workflow; compiling answers with `compilation` unless told otherwise. */
function contextOf(
  content: WorkflowContent,
  options: {
    compilation?: WorkflowCompilationResponse | null;
    compileError?: Error;
    results?: Record<string, OperatorExecutionSummary>;
    outdated?: string[];
    charLimit?: number;
  } = {}
): WorkflowReadContext & { compiles: () => number } {
  let compiles = 0;
  return {
    workflowState: holding(content),
    compileWorkflow: async () => {
      compiles++;
      if (options.compileError) throw options.compileError;
      return options.compilation === undefined ? { resultSchemas: {}, operatorErrors: {} } : options.compilation;
    },
    getResult: operationId => {
      const summary = options.results?.[operationId];
      return summary ? { summary, outdated: (options.outdated ?? []).includes(operationId) } : undefined;
    },
    getResultCharLimit: () => options.charLimit,
    compiles: () => compiles,
  };
}

/** A scan of version 3 of dataset 12 that a UDF reads, which does the work of a repository's function. */
function scannedWithCode(): WorkflowContent {
  return workflowOf({
    operations: [
      operation("op1", "TestFileScan", { name: "Load sales", settings: { title: "sales", count: 0, empty: "" } }),
      operation("op2", "TestUDF", { name: "Fit", settings: { code: "def f(): pass", options: { a: 1 } } }),
    ],
    versions: [version("v1", 12, 3)],
    externalResources: [externalResource("e1", 40, "fitting", "abc123")],
    reads: [
      read("v1", "op1", "setting:fileName", { file: "sales.csv" }),
      read("op1:output-0", "op2"),
      read("e1", "op2", "code", { file: "src/fit.py", symbol: "fit" }),
    ],
    kept: ["op2:output-0"],
  });
}

/** The section of the listing for one operation. */
const sectionOf = (listing: string, id: string): string => {
  const start = listing.indexOf(`### Operation \`${id}\``);
  const end = listing.indexOf("\n### ", start + 1);
  return listing.slice(start, end === -1 ? undefined : end).trimEnd();
};

describe("get_workflow", () => {
  test("says the workflow is empty, without compiling it", async () => {
    const context = contextOf(workflowOf({ operations: [] }));
    expect(await describeWorkflow(context)).toBe("The workflow is empty.");
    expect(context.compiles()).toBe(0);
  });

  test("lists the versions and external resources the workflow reads, each by its ids, before the operations", async () => {
    const listing = await describeWorkflow(contextOf(scannedWithCode()));
    expect(listing).toStartWith(
      "## Resources\n\n" +
        "- Version `v1`: rid 12 vno 3\n" +
        "- External resource `e1`: rid 40 (fitting, revision abc123)\n\n" +
        "## Operations\n\n### Operation `op1` (TestFileScan)\n"
    );
  });

  test("lists a version of a kept result the workflow reads by its id, with how a data port reads it", async () => {
    const content = workflowOf({
      operations: [operation("op1")],
      resultVersions: [resultVersion("result-version-1", 81, 2)],
      reads: [read("result-version-1", "op1")],
    });

    const listing = await describeWorkflow(contextOf(content));

    expect(listing).toStartWith(
      "## Resources\n\n" +
        '- Version of a kept result `result-version-1`: result 81 vno 2, read into a data port as {"result": "result-version-1"}\n\n'
    );
    expect(sectionOf(listing, "op1")).toContain("  input-0 ← result-version-1 (version 2 of kept result 81)");
  });

  test("gives each operation its name, what it reads into each port, its settings, and the results it makes", async () => {
    const compilation: WorkflowCompilationResponse = {
      resultSchemas: {
        "op1:output-0": [
          { attributeName: "region", attributeType: "string" },
          { attributeName: "sales", attributeType: "integer" },
        ],
        "op2:output-0": null,
      },
      operatorErrors: {},
    };
    const listing = await describeWorkflow(contextOf(scannedWithCode(), { compilation }));

    expect(sectionOf(listing, "op1")).toBe(
      [
        "### Operation `op1` (TestFileScan)",
        "Name: Load sales",
        "Reads:",
        "  setting:fileName ← rid 12 vno 3, file sales.csv",
        "Settings:",
        "  title: sales",
        "  count: 0",
        "Makes:",
        "  `op1:output-0`: [region: string, sales: integer]",
        "Result: none at hand",
      ].join("\n")
    );
    expect(sectionOf(listing, "op2")).toBe(
      [
        "### Operation `op2` (TestUDF)",
        "Name: Fit",
        "Reads:",
        "  input-0 ← op1:output-0 [region: string, sales: integer]",
        "  code ← rid 40 (fitting, revision abc123), file src/fit.py, symbol fit",
        "Settings:",
        "  code: def f(): pass",
        '  options: {"a":1}',
        "Makes:",
        "  `op2:output-0` (kept): columns not known",
        "Result: none at hand",
      ].join("\n")
    );
  });

  test("lists each operation after those it reads, whatever their order on the workflow", async () => {
    const content = pipeline();
    content.operations.reverse();
    const listing = await describeWorkflow(contextOf(content));
    const at = (id: string) => listing.indexOf(`### Operation \`${id}\``);
    expect(at("op1")).toBeLessThan(at("op2"));
    expect(at("op2")).toBeLessThan(at("op3"));
  });

  test("says an operation is disabled, and gives its compilation error", async () => {
    const content = pipeline();
    content.operations[2].disabled = true;
    const listing = await describeWorkflow(
      contextOf(content, {
        compilation: { resultSchemas: {}, operatorErrors: { op2: fatalError("column x does not exist", "op2") } },
      })
    );
    expect(sectionOf(listing, "op3")).toContain("Disabled: no execution executes it.");
    expect(sectionOf(listing, "op2")).toContain("Compilation Error: column x does not exist");
    expect(sectionOf(listing, "op1")).not.toContain("Disabled");
  });

  test("says why no columns are listed: the service refused the workflow, failed, or gave no answer", async () => {
    const refused = await describeWorkflow(
      contextOf(pipeline(), {
        compileError: new CompileRefused("Operation op1 holds a value for its setting fileName."),
      })
    );
    expect(refused).toEndWith(
      "\n\nNo columns: compiling the workflow failed (Operation op1 holds a value for its setting fileName.)."
    );
    expect(refused).toContain("`op1:output-0`: columns not known");

    expect(await describeWorkflow(contextOf(pipeline(), { compilation: null }))).toEndWith(
      "No columns: compiling the workflow failed (the compiling service gave no answer)."
    );
  });

  test("tells for each operation whether it has a result, how big it is, or why it failed", async () => {
    const content = workflowOf({
      operations: ["none", "table", "single", "zero", "bad", "empty", "only-counted", "stale"].map(id =>
        operation(id, "TestScan")
      ),
    });
    const listing = await describeWorkflow(
      contextOf(content, {
        results: {
          table: completed([{ a: 1, b: 2 }], 150),
          single: completed([{ a: 1 }]),
          zero: completed([], 0),
          bad: failed(PYTHON_FAILURE),
          empty: { state: OperatorState.COMPLETED, errorMessages: [] },
          "only-counted": counted(1200),
          stale: completed([{ a: 1 }]),
          // A result of an operation no longer on the workflow is not listed.
          deleted: completed([{ a: 1 }]),
        },
        outdated: ["stale"],
      })
    );

    const resultOf = (id: string) =>
      sectionOf(listing, id)
        .split("\n")
        .find(line => line.startsWith("Result: "));
    expect(resultOf("none")).toBe("Result: none at hand");
    expect(resultOf("table")).toBe("Result: 150 rows, 2 columns");
    expect(resultOf("single")).toBe("Result: 1 row, 1 column");
    expect(resultOf("zero")).toBe("Result: 0 rows");
    // The exception, not the failure text's fixed header.
    expect(resultOf("bad")).toBe("Result: failed: ZeroDivisionError: division by zero");
    expect(resultOf("empty")).toBe("Result: executed, no output table");
    expect(resultOf("only-counted")).toBe("Result: 1200 rows, not kept");
    expect(resultOf("stale")).toBe(
      "Result: outdated, it or an operation it reads from changed after its last execution"
    );
    expect(listing).not.toContain("deleted");
    // The records themselves are left to get_operator_result.
    expect(listing).not.toContain("Output table shape");
  });

  test("is a tool that takes no input and returns the listing", async () => {
    const tool = createGetWorkflowTool(contextOf(pipeline()));
    expect(tool.description).toContain("get_operator_result");
    expect(await (tool as unknown as Callable).execute({}, {})).toStartWith("## Operations\n\n### Operation `op1`");
  });
});

describe("get_operator_result", () => {
  const rows = Array.from({ length: 30 }, (_, i) => ({ id: i, name: `row-${i}-${"x".repeat(40)}` }));
  const content = workflowOf({
    operations: ["op1", "op2", "op3", "op4", "op5", "op6"].map(id => operation(id, "TestScan")),
  });
  const context = contextOf(content, {
    results: {
      op1: completed(rows),
      op2: failed(PYTHON_FAILURE),
      op4: { state: OperatorState.COMPLETED, errorMessages: [] },
      op5: completed(rows),
      op6: counted(1),
      gone: completed(rows),
    },
    outdated: ["op5"],
    charLimit: 300,
  });

  test("returns the latest result within the result size limit, without claiming an execution now", () => {
    const result = operatorResult(context, "op1");
    expect(result).toBe(`Latest result of operation op1:\n${formatOperatorOutput(completed(rows), 300)}`);
    expect(result).toStartWith("Latest result of operation op1:\nOutput table shape: (30, 2)");
  });

  test("returns the whole error an operation failed with", () => {
    expect(operatorResult(context, "op2")).toBe(`Operation op2 failed when it was last executed:\n${PYTHON_FAILURE}`);
  });

  test("says when no result of an operation is at hand, or it has no output table", () => {
    expect(operatorResult(context, "op3")).toBe(
      "No result of operation op3 is at hand: execute up to its result for one."
    );
    expect(operatorResult(context, "op4")).toBe("Operation op4 was executed and has no output table.");
  });

  test("says that an operation whose result was not kept gave rows, and how to see them", () => {
    expect(operatorResult(context, "op6")).toBe(
      "Operation op6 gave 1 row, and its result was not kept, so its records are not at hand. Execute up to " +
        "op6:output-0 to see them."
    );
  });

  test("withholds an outdated result and says to execute again", () => {
    expect(operatorResult(context, "op5")).toBe(
      "Operation op5's latest result is outdated: it or an operation it reads from changed after that execution. " +
        "Execute it again for a current result."
    );
  });

  test("fails for an operation that is not on the workflow, and names the operation of a result it is given", () => {
    expect(operatorResult(context, "gone")).toBe("[ERROR] Operation gone not found");
    expect(operatorResult(context, "op1:output-0")).toBe(
      "[ERROR] op1:output-0 is a result: give the id of the operation that makes it, op1."
    );
  });

  test("is a tool that takes the operation's id, and says it executes nothing", async () => {
    const tool = createGetOperatorResultTool(context);
    expect(tool.description).toContain("It takes the operation's id");
    expect(tool.description).toContain("does not execute anything");
    expect(await (tool as unknown as Callable).execute({ operatorId: "op3" }, {})).toBe(
      "No result of operation op3 is at hand: execute up to its result for one."
    );
  });
});
