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
import { definitionLine } from "./definition-line";

const module = [
  '"""Counts of cells by region."""',
  "",
  "def combine_df_hemispheres(df):",
  "    return calculate_densities(df)",
  "",
  "async def calculate_densities(counts, volumes):",
  "    return counts",
  "",
  "class Point:",
  "    pass",
].join("\n");

describe("the line a code view opens at", () => {
  it("is where the name is defined, not where it is first used", () => {
    expect(definitionLine(module, "calculate_densities")).toBe(6);
    expect(definitionLine(module, "Point")).toBe(9);
  });

  it("is where the name first appears when nothing defines it, and none when it is not there", () => {
    expect(definitionLine("from x import cells\ncells.count()", "cells")).toBe(1);
    expect(definitionLine(module, "summarise_points_by_atlas_region")).toBeUndefined();
  });

  it("takes the name as it is, not as a pattern", () => {
    expect(definitionLine("const a = 1;\nconst a$b = 2;", "a$b")).toBe(2);
    expect(definitionLine("def df_x(): pass", "df.x")).toBeUndefined();
  });

  it("does not take a longer name that starts with it", () => {
    expect(
      definitionLine("def calculate_densities_v2(): pass\ndef calculate_densities(): pass", "calculate_densities")
    ).toBe(2);
  });
});
