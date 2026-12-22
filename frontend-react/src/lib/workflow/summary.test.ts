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
import type { JsonSchema } from "./operator-schema";
import { type PropertyField, resolve } from "./property-schema";
import { changeTexts, valueText } from "./summary";

/** A property of an operator type of the test fixture, as a field of its form, and the schema it is read in. */
function fieldOf(operatorType: string, key: string): [Pick<PropertyField, "key" | "schema">, JsonSchema] {
  const root = schemaOf(operatorType).jsonSchema;
  return [{ key, schema: resolve(root.properties?.[key] ?? {}, root) }, root];
}

const delimiter = { key: "delimiter", schema: { type: "string", widget: { formlyConfig: { type: "delimiter" } } } };
const passwordSchema = { type: "string", widget: { formlyConfig: { templateOptions: { type: "password" } } } };
const password = { key: "password", schema: passwordSchema };

describe("valueText", () => {
  it.each<[unknown, string]>([
    ["Gold", "Gold"],
    [15, "15"],
    [0, "0"],
    [true, "yes"],
    [false, "no"],
    [["noc", "year"], "noc, year"],
    [[{ attribute: "mass", condition: ">", value: "3600" }], "mass > 3600"],
    [{ attributeName: "score", attributeType: "double" }, "score double"],
    [`${"a".repeat(80)}`, `${"a".repeat(59)}…`],
  ])("reads %j in a short line as %s", (value, text) => {
    expect(valueText(value)).toBe(text);
  });

  it.each<[unknown]>([[undefined], [null], [""], [[]], [[{}, ""]], [{ alias: null }]])(
    "says that %j is not set",
    value => {
      expect(valueText(value)).toBe("not set");
    }
  );

  it("reads a value by its field, where its field is given", () => {
    expect(valueText("\t", delimiter)).toBe("Tab");
    expect(valueText("#", delimiter)).toBe("#");
    expect(
      valueText([{ attribute: "noc", condition: "is null", value: "left over" }], ...fieldOf("Filter", "predicates"))
    ).toBe("noc is null");
    expect(
      valueText([{ aggFunction: "count", "result attribute": "gold_medals" }], ...fieldOf("Aggregate", "aggregations"))
    ).toBe("count gold_medals");
  });

  it("never shows a password, only whether one is set, and nothing of one in a group of values", () => {
    expect(valueText("secret", password)).toBe("set");
    expect(valueText("", password)).toBe("not set");
    expect(valueText(undefined, password)).toBe("not set");

    const login = {
      key: "login",
      schema: { type: "object", properties: { user: { type: "string" }, password: passwordSchema } },
    };
    expect(valueText({ user: "ada", password: "secret" }, login)).toBe("ada");
  });
});

describe("changeTexts", () => {
  it("reads a value before and after it changed as valueText reads each", () => {
    expect(changeTexts(",", "\t", delimiter)).toEqual(["Comma ( , )", "Tab"]);
    expect(changeTexts(undefined, true)).toEqual(["not set", "yes"]);
  });

  it.each<[string, unknown, unknown, [string, string]]>([
    ["an empty list and a list of one empty row", [], [{}], ["[]", "[{}]"]],
    ["no value and an empty list", undefined, [], ["not set", "[]"]],
    ["an empty list and a list of one empty text", [], [""], ["[]", '[""]']],
    [
      "a group with nothing in it, and one with an empty text",
      { alias: null },
      { alias: "" },
      ['{"alias":null}', '{"alias":""}'],
    ],
  ])("tells apart %s, which read alike, as JSON writes them", (_, before, after, texts) => {
    expect(changeTexts(before, after)).toEqual(texts);
  });

  it("tells apart the rows of a list that read alike by its field", () => {
    expect(changeTexts([], [{}], ...fieldOf("Filter", "predicates"))).toEqual(["[]", "[{}]"]);
  });

  it("never shows a password, though two read alike", () => {
    expect(changeTexts("old secret", "new secret", password)).toEqual(["set", "set"]);
    expect(changeTexts(undefined, "secret", password)).toEqual(["not set", "set"]);
  });
});
