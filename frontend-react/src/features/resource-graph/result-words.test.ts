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
import type { ResultStatus } from "@/lib/resource-graph/states";
import { resultWords, standingWords } from "./result-words";

const status = (rest: Partial<ResultStatus>): ResultStatus => ({
  state: "planned",
  visualization: false,
  earlier: false,
  ...rest,
});

describe("resultWords", () => {
  it.each<[string, ResultStatus, ReturnType<typeof resultWords>]>([
    ["a planned result says it is not executed yet", status({}), { headline: "Not executed yet" }],
    [
      "the columns the compiling service said, before any execution",
      status({ columns: 8 }),
      { headline: "Not executed yet", detail: "8 columns" },
    ],
    ["one column", status({ state: "kept", rows: 1, columns: 1 }), { headline: "1 row", detail: "1 column" }],
    ["a result being made, before any row", status({ state: "running" }), { headline: "Executing…" }],
    ["a result being made, as its rows come", status({ state: "running", rows: 5265 }), { headline: "5,265 rows" }],
    ["a kept result", status({ state: "kept", rows: 614, columns: 3 }), { headline: "614 rows", detail: "3 columns" }],
    ["a result made and not kept, without rows", status({ state: "not-kept" }), { headline: "Not kept" }],
    ["a failed result says so, whatever it holds", status({ state: "failed", rows: 7 }), { headline: "Failed" }],
    [
      "the version of a result the workflow keeps that holds it, after its columns",
      status({ state: "kept", rows: 10, columns: 3, version: 2 }),
      { headline: "10 rows", detail: "3 columns · v2" },
    ],
    [
      "the version that holds a visualization",
      status({ state: "kept", visualization: true, version: 1 }),
      { headline: "Visualization", detail: "v1" },
    ],
    [
      "a result of an operator the execution reused, which is not read, says so, and no rows",
      status({ state: "not-kept", reused: true, columns: 26 }),
      { headline: "Reused", detail: "26 columns" },
    ],
    [
      "a result of an operator the execution reused, which it read, says its rows",
      status({ state: "kept", reused: true, rows: 10 }),
      { headline: "10 rows" },
    ],
    [
      "a visualization, without its one column",
      status({ state: "kept", visualization: true, columns: 1, rows: 1 }),
      { headline: "Visualization" },
    ],
  ])("%s", (_, given, words) => {
    expect(resultWords(given)).toEqual(words);
  });
});

describe("standingWords", () => {
  it("says where a result stands, and that its operator was reused where nothing of it was made", () => {
    expect(standingWords(status({ state: "not-kept" }))).toBe("made, not kept");
    expect(standingWords(status({ state: "not-kept", reused: true }))).toBe("reused, not executed");
    expect(standingWords(status({ state: "kept", reused: true }))).toBe("kept");
  });
});
