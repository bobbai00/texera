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
import type { z } from "zod";
import type { InputPortInfo, OperatorSchema } from "../../api/backend-api";
import { WorkflowSystemMetadata } from "../util/workflow-system-metadata";
import {
  createGetOperatorSchemaTool,
  createListOperatorTypesTool,
  MAX_OPERATOR_TYPES_PER_LOOKUP,
} from "./operator-tools";

function schema(
  operatorType: string,
  friendly: string,
  group: string,
  description: string,
  inputPorts: InputPortInfo[] = [],
  fileSetting = false
): OperatorSchema {
  return {
    operatorType,
    operatorVersion: "1.0",
    jsonSchema: {
      properties: {
        groupByKeys: { type: "array", items: { type: "string" } },
        dummyPropertyList: { type: "array" },
        ...(fileSetting && { fileName: { type: "string" } }),
      },
      required: ["groupByKeys", ...(fileSetting ? ["fileName"] : [])],
    },
    additionalMetadata: {
      userFriendlyName: friendly,
      operatorGroupName: group,
      operatorDescription: description,
      inputPorts,
      outputPorts: [],
    },
  };
}

function metadata(): WorkflowSystemMetadata {
  const store = new WorkflowSystemMetadata();
  store.loadFromMetadata({
    operators: [
      schema("Sort", "Sort", "Data Cleaning", "Sort rows by columns", [{}]),
      schema("Aggregate", "Aggregate", "Data Cleaning", "Calculate aggregates\n  by group"),
      schema("HashJoin", "Hash Join", "Join", "Join two inputs on a key", [
        { displayName: "left", disallowMultiLinks: true },
        { displayName: "right", disallowMultiLinks: true },
      ]),
      schema("CSVFileScan", "CSV File Scan", "Data Input", "Load a CSV file", [], true),
    ],
    groups: [],
  });
  return store;
}

type Execute = (args: Record<string, unknown>, options: { toolCallId: string; messages: [] }) => Promise<string>;

/** Calls a tool as the SDK does, with what it gives every call. */
const run = (agentTool: { execute?: unknown }, args: Record<string, unknown>) =>
  (agentTool.execute as Execute)(args, { toolCallId: "test-call", messages: [] });

/** What a tool's input takes, as zod checks it. */
const inputOf = (agentTool: { inputSchema: unknown }) => agentTool.inputSchema as z.ZodTypeAny;

describe("list_operator_types", () => {
  test("names every type and what it does, one line each, ordered by name", async () => {
    expect(await run(createListOperatorTypesTool(metadata()), {})).toBe(
      [
        "Aggregate: Calculate aggregates by group",
        "CSVFileScan: Load a CSV file",
        "HashJoin: Join two inputs on a key",
        "Sort: Sort rows by columns",
      ].join("\n")
    );
  });

  test("answers with an error when no operator type is loaded", async () => {
    // An error result, as every other tool gives, not a thrown error.
    expect(await run(createListOperatorTypesTool(new WorkflowSystemMetadata()), {})).toBe(
      "[ERROR] No operator types are loaded."
    );
  });
});

describe("get_operator_schema", () => {
  const get = createGetOperatorSchemaTool(metadata());
  const groupBy = { groupByKeys: { type: "array", items: { type: "string" } } };

  test("gives each type's description, compact schema without placeholder properties, and the ports reads go into", async () => {
    expect(JSON.parse(await run(get, { operatorTypes: ["HashJoin", "Sort", "Aggregate"] }))).toEqual({
      HashJoin: {
        description: "Join two inputs on a key",
        properties: groupBy,
        required: ["groupByKeys"],
        ports: { "input-0": "reads results (left), one", "input-1": "reads results (right), one" },
      },
      Sort: {
        description: "Sort rows by columns",
        properties: groupBy,
        required: ["groupByKeys"],
        ports: { "input-0": "reads results" },
      },
      Aggregate: {
        description: "Calculate aggregates\n  by group",
        properties: groupBy,
        required: ["groupByKeys"],
        ports: {},
      },
    });
  });

  test("gives a setting that a version is read into as a port, and not among the settings to write", async () => {
    // The file a scan loads is read into setting:fileName, by the version's rid and vno: no path is written for it.
    expect(JSON.parse(await run(get, { operatorTypes: ["CSVFileScan"] }))).toEqual({
      CSVFileScan: {
        description: "Load a CSV file",
        properties: groupBy,
        required: ["groupByKeys"],
        ports: {
          "setting:fileName":
            "reads the file it loads: a file of a dataset's or a model's version, by rid, vno and file",
        },
      },
    });
  });

  test.each([
    ["a type that does not exist", ["Sort", "Pivot"], "Pivot"],
    ["a type in another case", ["aggregate"], "aggregate"],
  ])("refuses %s, naming it and the tool that lists the types", async (_, operatorTypes, refused) => {
    expect(await run(get, { operatorTypes })).toBe(
      `[ERROR] No such operator types: ${refused}. list_operator_types names the types that exist.`
    );
  });

  test("takes at least one type", async () => {
    expect(get.inputSchema).toBeDefined();
    expect(inputOf(get).safeParse({ operatorTypes: [] }).success).toBe(false);
  });

  test("takes at most 20 types, and tells the model to ask again for the rest", () => {
    // Asking for every type would bring back the 219 KB of schemas the all-types prompt had, and the
    // result is sent again with every later model call.
    const types = (n: number) => Array.from({ length: n }, (_, i) => `Type${i}`);
    const inputSchema = inputOf(get);
    expect(MAX_OPERATOR_TYPES_PER_LOOKUP).toBe(20);
    expect(inputSchema.safeParse({ operatorTypes: types(20) }).success).toBe(true);
    const tooMany = inputSchema.safeParse({ operatorTypes: types(21) });
    expect(tooMany.success).toBe(false);
    expect(tooMany.error?.issues.map(issue => issue.message)).toEqual([
      "Ask for at most 20 operator types in one call, then call again for the rest.",
    ]);
  });
});
