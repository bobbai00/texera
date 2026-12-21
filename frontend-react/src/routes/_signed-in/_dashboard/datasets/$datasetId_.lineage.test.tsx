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
import { HttpResponse, http } from "msw";
import { describe, expect, it } from "vitest";
import { LineageButton } from "@/components/resource/lineage-button";
import { admin } from "@/testing/fixtures";
import { lineageIds, repositoryLineage } from "@/testing/lineage";
import { renderApp, renderWithProviders } from "@/testing/render";
import { server } from "@/testing/server";
import { signInAs } from "@/testing/sign-in";

const { spots } = lineageIds;

describe("the lineage page of a dataset", () => {
  it("draws what the dataset came from and what came of it, under the dataset's own page in the trail", async () => {
    server.use(
      http.get<{ rid: string }>("/api/v1/resources/:rid/lineage", ({ params }) =>
        HttpResponse.json(repositoryLineage(Number(params.rid)))
      )
    );
    renderApp(`/datasets/${spots}/lineage`, { signedIn: signInAs(admin) });

    expect(await screen.findByRole("heading", { name: "Lineage" })).toBeVisible();
    const trail = screen.getByRole("navigation", { name: "breadcrumb" });
    expect(within(trail).getByRole("link", { name: "Datasets" })).toBeVisible();
    expect(within(trail).getByRole("link", { name: "Mouse-brain-spots" })).toHaveAttribute(
      "href",
      expect.stringMatching(new RegExp(`/datasets/${spots}$`))
    );
    const graph = screen.getByRole("figure", { name: "Lineage graph" });
    // The dataset is the one the page is about.
    expect(within(graph).getByLabelText("Dataset Mouse-brain-spots")).toHaveAttribute("data-lineage-focus", "true");
    expect(within(graph).getByLabelText("Workflow Cells by brain region")).toBeVisible();
  });

  it("says so when nothing reads the dataset yet", async () => {
    server.use(
      http.get<{ rid: string }>("/api/v1/resources/:rid/lineage", ({ params }) =>
        HttpResponse.json({
          rid: Number(params.rid),
          resources: [{ rid: Number(params.rid), kind: "dataset", name: "Lonely", readable: true, versions: [] }],
          executions: [],
          results: [],
          edges: [],
        })
      )
    );
    renderApp(`/datasets/${spots}/lineage`, { signedIn: signInAs(admin) });

    expect(await screen.findByText("No lineage yet")).toBeVisible();
    expect(screen.getByText("No workflow reads it yet.")).toBeVisible();
  });
});

describe("the button that opens a lineage", () => {
  it("opens the lineage page of the resource it is on", () => {
    renderWithProviders(
      <LineageButton
        kind="dataset"
        id={spots}
      />
    );
    expect(screen.getByRole("link", { name: "Lineage" })).toHaveAttribute(
      "href",
      expect.stringMatching(new RegExp(`/datasets/${spots}/lineage$`))
    );
  });
});
