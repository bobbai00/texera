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
import { operatorSpacing } from "@/lib/workflow/canvas-geometry";
import { emptyContent } from "@/lib/workflow/model";
import { fileSetting } from "@/lib/workflow/resources";
import { operator, operatorMetadata, schemaOf, workflowContent } from "@/testing/workflow";
import { newOperation, whyNotFrom } from "./edit";
import { resourceGraphOf, type ResultNode, type VersionNode } from "./graph";

const schemas = new Map(operatorMetadata.operators.map(schema => [schema.operatorType, schema]));
const penguins: VersionNode = {
  kind: "dataset",
  id: "/dataset/texera/penguins/v1",
  path: { kind: "dataset", owner: "texera", name: "penguins", version: "v1" },
};

describe("fileSetting", () => {
  it("names the setting a scan reads its file by, and none of an operator that reads no file", () => {
    expect(fileSetting(schemaOf("CSVFileScan"))).toBe("fileName");
    expect(fileSetting(schemaOf("Filter"))).toBeUndefined();
  });
});

describe("whyNotFrom", () => {
  it("lets a type read a result where it has an input, and a version where it reads a file", () => {
    expect(whyNotFrom(schemaOf("Filter"), { kind: "result" })).toBeUndefined();
    expect(whyNotFrom(schemaOf("CSVFileScan"), { kind: "result" })).toBe("It reads no input.");
    expect(whyNotFrom(schemaOf("CSVFileScan"), { kind: "dataset" })).toBeUndefined();
    expect(whyNotFrom(schemaOf("Filter"), { kind: "model" })).toBe("It reads no file.");
  });
});

describe("newOperation", () => {
  it("reads a result by a link to its first input, one column to the right of the operator it reads from", () => {
    const content = workflowContent([operator("CSVFileScan", "scan")]);
    const result = resourceGraphOf(content, schemas).resources.find(node => node.kind === "result") as ResultNode;
    const piece = newOperation(content, schemaOf("Filter"), { result });
    const [filter] = piece.operators;
    expect(filter.operatorType).toBe("Filter");
    expect(piece.links.map(({ source, target }) => ({ source, target }))).toEqual([
      {
        source: { operatorID: "scan", portID: "output-0" },
        target: { operatorID: filter.operatorID, portID: "input-0" },
      },
    ]);
    expect(piece.operatorPositions[filter.operatorID]).toEqual({ x: operatorSpacing.column, y: 0 });

    // The graph has it read the result.
    const graph = resourceGraphOf(
      { ...content, operators: [...content.operators, filter], links: piece.links },
      schemas
    );
    expect(graph.operations.at(-1)?.reads).toEqual([{ resource: "scan:output-0" }]);
  });

  it("reads a file of a version by its setting for a file, under every operator there is", () => {
    const content = workflowContent([operator("Limit", "limit")]);
    const piece = newOperation(content, schemaOf("CSVFileScan"), {
      version: penguins,
      file: `${penguins.id}/biscoe.csv`,
    });
    const [scan] = piece.operators;
    expect(scan.operatorProperties.fileName).toBe("/dataset/texera/penguins/v1/biscoe.csv");
    expect(piece.links).toEqual([]);
    expect(piece.operatorPositions[scan.operatorID]).toEqual({ x: 0, y: operatorSpacing.row });

    const graph = resourceGraphOf({ ...emptyContent, operators: [scan] }, schemas);
    expect(graph.operations[0].reads).toEqual([{ resource: penguins.id, file: "biscoe.csv" }]);
  });

  it("stands at the top left of a workflow with no operators", () => {
    const piece = newOperation(emptyContent, schemaOf("CSVFileScan"), {
      version: penguins,
      file: `${penguins.id}/a.csv`,
    });
    expect(Object.values(piece.operatorPositions)).toEqual([{ x: 0, y: 0 }]);
  });
});
