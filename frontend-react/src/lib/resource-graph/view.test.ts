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
import { firstViewport } from "./view";

// A room the size of a canvas beside two docked panels, with its gap: 1,000 by 600 from (100, 50).
const room = { x: 100, y: 50, width: 1000, height: 600 };

describe("firstViewport", () => {
  it("shows a small graph whole, in the middle of the room, no larger than its own size", () => {
    expect(firstViewport({ x: 0, y: 0, width: 400, height: 200 }, room, 0.85)).toEqual({ x: 400, y: 250, zoom: 1 });
  });

  it("shows a graph whole, made smaller, while its cards can still be read", () => {
    const view = firstViewport({ x: 0, y: 0, width: 1100, height: 300 }, room, 0.85);
    expect(view.zoom).toBeCloseTo(1000 / 1100);
    expect(view.x).toBeCloseTo(100);
  });

  it("shows a long graph's left end at the size its cards are read at, in the middle from top to bottom", () => {
    const view = firstViewport({ x: 20, y: 10, width: 2000, height: 400 }, room, 0.85);
    expect(view.zoom).toBe(0.85);
    // Its left end is at the room's left edge, and it is as far from the room's top as from its bottom.
    expect(view.x + 20 * 0.85).toBeCloseTo(100);
    expect(view.y + 10 * 0.85).toBeCloseTo(50 + (600 - 400 * 0.85) / 2);
  });

  it("shows the top left corner of a graph too long and too tall to read whole", () => {
    const view = firstViewport({ x: 0, y: 0, width: 3000, height: 1500 }, room, 0.85);
    expect(view).toEqual({ x: 100, y: 50, zoom: 0.85 });
  });

  it("shows a tall graph's top, in the middle from left to right", () => {
    const view = firstViewport({ x: 0, y: 0, width: 600, height: 1500 }, room, 0.85);
    expect(view.zoom).toBe(0.85);
    expect(view.x).toBeCloseTo(100 + (1000 - 600 * 0.85) / 2);
    expect(view.y).toBe(50);
  });

  it("draws nothing larger than the largest size, however little room there is", () => {
    expect(firstViewport({ x: 0, y: 0, width: 800, height: 400 }, { ...room, width: 0 }, 1.5).zoom).toBe(1);
  });
});
