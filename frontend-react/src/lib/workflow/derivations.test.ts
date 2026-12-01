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
import { operator } from "@/testing/workflow";
import { derivationsOf } from "./derivations";
import type { Operator } from "./model";

const commit = "9f3b2c1d8e7a6b5c4d3e2f1a0b9c8d7e6f5a4b3c";
const counting = {
  rid: 21,
  name: "brainglobe-utils",
  revision: commit,
  path: "brainglobe_utils/brainmapper/analysis.py",
  symbol: "count_points_per_brain_region",
};

/** A Python UDF that says what it was made from, as the agent writes it, or as anything else may have written it. */
const madeFrom = (derivedFrom: unknown): Operator => ({ ...operator("PythonUDFV2", "udf"), derivedFrom }) as Operator;

describe("what an operator was made from", () => {
  it("is what it says, in its order: a function of a file, or a file as a whole", () => {
    const whole = { rid: 21, name: "brainglobe-utils", revision: commit, path: "brainglobe_utils/general/system.py" };

    expect(derivationsOf(madeFrom([counting, whole]))).toEqual([counting, whole]);
  });

  it("is nothing for an operator that says nothing of it, as one made by hand", () => {
    expect(derivationsOf(operator("PythonUDFV2", "udf"))).toEqual([]);
    expect(derivationsOf(madeFrom(undefined))).toEqual([]);
    expect(derivationsOf(madeFrom({ ...counting }))).toEqual([]);
  });

  it.each([
    ["without the resource's id", { ...counting, rid: undefined }],
    ["with an id that is not a whole number", { ...counting, rid: "21" }],
    ["without the resource's name", { ...counting, name: "" }],
    ["without the revision", { ...counting, revision: undefined }],
    ["without the file", { ...counting, path: " " }],
    ["that is not an object", "brainglobe-utils"],
    ["that is nothing", null],
  ])("leaves out an entry %s", (_, entry) => {
    expect(derivationsOf(madeFrom([entry, counting]))).toEqual([counting]);
  });

  it("keeps an entry whose function is not text, as one of the file as a whole", () => {
    expect(derivationsOf(madeFrom([{ ...counting, symbol: 7 }]))).toEqual([
      { rid: 21, name: "brainglobe-utils", revision: commit, path: counting.path },
    ]);
  });

  it("says each thing once, however many times the operator says it", () => {
    expect(derivationsOf(madeFrom([counting, { ...counting }, counting]))).toEqual([counting]);
  });

  it("keeps only the fields it knows of an entry", () => {
    expect(derivationsOf(madeFrom([{ ...counting, line: 12 }]))).toEqual([counting]);
  });
});
