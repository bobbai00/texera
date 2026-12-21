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
import { newOperation } from "./workflow-utils";
import { WorkflowSystemMetadata } from "./workflow-system-metadata";
import { testOperatorType } from "../../testing/workflow.fixture";

// A join whose left port takes one result, with settings that have defaults, and a scan whose file is read into it.
const store = new WorkflowSystemMetadata();
const join = testOperatorType("Join", 2, {
  type: "object",
  properties: {
    joinType: { type: "string", default: "inner" },
    limit: { type: "integer", default: 10 },
    note: { type: "string" },
  },
  required: ["joinType"],
});
join.operatorVersion = "abc123";
join.additionalMetadata.userFriendlyName = "Hash Join";
join.additionalMetadata.inputPorts = [{ displayName: "left", disallowMultiLinks: true }, { displayName: "right" }];
store.loadFromMetadata({
  operators: [
    join,
    testOperatorType("Scan", 0, {
      type: "object",
      properties: { fileName: { type: "string", default: "" }, header: { type: "boolean", default: true } },
      required: ["fileName"],
    }),
  ],
  groups: [],
});

describe("newOperation", () => {
  test("makes an operation as the app does: the type's version, its settings at their defaults, and its ports", () => {
    expect(newOperation(store, "Join", "Join-operator-1", "Match patients")).toEqual({
      id: "Join-operator-1",
      operatorType: "Join",
      operatorVersion: "abc123",
      name: "Match patients",
      settings: { joinType: "inner", limit: 10 },
      inputPorts: [
        { portID: "input-0", displayName: "left", disallowMultiInputs: true, isDynamicPort: false },
        { portID: "input-1", displayName: "right", disallowMultiInputs: false, isDynamicPort: false },
      ],
      outputPorts: [{ portID: "output-0", displayName: "out-0", disallowMultiInputs: false, isDynamicPort: false }],
      position: { x: 0, y: 0 },
    });
  });

  test("is named after its type when it is given no name", () => {
    expect(newOperation(store, "Join", "Join-operator-2").name).toBe("Hash Join");
  });

  test("writes no value into a setting that a version is read into, though its type gives one", () => {
    expect(newOperation(store, "Scan", "Scan-operator-1").settings).toEqual({ header: true });
  });

  test("makes each operation's settings its own", () => {
    const first = newOperation(store, "Join", "a");
    first.settings.limit = 99;
    expect(newOperation(store, "Join", "b").settings.limit).toBe(10);
  });

  test("refuses an operator type there is not", () => {
    expect(() => newOperation(store, "Missing", "Missing-operator-1")).toThrow("There is no operator type Missing.");
  });
});
