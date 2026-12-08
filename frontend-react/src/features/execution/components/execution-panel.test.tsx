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

import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import { FloatingArea } from "@/components/floating/floating-area";
import type { ExecutionSnapshot } from "@/lib/execution/client";
import { ExecutionPanel } from "./execution-panel";

/** An execution that ended well, with nothing printed and no errors. */
const completed: ExecutionSnapshot = {
  connected: true,
  settled: true,
  state: "Completed",
  followedAtDashboard: false,
  operators: {},
  results: {},
  errors: [],
  console: {},
};

const printed: ExecutionSnapshot = {
  ...completed,
  console: {
    udf: [
      { kind: "PRINT", title: "3 penguins read", message: "" },
      { kind: "PRINT", title: "", message: "heaviest: Gentoo" },
    ],
  },
};

const failed: ExecutionSnapshot = {
  ...completed,
  state: "Failed",
  errors: [{ message: "mass is not a number", operatorId: "udf" }, { message: "The unit ran out of memory" }],
};

/** The panel over a canvas, as a page shows it. */
const panelOf = (snapshot: ExecutionSnapshot) => (
  <FloatingArea
    panels={
      <ExecutionPanel
        snapshot={snapshot}
        operatorNames={{ udf: "Weigh penguins" }}
      />
    }>
    <p>Canvas</p>
  </FloatingArea>
);

beforeEach(() => localStorage.clear());

describe("ExecutionPanel", () => {
  it("is not there while there is no execution to tell of", () => {
    render(panelOf({ ...completed, state: "Uninitialized" }));

    expect(screen.queryByRole("button", { name: /Execution/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Execution" })).not.toBeInTheDocument();
  });

  it("is a button that says how the execution stands, until the user shows it", async () => {
    const user = userEvent.setup();
    render(panelOf(printed));
    expect(screen.queryByRole("region", { name: "Execution" })).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Execution Completed" }));

    // What the operators printed, each line under its operator's name.
    const execution = screen.getByRole("region", { name: "Execution" });
    expect(within(execution).getByRole("tab", { name: "Console (2)" })).toHaveAttribute("aria-selected", "true");
    expect(
      within(within(execution).getByRole("list", { name: "Console" }))
        .getAllByRole("listitem")
        .map(line => line.textContent)
    ).toEqual(["Weigh penguins: 3 penguins read", "Weigh penguins: heaviest: Gentoo"]);
  });

  it("comes up on why an execution failed, until the user minimizes it", async () => {
    const user = userEvent.setup();
    const { rerender } = render(panelOf(completed));
    expect(screen.getByRole("button", { name: "Execution Completed" })).toBeVisible();

    rerender(panelOf(failed));

    const execution = screen.getByRole("region", { name: "Execution" });
    expect(within(execution).getByRole("tab", { name: "Errors (2)" })).toHaveAttribute("aria-selected", "true");
    expect(within(execution).getByText("Weigh penguins: mass is not a number")).toBeVisible();
    expect(within(execution).getByText("The unit ran out of memory")).toBeVisible();

    await user.click(within(execution).getByRole("button", { name: "Minimize Execution" }));

    expect(screen.queryByRole("region", { name: "Execution" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Execution Failed" })).toBeVisible();
  });

  it("is as the user left it again once the execution that failed is no longer the one shown", () => {
    const { rerender } = render(panelOf(failed));
    expect(screen.getByRole("region", { name: "Execution" })).toBeVisible();

    rerender(panelOf({ ...completed, state: "Running" }));

    expect(screen.queryByRole("region", { name: "Execution" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Execution Running" })).toBeVisible();
  });

  it("says that it tells of the user's last execution, when no unit shows one", async () => {
    const endedAt = Date.UTC(2026, 10, 18, 10, 0, 12);
    const user = userEvent.setup();
    render(
      <FloatingArea
        panels={
          <ExecutionPanel
            snapshot={printed}
            recorded={{
              id: 7,
              endedAt,
              kept: "unreadable",
              state: "Completed",
              operators: {},
              results: {},
              errors: [],
            }}
            operatorNames={{}}
          />
        }>
        <p>Canvas</p>
      </FloatingArea>
    );

    await user.click(screen.getByRole("button", { name: "Execution Completed" }));

    expect(
      within(screen.getByRole("region", { name: "Execution" })).getByText(
        /^Your last execution · ended .* · its results could not be read$/
      )
    ).toBeVisible();
  });
});
