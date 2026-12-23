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
import { createErrorResult, isErrorResult, toolResultText, wordsForModel } from "./tools-utility";

describe("a tool's result", () => {
  test("says that the call failed by how its words start, whatever it carries beside them", () => {
    expect(createErrorResult("boom")).toBe("[ERROR] boom");
    expect(isErrorResult(createErrorResult("boom"))).toBe(true);
    expect(isErrorResult({ text: createErrorResult("boom"), execution: { id: 3 } })).toBe(true);

    expect(isErrorResult("ok")).toBe(false);
    expect(isErrorResult({ error: "boom" })).toBe(false);
    expect(isErrorResult({ text: "The last execution said [ERROR]" })).toBe(false);
  });

  test("is read by the model as its words alone, without what the chat draws from", () => {
    expect(wordsForModel({ output: { text: "1 dataset", resources: [{ id: 26 }] } })).toEqual({
      type: "text",
      value: "1 dataset",
    });
    expect(wordsForModel({ output: "Done." })).toEqual({ type: "text", value: "Done." });
  });

  test("that is no words is read as JSON, and none at all as nothing", () => {
    expect(toolResultText({ rows: 3 })).toBe('{"rows":3}');
    expect(toolResultText(undefined)).toBe("");
  });
});
