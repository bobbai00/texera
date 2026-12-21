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
  note,
  operation,
  read,
  readCode,
  readFile,
  version,
  workflowContent,
} from "@/testing/workflow";
import {
  contentOf,
  defaultSettings,
  emptyContent,
  kindOfPort,
  newNodeId,
  parameterPort,
  parseContent,
  placesOf,
  portIndex,
  portSetting,
  readsInto,
  resourceKind,
  resultIdOf,
  resultsOf,
  settingPort,
  takesOne,
} from "./model";

const comment = { content: "Grams?", creationTime: "2026-12-20T10:00:00.000Z", creatorName: "Ada", creatorID: 1 };

/**
 * A version of penguins that a scan reads a file of, a UDF that reads the scan's result and whose code was made from a
 * file of a repository, and a note.
 */
const content = {
  ...workflowContent(
    [operation("CSVFileScan", "scan"), operation("PythonUDFV2", "udf")],
    [read("scan", "udf"), readFile("penguins", "scan", "penguins.csv"), readCode("repo", "udf", "analysis.py")],
    [version("penguins", 7, 1, { x: -300, y: 0 })]
  ),
  externalResources: [externalResource("repo", 21, "9f3b2c1", "brainglobe-utils", { x: -300, y: 100 })],
  notes: [note("note", { x: 0, y: 200 }, comment)],
};

describe("parseContent", () => {
  it("reads a workflow that was never saved, or saved empty, as the empty workflow", () => {
    expect(parseContent(null)).toEqual(emptyContent);
    expect(parseContent(undefined)).toEqual(emptyContent);
    expect(parseContent("")).toEqual(emptyContent);
    expect(parseContent("{}")).toEqual(emptyContent);
  });

  it("reads saved content back as it was saved", () => {
    expect(parseContent(JSON.stringify(content))).toEqual(content);
  });

  it("fills in the parts a hand-made workflow leaves out, and the settings it does not set with the defaults", () => {
    const saved = { operations: content.operations, settings: { executionMode: "MATERIALIZED" } };

    expect(parseContent(JSON.stringify(saved))).toEqual({
      ...emptyContent,
      operations: content.operations,
      settings: { ...defaultSettings, executionMode: "MATERIALIZED" },
    });
    expect(contentOf({ reads: content.reads })).toEqual({ ...emptyContent, reads: content.reads });
  });
});

describe("portIndex", () => {
  it.each<[string, { side: "input" | "output"; index: number }]>([
    ["input-0", { side: "input", index: 0 }],
    ["input-3", { side: "input", index: 3 }],
    ["output-0", { side: "output", index: 0 }],
    ["output-12", { side: "output", index: 12 }],
  ])("reads %s as its side and its place there", (port, index) => {
    expect(portIndex(port)).toEqual(index);
  });
});

describe("resultIdOf", () => {
  it("names the result of an output port by the operation and the port, as the app and the agent make it", () => {
    expect(resultIdOf("scan", "output-0")).toBe("scan:output-0");
    expect(resultIdOf("split", "output-1")).toBe("split:output-1");
  });
});

describe("newNodeId", () => {
  it("makes a new id each time, which says what the node or the edge is", () => {
    expect(newNodeId("read")).toMatch(/^read-[0-9a-f-]{36}$/);
    expect(newNodeId("version")).toMatch(/^version-[0-9a-f-]{36}$/);
    expect(newNodeId("external-resource")).toMatch(/^external-resource-[0-9a-f-]{36}$/);
    expect(newNodeId("note")).not.toBe(newNodeId("note"));
  });
});

describe("the ports that are not data ports", () => {
  it("are named by the setting or the parameter they stand for, which reads back from the name", () => {
    expect(settingPort("fileName")).toBe("setting:fileName");
    expect(parameterPort("weights")).toBe("parameter:weights");
    expect(portSetting(settingPort("fileName"))).toBe("fileName");
    expect(portSetting(parameterPort("weights"))).toBe("weights");
  });

  it.each(["input-0", "code", "setting:", "parameter:", "settings:fileName"])("stand for no setting as %j", port => {
    expect(portSetting(port)).toBeUndefined();
  });
});

describe("kindOfPort", () => {
  const join = operation("HashJoin", "join");

  it.each<[string, ReturnType<typeof kindOfPort>]>([
    ["input-0", "data"],
    ["input-1", "data"],
  ])("says that a join's own input %s is a data port", (port, kind) => {
    expect(kindOfPort(join, port)).toBe(kind);
  });

  // Whether the operator has such a setting or parameter is the rules' to check, by its schema and its code.
  it.each<[string, ReturnType<typeof kindOfPort>]>([
    ["setting:fileName", "setting"],
    ["parameter:weights", "parameter"],
    ["code", "code"],
  ])("says that %s is a %s port of any operation", (port, kind) => {
    expect(kindOfPort(join, port)).toBe(kind);
  });

  it.each(["input-2", "output-0", "setting:", "parameter:", "file"])("says a join has no port %j", port => {
    expect(kindOfPort(join, port)).toBeUndefined();
  });
});

describe("takesOne", () => {
  it("is true of a setting, a parameter, and an input that takes one result only", () => {
    expect(takesOne(operation("CSVFileScan", "scan"), "setting:fileName")).toBe(true);
    expect(takesOne(operation("PythonUDFV2", "udf"), "parameter:weights")).toBe(true);
    expect(takesOne(operation("BarChart", "chart"), "input-0")).toBe(true);
  });

  it("is false of an input that takes many results, of the code, and of a port the operation does not have", () => {
    expect(takesOne(operation("Union", "union"), "input-0")).toBe(false);
    expect(takesOne(operation("PythonUDFV2", "udf"), "code")).toBe(false);
    expect(takesOne(operation("BarChart", "chart"), "input-1")).toBe(false);
  });
});

describe("resourceKind", () => {
  it("says whether an id on a workflow is a version, an external resource or a result, and nothing of the rest", () => {
    expect(resourceKind(content, "penguins")).toBe("version");
    expect(resourceKind(content, "repo")).toBe("external-resource");
    expect(resourceKind(content, "scan:output-0")).toBe("result");
    expect(resourceKind(content, "scan")).toBeUndefined();
    expect(resourceKind(content, "note")).toBeUndefined();
  });
});

describe("placesOf", () => {
  it("gives the place of every node, by its id, and none to the reads, which have no place", () => {
    expect(placesOf(content)).toEqual({
      penguins: { x: -300, y: 0 },
      repo: { x: -300, y: 100 },
      "scan:output-0": content.results[0].position,
      "udf:output-0": content.results[1].position,
      scan: { x: 0, y: 0 },
      udf: { x: 300, y: 0 },
      note: { x: 0, y: 200 },
    });
  });
});

describe("readsInto", () => {
  it("gives the reads into one operation, in the workflow's order", () => {
    expect(readsInto(content, "udf")).toEqual([read("scan", "udf"), readCode("repo", "udf", "analysis.py")]);
    expect(readsInto(content, "scan")).toEqual([readFile("penguins", "scan", "penguins.csv")]);
    expect(readsInto(content, "gone")).toEqual([]);
  });
});

describe("resultsOf", () => {
  it("gives the results an operation makes in the order of its output ports, whatever order the workflow has", () => {
    const split = workflowContent([operation("Split", "split")]);
    const [first, second] = split.results;

    expect(resultsOf({ results: [second, first] }, split.operations[0])).toEqual([first, second]);
    // A port whose result is not on the workflow makes none to give.
    expect(resultsOf({ results: [second] }, split.operations[0])).toEqual([second]);
  });
});
