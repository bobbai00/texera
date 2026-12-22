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
  operation,
  operatorMetadata,
  read,
  readFile,
  readParameter,
  schemaOf,
  version,
  workflowContent,
} from "@/testing/workflow";
import type { OperatorSchema } from "./operator-schema";
import { columnProblems, operatorProblems } from "./validation";

const schemas = new Map(operatorMetadata.operators.map(schema => [schema.operatorType, schema]));
const penguins = version("penguins", 7, 1);
const resnet = version("resnet", 9, 3);

/** The test fixture's types, with a UDF whose type asks each of its parameters for a value, as a schema may. */
function withStrictParameters(): Map<string, OperatorSchema> {
  const udf = structuredClone(schemaOf("PythonUDFV2"));
  const parameter = udf.jsonSchema.definitions?.UiUDFParameter;
  if (!parameter?.properties?.value) throw new Error("The test fixture's UDF has no parameters.");
  parameter.required = ["attribute", "value"];
  parameter.properties.value = { ...parameter.properties.value, minLength: 1 };
  return new Map([...schemas, [udf.operatorType, udf]]);
}

describe("operatorProblems", () => {
  it("finds nothing wrong with operations whose settings are set, also by a read, and whose inputs read results", () => {
    const content = workflowContent(
      [operation("CSVFileScan", "scan"), operation("Limit", "limit", { limit: 10 })],
      [readFile("penguins", "scan", "penguins.csv"), read("scan", "limit")],
      [penguins]
    );

    expect(operatorProblems(content, schemas)).toEqual({});
  });

  it("names the setting that is not set, as the form names it, where nothing is read into it", () => {
    const content = workflowContent([operation("CSVFileScan", "scan")]);

    expect(operatorProblems(content, schemas)).toEqual({ scan: "File is not set." });
  });

  it("counts a parameter of a UDF as given where a version is read into it", () => {
    const udf = operation("PythonUDFV2", "udf", {
      uiParameters: [
        { attribute: { attributeName: "weights", attributeType: "string" }, value: "", inputType: "model" },
      ],
    });
    const unread = workflowContent(
      [operation("CSVFileScan", "scan"), udf],
      [readFile("penguins", "scan", "penguins.csv"), read("scan", "udf")],
      [penguins]
    );
    const strict = withStrictParameters();

    expect(operatorProblems(unread, strict).udf).toMatch(/^Parameters /);
    const weighted = {
      ...unread,
      versions: [penguins, resnet],
      reads: [...unread.reads, readParameter("resnet", "udf", "weights")],
    };
    expect(operatorProblems(weighted, strict)).toEqual({});
  });

  it("says what is wrong with a setting that does not fit its type", () => {
    const content = workflowContent(
      [operation("CSVFileScan", "scan"), operation("Limit", "limit", { limit: "ten" })],
      [readFile("penguins", "scan", "penguins.csv"), read("scan", "limit")],
      [penguins]
    );

    expect(operatorProblems(content, schemas)).toEqual({ limit: "Limit must be integer." });
  });

  it("says so when an input reads nothing", () => {
    const content = workflowContent(
      [
        operation("CSVFileScan", "scan"),
        operation("HashJoin", "join", { buildAttributeName: "a", probeAttributeName: "b", joinType: "inner" }),
      ],
      [readFile("penguins", "scan", "penguins.csv"), read("scan", "join", 0)],
      [penguins]
    );

    expect(operatorProblems(content, schemas)).toEqual({ join: "An input reads nothing." });
  });

  it("does not check an operation left out of executions, and says so when a type is unknown to the server", () => {
    const content = workflowContent([
      { ...operation("Limit", "limit"), disabled: true },
      { ...operation("Limit", "old"), operatorType: "TwitterFeed" },
    ]);

    expect(operatorProblems(content, schemas)).toEqual({ old: "This server has no operator type TwitterFeed." });
  });
});

describe("columnProblems", () => {
  const species = { attributeName: "species", attributeType: "string" };
  const content = workflowContent(
    [
      operation("CSVFileScan", "scan"),
      operation("Filter", "filter", { predicates: [{ attribute: "mass", condition: ">", value: "3600" }] }),
      operation("Projection", "projection", { attributes: [{ originalAttribute: "species" }] }),
    ],
    [readFile("penguins", "scan", "penguins.csv"), read("scan", "filter"), read("filter", "projection")],
    [penguins]
  );

  it("names a column that an operation asks for and its input does not have, also inside a list of rows", () => {
    const arriving = { filter: [[species]], projection: [[species]] };

    expect(columnProblems(content, schemas, arriving)).toEqual({ filter: 'The input has no column "mass".' });
  });

  it("finds nothing wrong while the columns of an input are not known", () => {
    expect(columnProblems(content, schemas, {})).toEqual({});
    expect(columnProblems(content, schemas, { filter: [undefined] })).toEqual({});
  });

  it("does not check an operation left out of executions", () => {
    const disabled = {
      ...content,
      operations: content.operations.map(each => ({ ...each, disabled: each.id === "filter" })),
    };

    expect(columnProblems(disabled, schemas, { filter: [[species]] })).toEqual({});
  });
});
