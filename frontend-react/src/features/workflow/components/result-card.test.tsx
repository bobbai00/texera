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

import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { ResultCard } from "./result-card";

const card = (onClose = vi.fn()) => (
  <ResultCard
    title="Result of Limit"
    amount="2 rows"
    kind="table"
    onClose={onClose}>
    <button type="button">Next</button>
  </ResultCard>
);

/** The card's size, as it is drawn. */
const sizeOf = (region: HTMLElement) => [region.style.width, region.style.height];

/** Drags one of the card's handles by so much. */
function drag(region: HTMLElement, handle: "right" | "bottom" | "corner", dx: number, dy: number) {
  fireEvent.pointerDown(region.querySelector(`[data-handle=${handle}]`)!, { button: 0, clientX: 100, clientY: 100 });
  fireEvent.pointerMove(window, { clientX: 100 + dx, clientY: 100 + dy });
  fireEvent.pointerUp(window);
}

describe("ResultCard", () => {
  it("says whose result it is and how much it holds, and takes the keyboard when it opens", () => {
    render(card());

    const region = screen.getByRole("region", { name: "Result of Limit" });
    expect(region).toHaveTextContent("Result of Limit2 rows");
    expect(region).toHaveFocus();
    expect(sizeOf(region)).toEqual(["520px", "400px"]);
  });

  it("closes by its button, and by Escape in it, unless something in it took the Escape", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(
      <ResultCard
        title="Result of Limit"
        amount="2 rows"
        kind="table"
        onClose={onClose}>
        <input
          aria-label="Find"
          onKeyDown={event => event.key === "Escape" && event.preventDefault()}
        />
      </ResultCard>
    );

    await user.click(screen.getByRole("textbox", { name: "Find" }));
    await user.keyboard("{Escape}");
    expect(onClose).not.toHaveBeenCalled();

    screen.getByRole("region", { name: "Result of Limit" }).focus();
    await user.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole("button", { name: "Close the result" }));
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it("is resized by its right and bottom edges, staying centered, between its least and its most", () => {
    render(card());
    const region = screen.getByRole("region", { name: "Result of Limit" });

    // It stays centered under its chip: its left edge goes as far out as its right one is dragged.
    drag(region, "right", 60, 500);
    expect(sizeOf(region)).toEqual(["640px", "400px"]);
    drag(region, "bottom", 500, 80);
    expect(sizeOf(region)).toEqual(["640px", "480px"]);
    drag(region, "corner", -40, -40);
    expect(sizeOf(region)).toEqual(["560px", "440px"]);

    drag(region, "corner", -2000, -2000);
    expect(sizeOf(region)).toEqual(["320px", "200px"]);
    drag(region, "corner", 2000, 2000);
    expect(sizeOf(region)).toEqual(["1040px", "800px"]);
  });

  it("is as large the next time as the viewer left a result of its kind: a table, or a visualization", () => {
    const first = render(card());
    drag(screen.getByRole("region", { name: "Result of Limit" }), "corner", 50, 40);
    first.unmount();

    // A visualization's card is taller from the start, for a chart to be whole in it, and is as it was.
    const chart = render(
      <ResultCard
        title="Result of Sort"
        amount="Visualization"
        kind="visualization"
        onClose={vi.fn()}>
        <p>Bars</p>
      </ResultCard>
    );
    expect(sizeOf(screen.getByRole("region", { name: "Result of Sort" }))).toEqual(["560px", "540px"]);
    chart.unmount();

    render(
      <ResultCard
        title="Result of Filter"
        amount="3 rows"
        kind="table"
        onClose={vi.fn()}>
        <p>Rows</p>
      </ResultCard>
    );
    expect(sizeOf(screen.getByRole("region", { name: "Result of Filter" }))).toEqual(["620px", "440px"]);
  });
});
