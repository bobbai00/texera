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
import { operation, schemaOf } from "@/testing/workflow";
import { codePort, type OperationNode, parameterPort, settingPort } from "./model";
import type { OperatorSchema } from "./operator-schema";
import {
  fileSetting,
  keptParameters,
  kindOfPort,
  readSetting,
  resourcePortsOf,
  takesOne,
  versionParametersOf,
} from "./resources";

/**
 * A parameter of a UDF as it is kept, taking a version of a resource when its input type says so. One that takes a
 * version holds no value: the compiler fills it in from the read into its port.
 */
const parameter = (attributeName: string, value: string, inputType?: unknown) => ({
  attribute: { attributeName, attributeType: "string" },
  value,
  ...(inputType !== undefined && { inputType }),
});

/**
 * A type whose settings name a version as a whole and a file, as FileLister's and the scans' do, and other text; the
 * file is hidden while the version is read from a URL.
 */
const lister: OperatorSchema = {
  ...schemaOf("Limit"),
  operatorType: "Lister",
  jsonSchema: {
    properties: {
      datasetVersionPath: { type: "string", title: "Version", propertyOrder: 1 },
      keyword: { type: "string", title: "Keyword", propertyOrder: 2 },
      fromUrl: { type: "boolean", title: "From a URL", propertyOrder: 3 },
      fileName: {
        type: "string",
        title: "File",
        propertyOrder: 4,
        hideTarget: "fromUrl",
        hideType: "equals",
        hideExpectedValue: "true",
      },
    },
  },
};
const listing = (settings: Record<string, unknown>): OperationNode => ({
  ...operation("Limit", "lister"),
  operatorType: "Lister",
  settings,
});

/** A UDF with these parameters, as its code declares them. */
const udf = (...uiParameters: unknown[]) => operation("PythonUDFV2", "udf", { uiParameters });

describe("kindOfPort", () => {
  const join = operation("HashJoin", "join");
  /** A UDF with a parameter that takes a version of a model, and one of text. */
  const udf = operation("PythonUDFV2", "udf", {
    uiParameters: [parameter("weights", "", "model"), parameter("label", "x")],
  });

  it.each(["input-0", "input-1"])("says that a join's own input %s is a data port", port => {
    expect(kindOfPort(join, port)).toBe("data");
  });

  it("says that a setting that names a file or a version is a setting port, and the code a port, of any operation", () => {
    expect([kindOfPort(join, "setting:fileName"), kindOfPort(join, "setting:datasetVersionPath")]).toEqual([
      "setting",
      "setting",
    ]);
    expect([kindOfPort(join, "code"), kindOfPort(udf, "code")]).toEqual(["code", "code"]);
  });

  it("says that a parameter is a port only of the UDF whose own parameter of that name takes a version", () => {
    expect(kindOfPort(udf, "parameter:weights")).toBe("parameter");
    expect(kindOfPort(udf, "parameter:label")).toBeUndefined();
    expect(kindOfPort(join, "parameter:weights")).toBeUndefined();
  });

  it.each(["input-2", "output-0", "setting:limit", "setting:", "parameter:", "file"])(
    "says a join has no port %j",
    port => {
      expect(kindOfPort(join, port)).toBeUndefined();
    }
  );
});

describe("takesOne", () => {
  const udf = operation("PythonUDFV2", "udf", { uiParameters: [parameter("weights", "", "model")] });

  it("is true of a setting, a parameter, and an input that takes one result only", () => {
    expect(takesOne(operation("CSVFileScan", "scan"), "setting:fileName")).toBe(true);
    expect(takesOne(udf, "parameter:weights")).toBe(true);
    expect(takesOne(operation("BarChart", "chart"), "input-0")).toBe(true);
  });

  it("is false of an input that takes many results, of the code, and of a port the operation does not have", () => {
    expect(takesOne(operation("Union", "union"), "input-0")).toBe(false);
    expect(takesOne(udf, "code")).toBe(false);
    expect(takesOne(udf, "parameter:label")).toBe(false);
    expect(takesOne(operation("BarChart", "chart"), "input-1")).toBe(false);
  });
});

describe("versionParametersOf", () => {
  it("names the parameters that take a version, in their order, and none of an operator without parameters", () => {
    const settings = {
      uiParameters: [parameter("cohort", "", "dataset"), parameter("label", "x"), parameter("risk", "", "model")],
    };
    expect(versionParametersOf(settings)).toEqual(["cohort", "risk"]);
    expect(versionParametersOf({})).toEqual([]);
  });
});

describe("resourcePortsOf", () => {
  it("names the setting a scan reads its file by, which reads a file of a version", () => {
    expect(resourcePortsOf(operation("CSVFileScan", "scan"), schemaOf("CSVFileScan"))).toEqual([
      { port: settingPort("fileName"), label: "File", reads: "file" },
    ]);
  });

  it("names each setting that names a file or a version, in the order of the settings, and none the form hides", () => {
    expect(resourcePortsOf(listing({}), lister)).toEqual([
      { port: settingPort("datasetVersionPath"), label: "Version", reads: "version" },
      { port: settingPort("fileName"), label: "File", reads: "file" },
    ]);
    expect(resourcePortsOf(listing({ fromUrl: true }), lister)).toEqual([
      { port: settingPort("datasetVersionPath"), label: "Version", reads: "version" },
    ]);
  });

  it("names each parameter of a UDF that takes a version, in the order of the parameters, and then its code", () => {
    const ports = resourcePortsOf(
      udf(
        parameter("count", "5"),
        parameter("weights", "", "model"),
        parameter("train", "", "dataset"),
        // An input type that names no kind of resource exactly takes no version.
        parameter("key", "", "credential"),
        parameter("upper", "", "DATASET")
      ),
      schemaOf("PythonUDFV2")
    );

    expect(ports).toEqual([
      { port: parameterPort("weights"), label: "weights", reads: "version" },
      { port: parameterPort("train"), label: "train", reads: "version" },
      { port: codePort, label: "Code", reads: "external-resource" },
    ]);
  });

  it("names only the code of a UDF that takes no version, and nothing of an operation that reads only results", () => {
    expect(resourcePortsOf(udf(), schemaOf("PythonUDFV2"))).toEqual([
      { port: codePort, label: "Code", reads: "external-resource" },
    ]);
    expect(resourcePortsOf(operation("Limit", "limit"), schemaOf("Limit"))).toEqual([]);
    expect(resourcePortsOf(operation("HashJoin", "join"), schemaOf("HashJoin"))).toEqual([]);
  });
});

describe("readSetting", () => {
  it("is true of a setting that names a file or a version, which a read fills, and false of any other", () => {
    expect(readSetting({ key: "fileName", schema: { type: "string" } })).toBe(true);
    expect(readSetting({ key: "datasetVersionPath", schema: { type: "string" } })).toBe(true);
    expect(readSetting({ key: "keyword", schema: { type: "string" } })).toBe(false);
    // Of that name, but no text, it names nothing.
    expect(readSetting({ key: "fileName", schema: { type: "boolean" } })).toBe(false);
  });
});

describe("fileSetting", () => {
  it("names the first setting that names a file, of those a new operation of the type shows", () => {
    expect(fileSetting(schemaOf("CSVFileScan"))).toBe("fileName");
    // The version as a whole comes first, and names no file.
    expect(fileSetting(lister)).toBe("fileName");
  });

  it("names none of a type that reads no file", () => {
    expect(fileSetting(schemaOf("Filter"))).toBeUndefined();
    expect(fileSetting(schemaOf("PythonUDFV2"))).toBeUndefined();
  });
});

describe("keptParameters", () => {
  it("reads each parameter that is kept as one is, taking a version where its input type names a kind exactly", () => {
    expect(
      keptParameters([
        parameter("count", "5"),
        parameter("weights", "", "model"),
        parameter("train", "", "dataset"),
        parameter("key", "", "credential"),
        parameter("set", "", true),
      ])
    ).toEqual([
      parameter("count", "5"),
      parameter("weights", "", "model"),
      parameter("train", "", "dataset"),
      parameter("key", ""),
      parameter("set", ""),
    ]);
  });

  it.each<[string, unknown]>([
    ["no list", "weights"],
    ["nothing", undefined],
    ["entries that are not parameters", [null, 3, "weights", { value: "5" }]],
    ["a parameter without a name", [parameter("", "5")]],
    [
      "a parameter whose value is no text",
      [{ attribute: { attributeName: "count", attributeType: "integer" }, value: 5 }],
    ],
  ])("reads no parameter of %s", (_, parameters) => {
    expect(keptParameters(parameters)).toEqual([]);
  });
});
