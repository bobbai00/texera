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
import { describe, expect, it } from "vitest";
import { lineageIds, repositoryLineage } from "@/testing/lineage";
import { renderWithProviders } from "@/testing/render";
import { LineageGraph } from "./lineage-graph";

const { spots, repository, workflow } = lineageIds;

describe("the lineage graph", () => {
  it("draws each resource with its versions, each execution with its unit, and what each kept", () => {
    renderWithProviders(<LineageGraph lineage={repositoryLineage()} />);
    const graph = screen.getByRole("figure", { name: "Lineage graph" });

    const dataset = within(graph).getByLabelText("Dataset Mouse-brain-spots");
    expect(within(dataset).getByRole("link", { name: "Mouse-brain-spots" })).toHaveAttribute(
      "href",
      expect.stringContaining(`/datasets/${spots}`)
    );
    // A version opens the dataset's page at that version, by the version's own id.
    expect(within(dataset).getByRole("link", { name: "Version 1" })).toHaveAttribute(
      "href",
      expect.stringContaining("version=701")
    );
    expect(dataset).toHaveTextContent("mouse_brain_spots.csv");
    expect(dataset).toHaveTextContent("by Bob Builder");

    // The code's functions open the repository's file at each.
    const code = within(graph).getByLabelText("Repository brainglobe-utils");
    expect(code).toHaveTextContent("2fc0b38");
    expect(within(code).getByRole("link", { name: "analysis.py · calculate_densities" })).toHaveAttribute(
      "href",
      expect.stringMatching(new RegExp(`/external-resources/${repository}\\?.*symbol=calculate_densities`))
    );

    // A dataset nobody here may read stands unnamed, and opens nothing.
    const hidden = within(graph).getByLabelText("Dataset Not shared with you");
    expect(within(hidden).queryByRole("link")).toBeNull();

    const execution = within(graph).getByLabelText("Execution Densities: Completed, version 2");
    expect(execution).toHaveTextContent("2 results · 1 reused");
    expect(execution).toHaveTextContent("Small");
    expect(execution).toHaveTextContent("2 cores · 2 GB");
    expect(within(graph).getByLabelText("Execution First try: Failed, version 1")).toBeInTheDocument();
    expect(within(graph).getAllByLabelText("Result of Cells per mm3 by region")[0]).toHaveTextContent("294 rows");

    const arrows = graph.querySelectorAll("[data-lineage-arrow]");
    expect(arrows).toHaveLength(11);
    expect(graph.querySelectorAll("[data-lineage-dashed]")).toHaveLength(1);
  });

  it("draws a session that read a dataset as a session, with its draft's versions, which opens its page", () => {
    const read = repositoryLineage(spots);
    const lineage = {
      ...read,
      resources: read.resources.map(each => (each.rid === workflow ? { ...each, kind: "session" as const } : each)),
    };
    renderWithProviders(<LineageGraph lineage={lineage} />);
    const graph = screen.getByRole("figure", { name: "Lineage graph" });

    // Drawn where a workflow is, as what read the dataset and executed, not as a source.
    const session = within(graph).getByLabelText("Session Cells by brain region");
    expect(session).toHaveAttribute("data-lineage-role", "workflow");
    expect(session).toHaveTextContent("Session");
    expect(within(session).getByRole("link", { name: "Cells by brain region" })).toHaveAttribute(
      "href",
      expect.stringContaining(`/sessions/${workflow}`)
    );
    expect(within(session).getByRole("link", { name: "Version 2" })).toBeInTheDocument();
    expect(within(graph).queryByLabelText(/^Workflow /)).not.toBeInTheDocument();
  });

  it("shows the resources alone, zoomed out, and their versions again, zoomed in", async () => {
    const { user } = renderWithProviders(<LineageGraph lineage={repositoryLineage()} />);
    const graph = screen.getByRole("figure", { name: "Lineage graph" });

    await user.click(screen.getByRole("radio", { name: "Resources" }));
    expect(within(graph).queryByLabelText(/^Execution /)).toBeNull();
    expect(within(graph).getByLabelText("Workflow Cells by brain region")).toHaveTextContent("Workflow · v2");
    // Zoomed out, the workflow shows what its newest execution kept.
    expect(within(graph).getAllByLabelText(/^Result of /)).toHaveLength(2);

    await user.click(screen.getByRole("radio", { name: "Versions" }));
    expect(within(graph).getAllByLabelText(/^Execution /)).toHaveLength(3);
  });

  it("folds a workflow's earlier versions into one row, which opens them and folds them back", async () => {
    const lineage = repositoryLineage();
    const work = lineage.resources[0];
    if (!work) throw new Error("the fixture has no workflow");
    work.versions = [1, 2, 3, 4, 5, 6].map(vno => ({
      vno,
      id: 500 + vno,
      creationTime: new Date(Date.UTC(2026, 11, 1, 9, vno)).toISOString(),
      executions: 1,
    }));
    const { user } = renderWithProviders(<LineageGraph lineage={lineage} />);
    const box = within(screen.getByRole("figure", { name: "Lineage graph" })).getByLabelText(
      "Workflow Cells by brain region"
    );

    expect(within(box).getAllByRole("link", { name: /^Version / })).toHaveLength(4);
    await user.click(within(box).getByRole("button", { name: "+2 earlier versions · 2 executions" }));
    expect(within(box).getAllByRole("link", { name: /^Version / })).toHaveLength(6);
    await user.click(within(box).getByRole("button", { name: "Fewer versions" }));
    expect(within(box).getAllByRole("link", { name: /^Version / })).toHaveLength(4);
  });

  it("lights what the pointer is on touches, and dims the rest", async () => {
    const { user } = renderWithProviders(<LineageGraph lineage={repositoryLineage()} />);
    const graph = screen.getByRole("figure", { name: "Lineage graph" });

    await user.hover(within(graph).getByLabelText("Dataset Brain-regions"));
    expect(within(graph).getByLabelText("Workflow Cells by brain region")).not.toHaveClass("opacity-40");
    expect(within(graph).getByLabelText("Dataset Mouse-brain-spots")).toHaveClass("opacity-40");

    await user.unhover(within(graph).getByLabelText("Dataset Brain-regions"));
    expect(within(graph).getByLabelText("Dataset Mouse-brain-spots")).not.toHaveClass("opacity-40");
  });
});
