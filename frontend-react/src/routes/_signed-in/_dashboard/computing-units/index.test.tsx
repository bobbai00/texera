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

import { screen, waitFor, within } from "@testing-library/react";
import { http } from "msw";
import { describe, expect, it } from "vitest";
import { admin, reader } from "@/testing/fixtures";
import { db } from "@/testing/mock-api";
import { errorResponse } from "@/testing/mock-api/access";
import { addComputingUnit } from "@/testing/mock-api/execution";
import { renderApp } from "@/testing/render";
import { server } from "@/testing/server";
import { signedInUserFor } from "@/testing/sign-in";
import { spokenText } from "@/testing/text";

const openPage = async (signedIn = signedInUserFor(admin)) => {
  const rendered = renderApp("/computing-units", { signedIn });
  await screen.findByRole("heading", { level: 1, name: "Computing units" });
  return rendered;
};

describe("the computing units page", () => {
  it("lists the user's units and those shared with them, with where each stands and what it has", async () => {
    addComputingUnit(db, { name: "Local" });
    addComputingUnit(db, {
      name: "Big one",
      type: "kubernetes",
      status: "Pending",
      resource: { cpuLimit: "4", memoryLimit: "4Gi", gpuLimit: "1" },
    });

    await openPage();

    const list = screen.getByRole("list", { name: "Computing units" });
    const [local, big] = within(list).getAllByRole("listitem");
    expect(spokenText(local)).toBe("Local Running Yours Made Nov 12, 2026");
    expect(spokenText(big)).toBe("Big one Pending4 CPU · 4Gi · 1 GPU Yours Made Nov 12, 2026");
  });

  it("makes a unit somewhere else, at an address, on a deployment that makes only those", async () => {
    const { user } = await openPage();

    await user.click(screen.getByRole("button", { name: "New computing unit" }));
    const dialog = screen.getByRole("dialog", { name: "New computing unit" });
    await user.clear(within(dialog).getByRole("textbox", { name: "Name" }));
    await user.type(within(dialog).getByRole("textbox", { name: "Name" }), "Lab machine");
    expect(within(dialog).getByRole("textbox", { name: "Address" })).toHaveValue(`${window.location.origin}/wsapi`);
    await user.click(within(dialog).getByRole("button", { name: "Make it" }));

    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(await screen.findByText("Lab machine")).toBeInTheDocument();
    expect(db.computingUnits.at(-1)).toMatchObject({ name: "Lab machine", type: "local" });
  });

  it("makes a unit of the cluster with the limits chosen, and watches it start", async () => {
    db.unitTypes = ["kubernetes", "local"];
    const { user } = await openPage();

    await user.click(screen.getByRole("button", { name: "New computing unit" }));
    const dialog = screen.getByRole("dialog", { name: "New computing unit" });
    await user.click(within(dialog).getByRole("combobox", { name: "CPUs" }));
    await user.click(screen.getByRole("option", { name: "4" }));
    await user.click(within(dialog).getByRole("button", { name: "Make it" }));

    const list = await screen.findByRole("list", { name: "Computing units" });
    const row = within(list).getByRole("listitem");
    expect(row).toHaveTextContent("Pending4 CPU · 1Gi");
    db.computingUnits[0].status = "Running";
    await waitFor(() => expect(row).toHaveTextContent("Running"), { timeout: 5000 });
  });

  it("makes a unit of the cluster with rows of worker nodes, up to as many as the deployment allows", async () => {
    db.unitTypes = ["kubernetes", "local"];
    const { user } = await openPage();

    await user.click(screen.getByRole("button", { name: "New computing unit" }));
    const dialog = screen.getByRole("dialog", { name: "New computing unit" });
    await user.click(within(dialog).getByRole("button", { name: "Add worker nodes" }));
    const row = within(dialog).getByRole("group", { name: "Worker nodes, row 1" });
    // Like the main node, with no GPU.
    expect(within(row).getByRole("combobox", { name: "CPUs" })).toHaveTextContent("1");
    expect(within(row).getByRole("combobox", { name: "GPUs" })).toHaveTextContent("0");
    await user.clear(within(row).getByRole("spinbutton", { name: "How many" }));
    await user.type(within(row).getByRole("spinbutton", { name: "How many" }), "5");
    // More than the deployment allows.
    expect(within(dialog).getByText("A unit may have up to 4 worker nodes.")).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "Make it" })).toBeDisabled();
    expect(within(dialog).getByRole("button", { name: "Add worker nodes" })).toBeDisabled();
    await user.clear(within(row).getByRole("spinbutton", { name: "How many" }));
    await user.type(within(row).getByRole("spinbutton", { name: "How many" }), "2");
    await user.click(within(dialog).getByRole("button", { name: "Add worker nodes" }));
    const second = within(dialog).getByRole("group", { name: "Worker nodes, row 2" });
    await user.click(within(second).getByRole("combobox", { name: "GPUs" }));
    await user.click(screen.getByRole("option", { name: "1" }));
    await user.click(within(dialog).getByRole("button", { name: "Make it" }));

    const list = await screen.findByRole("list", { name: "Computing units" });
    expect(within(list).getByRole("listitem")).toHaveTextContent("Pending1 CPU · 1Gi4 nodes");
    expect(db.computingUnits.at(-1)?.workers?.map(worker => worker.gpu)).toEqual([0, 0, 1]);
  });

  it("shows the nodes of a unit with worker nodes, and where each one's pod stands", async () => {
    addComputingUnit(db, {
      name: "Spread",
      type: "kubernetes",
      resource: { cpuLimit: "4", memoryLimit: "4Gi", gpuLimit: "0" },
      workers: [
        { cpu: "2", memory: "2Gi", gpu: 0, phase: "Running" },
        { cpu: "2", memory: "2Gi", gpu: 1, phase: "Pending" },
      ],
    });
    const { user } = await openPage();

    await user.click(screen.getByRole("button", { name: "3 nodes" }));

    const table = await screen.findByRole("table", { name: "Nodes" });
    const cells = within(table)
      .getAllByRole("row")
      .map(row => Array.from(row.children, cell => cell.textContent));
    expect(cells).toEqual([
      ["Node", "Has", "Pod"],
      ["Main", "4 CPU · 4Gi", "Running"],
      ["Worker 1", "2 CPU · 2Gi", "Running"],
      ["Worker 2", "2 CPU · 2Gi · 1 GPU", "Pending"],
    ]);
  });

  it("shows why the service would not make a unit", async () => {
    server.use(
      http.post("/api/computing-unit/create", () => errorResponse(403, "You may have at most 2 units running."))
    );
    const { user } = await openPage();

    await user.click(screen.getByRole("button", { name: "New computing unit" }));
    const dialog = screen.getByRole("dialog", { name: "New computing unit" });
    await user.click(within(dialog).getByRole("button", { name: "Make it" }));

    expect(await within(dialog).findByRole("alert")).toHaveTextContent("You may have at most 2 units running.");
  });

  it("ends a unit its owner chooses to, and lets someone it is shared with only use it", async () => {
    addComputingUnit(db, { name: "Mine", ownerUid: reader.uid });
    const shared = addComputingUnit(db, { name: "Theirs" });
    db.resources.find(each => each.type === "computing-unit" && each.id === shared.cuid)!.grants = [
      { uid: reader.uid, privilege: "WRITE" },
    ];
    const { user } = await openPage(signedInUserFor(reader));

    // Someone a unit is shared with may share it on, but only its owner may end it.
    await user.click(screen.getByRole("button", { name: "More actions for Theirs" }));
    expect(screen.queryByRole("menuitem", { name: "Delete" })).not.toBeInTheDocument();
    await user.keyboard("{Escape}");
    await user.click(screen.getByRole("button", { name: "More actions for Mine" }));
    await user.click(screen.getByRole("menuitem", { name: "Delete" }));
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Delete" }));

    await waitFor(() => expect(db.computingUnits.map(unit => unit.name)).toEqual(["Theirs"]));
  });

  it("finds units by their names and orders them, as every list of resources does", async () => {
    addComputingUnit(db, { name: "Small one" });
    addComputingUnit(db, { name: "Big one" });
    const { user } = await openPage();
    const names = () =>
      within(screen.getByRole("list", { name: "Computing units" }))
        .getAllByRole("listitem")
        .map(item => spokenText(item).split(" Running")[0]);

    await user.type(screen.getByRole("searchbox", { name: "Search computing units" }), "big");
    await waitFor(() => expect(names()).toEqual(["Big one"]));

    await user.clear(screen.getByRole("searchbox", { name: "Search computing units" }));
    await user.click(screen.getByRole("combobox", { name: "Order" }));
    await user.click(screen.getByRole("option", { name: "Name, A to Z" }));
    await waitFor(() => expect(names()).toEqual(["Big one", "Small one"]));
  });

  it("shows the units in either view, and has no choice of public ones, which a unit cannot be", async () => {
    addComputingUnit(db, { name: "Local" });
    const { user } = await openPage();
    const list = () => screen.getByRole("list", { name: "Computing units" });
    const asRows = spokenText(within(list()).getByRole("listitem"));

    await user.click(screen.getByRole("radio", { name: "Cards" }));

    expect(screen.getByRole("radio", { name: "Cards" })).toBeChecked();
    expect(spokenText(within(list()).getByRole("listitem"))).toBe(asRows);
    expect(screen.queryByRole("radio", { name: "Public" })).not.toBeInTheDocument();
  });
});
