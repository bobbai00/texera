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
import { schemaOf } from "@/testing/workflow";
import { defaultProperties, newOperation, newOperationId } from "./operator-schema";

describe("newOperation", () => {
  it("starts an operation at a place with its type's name, version, ports and the defaults of its schema", () => {
    const scan = newOperation(schemaOf("CSVFileScan"), { x: 40, y: 80 }, "scan");

    expect(scan).toEqual({
      id: "scan",
      operatorType: "CSVFileScan",
      operatorVersion: "N/A",
      name: "CSV File Scan",
      settings: defaultProperties(schemaOf("CSVFileScan")),
      inputPorts: [],
      outputPorts: [{ portID: "output-0", displayName: "", disallowMultiInputs: false, isDynamicPort: false }],
      position: { x: 40, y: 80 },
    });
    expect(scan.settings).toMatchObject({ hasHeader: true });
  });

  it("takes the names of the ports, and which read one result only, from the type", () => {
    expect(newOperation(schemaOf("HashJoin")).inputPorts).toEqual([
      { portID: "input-0", displayName: "left", disallowMultiInputs: false, isDynamicPort: false },
      { portID: "input-1", displayName: "right", disallowMultiInputs: false, isDynamicPort: false },
    ]);
    expect(newOperation(schemaOf("BarChart")).inputPorts[0].disallowMultiInputs).toBe(true);
    expect(newOperation(schemaOf("Split")).outputPorts.map(port => port.portID)).toEqual(["output-0", "output-1"]);
  });

  it("stands at the top left corner, with an id of its own, where it is given neither", () => {
    const limit = newOperation(schemaOf("Limit"));

    expect(limit.position).toEqual({ x: 0, y: 0 });
    expect(limit.id).toMatch(/^Limit-operator-[0-9a-f-]{36}$/);
  });
});

describe("newOperationId", () => {
  it("gives every operation an id of its own, in the form the engine's messages use", () => {
    expect(newOperationId("Limit")).toMatch(/^Limit-operator-[0-9a-f-]{36}$/);
    expect(newOperationId("Limit")).not.toBe(newOperationId("Limit"));
  });
});
