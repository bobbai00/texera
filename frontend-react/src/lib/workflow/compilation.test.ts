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
import {
  externalResource,
  operation,
  read,
  readCode,
  readFile,
  readParameter,
  version,
  workflowContent,
} from "@/testing/workflow";
import { inputSchemas, readableError, readCompilation } from "./compilation";
import { sentWorkflow } from "./graph";

const text = (attributeName: string) => ({ attributeName, attributeType: "string" });

/**
 * A version of the penguins scanned, the scan's result filtered, both results joined, and the scan's result split in
 * two, the second part of which a limit reads.
 */
const workflow = workflowContent(
  [
    operation("CSVFileScan", "scan"),
    operation("Filter", "filter"),
    operation("HashJoin", "join"),
    operation("Split", "split"),
    operation("Limit", "limit"),
  ],
  [
    readFile("penguins", "scan", "penguins.csv"),
    read("scan", "filter"),
    read("scan", "join", 0),
    read("filter", "join", 1),
    read("scan", "split"),
    read("split", "limit", 0, 1),
  ],
  [version("penguins", 7, 1)]
);

describe("readCompilation", () => {
  // The service's answer is to the workflow as it was sent.
  const sent = sentWorkflow(workflow);

  it("reads what each operation puts out on the port that makes each of its results", () => {
    const compilation = readCompilation(
      {
        resultSchemas: {
          "scan:output-0": [text("species")],
          "join:output-0": null,
          "split:output-1": [text("island")],
        },
      },
      sent
    );

    // The filter was not compiled: the service names none of its results.
    expect(compilation.outputSchemas).toEqual({
      scan: [[text("species")]],
      join: [undefined],
      split: [undefined, [text("island")]],
    });
    expect(compilation.errors).toEqual({});
  });

  it("reads nothing of a result the workflow does not have", () => {
    expect(readCompilation({ resultSchemas: { "gone:output-0": [text("species")] } }, sent).outputSchemas).toEqual({});
  });

  it("says in plain words why an operation does not compile", () => {
    const compilation = readCompilation(
      {
        operatorErrors: {
          filter: {
            message:
              "java.lang.RuntimeException: Operator is not configured properly: requirement failed: no predicate",
          },
          join: { message: "", details: "scala.MatchError: null" },
        },
      },
      sent
    );

    expect(compilation.errors).toEqual({ filter: "No predicate", join: "Some settings are missing or not valid." });
  });
});

describe("inputSchemas", () => {
  it("gives each operation the columns of the results read into its inputs, port by port", () => {
    const arriving = inputSchemas(workflow, {
      scan: [[text("species")]],
      filter: [[text("species"), text("island")]],
      split: [[text("species")], [text("island")]],
    });

    expect(arriving.filter).toEqual([[text("species")]]);
    expect(arriving.join).toEqual([[text("species")], [text("species"), text("island")]]);
    // The limit reads the split's second result.
    expect(arriving.limit).toEqual([[text("island")]]);
    // What is read into a setting is a version, which brings no columns.
    expect(arriving.scan).toBeUndefined();
  });

  it("tells an operation that does not compile what arrives at it, and leaves unknown what no one puts out", () => {
    // The filter is not complete, so the service was not asked about it: it has no output, but it has an input.
    const arriving = inputSchemas(workflow, { scan: [[text("species")]] });

    expect(arriving.filter).toEqual([[text("species")]]);
    expect(arriving.join).toEqual([[text("species")], undefined]);
  });

  it("takes what arrives at a port that reads several results from the first of them, in the workflow's order", () => {
    const union = workflowContent(
      [operation("CSVFileScan", "scan"), operation("Filter", "filter"), operation("Union", "union")],
      [read("scan", "filter"), read("filter", "union"), read("scan", "union")]
    );

    expect(inputSchemas(union, { scan: [[text("species")]], filter: [[text("island")]] }).union).toEqual([
      [text("island")],
    ]);
  });

  it("brings no columns from a version read into a parameter or from the code's external resource", () => {
    const udf = {
      ...workflowContent(
        [operation("PythonUDFV2", "udf")],
        [readParameter("resnet", "udf", "weights"), readCode("repo", "udf", "analysis.py")],
        [version("resnet", 9, 3)]
      ),
      externalResources: [externalResource("repo", 21, "9f3b2c1")],
    };

    expect(inputSchemas(udf, {})).toEqual({});
  });
});

describe("readableError", () => {
  it.each([
    ["java.lang.IllegalArgumentException: column x not found", "Column x not found"],
    ["Each sort key must have an attribute selected.", "Each sort key must have an attribute selected."],
    ["java.lang.NullPointerException", "Some settings are missing or not valid."],
    ["", "Some settings are missing or not valid."],
  ])("reads %j as %j", (message, readable) => {
    expect(readableError(message)).toBe(readable);
  });
});
