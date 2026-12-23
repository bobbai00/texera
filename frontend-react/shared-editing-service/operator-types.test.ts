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
import type { OperatorTypeList, OperatorTypeSchema, OperatorTypeSchemaList } from "@/lib/contract/gen/types.gen";
import { askSharedEditing } from "@/testing/mock-api/shared-editing";
import { operatorMetadata } from "@/testing/workflow";

// What an operation can be, of the types the fake backend has (testing/fixtures/operator-metadata.json).

const typeList = async () => (await askSharedEditing({ method: "GET", path: "/operator-types" })).body;
const schemasOf = (...types: string[]) =>
  askSharedEditing({
    method: "GET",
    path: "/operator-schemas",
    query: types.map(type => `operatorTypes=${encodeURIComponent(type)}`).join("&"),
  });
const schemaOf = async (type: string): Promise<OperatorTypeSchema> =>
  ((await schemasOf(type)).body as OperatorTypeSchemaList).items[0];

describe("the operator types", () => {
  it("are listed by name, each with what it does in a line, to anyone", async () => {
    const { items } = (await typeList()) as OperatorTypeList;

    expect(items).toHaveLength(operatorMetadata.operators.length);
    expect(items.map(each => each.operatorType)).toEqual(items.map(each => each.operatorType).toSorted());
    expect(items.find(each => each.operatorType === "CSVFileScan")).toEqual({
      operatorType: "CSVFileScan",
      name: "CSV File Scan",
      description: "Scan data from a CSV file",
    });
    expect(items.every(each => !each.description.includes("\n"))).toBe(true);
  });

  it("are told with the settings an operation is given, the definitions they refer to in their places", async () => {
    const filter = await schemaOf("Filter");

    expect(filter.required).toEqual(["predicates"]);
    expect(filter.ports).toEqual({ "input-0": "reads results" });
    // Neither what is the engine's own nor what only the form in the app reads.
    expect(Object.keys(filter.settings)).toEqual(["predicates"]);
    const said = JSON.stringify(filter.settings);
    expect(said).toContain('"enum":["=",">",">=","<","<=","!=","is null","is not null"]');
    expect(said).not.toMatch(/\$ref|propertyOrder|autofill/);
  });

  it("are told with a setting that a version is read into as a port, and not among the settings", async () => {
    const scan = await schemaOf("CSVFileScan");

    expect(scan.ports).toEqual({
      "setting:fileName": "reads the file it loads: a file of a version of a dataset or a model, by rid, vno and file",
    });
    expect(scan.settings).not.toHaveProperty("fileName");
    expect(scan.required).not.toContain("fileName");
  });

  it("are told with each input: how much it reads, and what it is called", async () => {
    expect((await schemaOf("HashJoin")).ports).toEqual({
      "input-0": "reads results (left)",
      "input-1": "reads results (right)",
    });
    expect((await schemaOf("BarChart")).ports).toEqual({ "input-0": "reads one result" });
  });

  it("are told several at once, each once, and refused where one does not exist", async () => {
    const { items } = (await schemasOf("Sort", "Limit", "Sort")).body as OperatorTypeSchemaList;
    expect(items.map(each => each.operatorType)).toEqual(["Sort", "Limit"]);

    expect(await schemasOf("Sort", "Pivot", "sort")).toEqual({
      status: 404,
      body: {
        code: "not_found",
        message: "No such operator types: Pivot, sort. list_operator_types names the types that exist.",
      },
    });
    const bounds = { code: "bad_request", message: "Name the operator types whose settings to read, from 1 to 20." };
    expect(await schemasOf()).toEqual({ status: 400, body: bounds });
    expect(await schemasOf(...Array.from({ length: 21 }, (_, index) => `Type${index}`))).toEqual({
      status: 400,
      body: bounds,
    });
    expect((await askSharedEditing({ method: "POST", path: "/operator-types" })).status).toBe(405);
  });
});
