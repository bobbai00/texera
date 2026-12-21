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
    expect(firstViewport({ x: 0, y: 0, width: 400, height: 200 }, room, 0.2)).toEqual({ x: 400, y: 250, zoom: 1 });
  });

  it("shows a long graph whole, made as small as it must be to fit, in the middle of the room", () => {
    const view = firstViewport({ x: 0, y: 0, width: 2000, height: 400 }, room, 0.2);
    expect(view.zoom).toBeCloseTo(0.5);
    // Its ends are at the room's edges, and it is as far from the room's top as from its bottom.
    expect(view.x).toBeCloseTo(100);
    expect(view.y).toBeCloseTo(50 + (600 - 400 * 0.5) / 2);
  });

  it("shows the left end of a graph too long to fit even at the smallest size, in the middle from top to bottom", () => {
    const view = firstViewport({ x: 20, y: 10, width: 6000, height: 400 }, room, 0.2);
    expect(view.zoom).toBe(0.2);
    expect(view.x + 20 * 0.2).toBeCloseTo(100);
    expect(view.y + 10 * 0.2).toBeCloseTo(50 + (600 - 400 * 0.2) / 2);
  });

  it("shows the top left corner of a graph too long and too tall to fit", () => {
    const view = firstViewport({ x: 0, y: 0, width: 6000, height: 4000 }, room, 0.2);
    expect(view).toEqual({ x: 100, y: 50, zoom: 0.2 });
  });

  it("shows the top of a graph too tall to fit, in the middle from left to right", () => {
    const view = firstViewport({ x: 0, y: 0, width: 600, height: 4000 }, room, 0.2);
    expect(view.zoom).toBe(0.2);
    expect(view.x).toBeCloseTo(100 + (1000 - 600 * 0.2) / 2);
    expect(view.y).toBe(50);
  });

  it("draws nothing larger than the largest size, however little room there is", () => {
    expect(firstViewport({ x: 0, y: 0, width: 800, height: 400 }, { ...room, width: 0 }, 1.5).zoom).toBe(1);
  });
});
