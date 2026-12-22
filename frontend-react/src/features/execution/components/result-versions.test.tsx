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

import { screen, within } from "@testing-library/react";
import { http, HttpResponse } from "msw/http";
import { beforeEach, describe, expect, it } from "vitest";
import type { WorkflowResult } from "@/components/resource/kept-results";
import type { ExecutionSnapshot, OperatorResult, OperatorResults } from "@/lib/execution/client";
import { admin } from "@/testing/fixtures";
import { chartHistory } from "@/testing/operator-executions";
import { renderWithProviders } from "@/testing/render";
import { server } from "@/testing/server";
import { signInAs } from "@/testing/sign-in";
import { ResultVersions } from "./result-versions";

/** A page of a result as the result service answers it (ResultResource.ResultPage), of these species. */
const pageOf = (...species: string[]) => ({
  table: species.map(name => ({ species: name })),
  schema: [{ attributeName: "species", attributeType: "string" }],
  rowCount: species.length,
});

/** The limit's result, which the workflow keeps: its second version, which execution 6 made, and its first. */
const kept: WorkflowResult = {
  id: 41,
  node: "limit:output-0",
  name: "Limit",
  versions: [
    { vno: 2, rowCount: 2, visualization: false, creatorName: "Alice", createdAt: 1_797_000_000_000, executionId: 6 },
    { vno: 1, rowCount: 1, visualization: false, creatorName: "Grace", createdAt: 1_796_000_000_000, executionId: 3 },
  ],
};

/** What execution 6 kept of the limit, shown as an earlier execution's. */
const earlier: OperatorResult = { kind: "table", totalRows: 2, revision: 0, earlier: { executionId: 6 } };

/** The execution shown, with these results. */
const showing = (results: Record<string, OperatorResults>): ExecutionSnapshot => ({
  connected: true,
  settled: true,
  state: "Completed",
  executionId: 9,
  followedAtDashboard: false,
  operators: {},
  results,
  errors: [],
  console: {},
});

/** The card of the limit's result, with what the execution shows and what the workflow keeps of it. */
const cardOf = (results: Record<string, OperatorResults>, withKept?: WorkflowResult) => (
  <ResultVersions
    client={undefined}
    snapshot={showing(results)}
    operatorId="limit"
    port={0}
    kept={withKept}
    workflowId={34}
    operatorNames={{ limit: "Limit" }}
  />
);

describe("ResultVersions", () => {
  beforeEach(() => {
    signInAs(admin);
    server.use(
      http.get("/api/results/executions/6/operators/limit/pages", () => HttpResponse.json(pageOf("Adelie", "Gentoo"))),
      http.get("/api/results/kept/41/versions/:vno/pages", ({ params }) =>
        HttpResponse.json(params.vno === "1" ? pageOf("Chinstrap") : pageOf("Adelie", "Gentoo"))
      )
    );
  });

  it("chooses the version that holds the result shown, lists them newest first, and shows the rows of another", async () => {
    const { user } = renderWithProviders(cardOf({ limit: { 0: { ...earlier, version: 2 } } }, kept));

    const version = screen.getByRole("combobox", { name: "Version" });
    expect(version).toHaveTextContent(/^v2 · 2 rows · Alice · /);
    expect(await screen.findByText("Gentoo")).toBeInTheDocument();

    await user.click(version);
    const options = screen.getAllByRole("option");
    expect(options.map(option => option.textContent)).toEqual([
      expect.stringMatching(/^v2 · 2 rows · Alice · /),
      expect.stringMatching(/^v1 · 1 row · Grace · /),
    ]);
    await user.click(options[1]);

    expect(await screen.findByText("Chinstrap")).toBeInTheDocument();
    expect(screen.getByText("1 row · page 1 of 1")).toBeInTheDocument();
  });

  it("offers the result shown where no version holds it, and shows the newest version where nothing is shown", async () => {
    const { unmount } = renderWithProviders(cardOf({ limit: { 0: earlier } }, kept));
    expect(screen.getByRole("combobox", { name: "Version" })).toHaveTextContent("Shown on the canvas");
    expect(await screen.findByText("Gentoo")).toBeInTheDocument();
    unmount();

    renderWithProviders(cardOf({}, kept));
    expect(screen.getByRole("combobox", { name: "Version" })).toHaveTextContent(/^v2 · /);
    expect(await screen.findByText("Gentoo")).toBeInTheDocument();
  });

  it("says, on a tab of its own, the history of what is shown, from the execution that made it", async () => {
    const histories: string[] = [];
    server.use(
      http.get("/api/v1/workflows/34/executions/:eid/operators/limit/history", ({ params }) => {
        histories.push(String(params.eid));
        return HttpResponse.json({ items: chartHistory });
      })
    );
    const { user } = renderWithProviders(cardOf({ limit: { 0: earlier } }, kept));
    await user.click(screen.getByRole("tab", { name: "History" }));

    const history = await screen.findByRole("list", { name: "History" });
    expect(
      within(history)
        .getAllByRole("listitem")
        .map(item => item.textContent)
    ).toEqual([
      expect.stringMatching(/^Island chart · Execution #102Completed/),
      expect.stringMatching(/^Count by island · Execution #101Completed.* · Approved by Alice$/),
      expect.stringMatching(/^Penguins · Execution #101Completed.*Read penguins v2 · biscoe\.csv$/),
    ]);
    expect(histories).toEqual(["6"]);

    await user.click(within(history).getByRole("button", { name: /^Count by island/ }));
    expect(screen.getByText("Count the penguins on each island.")).toBeInTheDocument();

    await user.click(screen.getByRole("tab", { name: "Result" }));
    await user.click(screen.getByRole("combobox", { name: "Version" }));
    await user.click(screen.getByRole("option", { name: /^v1 · / }));
    await user.click(screen.getByRole("tab", { name: "History" }));
    await screen.findByRole("list", { name: "History" });
    expect(histories).toEqual(["6", "3"]);
  });

  it("is the result as the execution shows it where the workflow keeps none, and says when nothing is kept", async () => {
    const { unmount } = renderWithProviders(cardOf({ limit: { 0: earlier } }));
    expect(await screen.findByText("Gentoo")).toBeInTheDocument();
    expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
    unmount();

    renderWithProviders(cardOf({}));
    expect(screen.getByText("Nothing of it is kept yet.")).toBeInTheDocument();
  });
});
