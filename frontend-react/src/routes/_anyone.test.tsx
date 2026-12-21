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
import type { UserEvent } from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { admin, newcomer, reader, type TestUser } from "@/testing/fixtures";
import { db } from "@/testing/mock-api";
import { addDataset } from "@/testing/mock-api/dataset";
import { addModel } from "@/testing/mock-api/model";
import { addWorkflow } from "@/testing/mock-api/workflow";
import { renderApp } from "@/testing/render";
import { signedInUserFor } from "@/testing/sign-in";
import { spokenText } from "@/testing/text";

/** A day before the day the fake backend makes things on. */
const nov11 = Date.UTC(2026, 10, 11, 12);

/** The rows of a kind's list, each as what it says. */
async function rows(label: string) {
  const list = await screen.findByRole("list", { name: label });
  return within(list).getAllByRole("listitem").map(spokenText);
}

/** The pages of the main navigation, each with its address. */
const navigationLinks = () =>
  within(screen.getByRole("navigation", { name: "Main" }))
    .getAllByRole("link")
    .map(link => [link.textContent, link.getAttribute("href")]);

async function signIn(user: UserEvent, { name, password }: Pick<TestUser, "name" | "password">) {
  await user.type(await screen.findByLabelText("Username"), name);
  await user.type(screen.getByLabelText("Password"), password);
  await user.click(screen.getByRole("button", { name: "Sign in" }));
}

// The page of each kind that can be public: workflows, datasets and models. What a user has there is in
// resource-list-page.test.tsx; these are what a guest has, and how the page follows whoever reads it.
describe("the pages anyone may open", () => {
  it("list a guest the public workflows alone, with how each was received, and nothing to make or change one by", async () => {
    const liked = addWorkflow(db, {
      name: "Penguin masses",
      description: "Heavy penguins by species",
      ownerUid: reader.uid,
      isPublic: true,
    });
    addWorkflow(db, { name: "Private one", ownerUid: reader.uid });
    db.likes.push({ type: "workflow", id: liked.wid, uid: admin.uid });
    db.clones.push(liked.wid);

    renderApp("/workflows");

    expect(await screen.findByRole("heading", { level: 1, name: "Workflows" })).toBeInTheDocument();
    // None says that it is public: the list holds nothing else.
    await waitFor(async () =>
      expect(await rows("Workflows")).toEqual([
        "Penguin masses 1 likes 1 copies Heavy penguins by species Shared by reader Made Nov 12, 2026",
      ])
    );
    expect(screen.getByRole("link", { name: "Penguin masses" })).toHaveAttribute("href", `/workflows/${liked.wid}`);
    expect(screen.queryByRole("radio", { name: "Private" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^More actions/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "New workflow" })).not.toBeInTheDocument();
  });

  it("list a guest the public datasets and models of everyone too, found by their words and shown in either view", async () => {
    addDataset(db, { name: "Iris", ownerUid: reader.uid, isPublic: true });
    addDataset(db, { name: "Penguins", description: "Antarctic birds", isPublic: true });
    addDataset(db, { name: "Patients" });
    addModel(db, { name: "Classifier", isPublic: true });

    const datasets = renderApp("/datasets");

    expect(await rows("Datasets")).toHaveLength(2);
    await datasets.user.type(screen.getByRole("searchbox", { name: "Search datasets" }), "antarctic");
    await waitFor(async () =>
      expect(await rows("Datasets")).toEqual(["Penguins Antarctic birds Shared by texera Made Nov 12, 2026"])
    );
    await datasets.user.click(screen.getByRole("radio", { name: "Cards" }));
    expect(await rows("Datasets")).toEqual(["Penguins Antarctic birds Shared by texera Made Nov 12, 2026"]);
    datasets.unmount();

    renderApp("/models");
    expect(await rows("Models")).toEqual(["Classifier Shared by texera Made Nov 12, 2026"]);
  });

  it("say so when nothing of the kind is public yet", async () => {
    addModel(db, { name: "Mine" });

    renderApp("/models");

    expect(await screen.findByText("No public models yet")).toBeInTheDocument();
    expect(screen.getByText("What anyone makes public, in its sharing, is listed here.")).toBeInTheDocument();
  });

  it("have a guest's navigation: the three pages, and the way to sign in and back to the page", async () => {
    renderApp("/datasets");

    expect(await screen.findByRole("list", { name: "Public" })).toBeVisible();
    expect(navigationLinks()).toEqual([
      ["Workflows", "/workflows"],
      ["Datasets", "/datasets"],
      ["Models", "/models"],
    ]);
    expect(screen.getByRole("link", { name: "Sign in" })).toHaveAttribute("href", "/sign-in?redirect=%2Fdatasets");
  });

  it("show whoever signs in from one what they may open there, with what is theirs to do", async () => {
    addDataset(db, { name: "Patients" });
    addDataset(db, { name: "Census", ownerUid: reader.uid, isPublic: true, creationTime: nov11 });
    const { user, router } = renderApp("/datasets");
    expect(await rows("Datasets")).toEqual(["Census Shared by reader@example.com Made Nov 11, 2026"]);

    await user.click(screen.getByRole("link", { name: "Sign in" }));
    await signIn(user, admin);

    await waitFor(() => expect(router.state.location.pathname).toBe("/datasets"));
    await waitFor(async () =>
      expect(await rows("Datasets")).toEqual([
        "Patients Private Yours Made Nov 12, 2026",
        "Census Public Shared by reader@example.com Made Nov 11, 2026",
      ])
    );
    expect(screen.getByRole("radio", { name: "All" })).toBeChecked();
    expect(screen.getByRole("button", { name: "More actions for Patients" })).toBeInTheDocument();
  });

  it("show the user who signs out what a guest has of the page they were on, and none of what was theirs", async () => {
    addDataset(db, { name: "Patients" });
    addDataset(db, { name: "Census", isPublic: true });
    const { user } = renderApp("/datasets", { signedIn: signedInUserFor(admin) });
    expect(await rows("Datasets")).toHaveLength(2);

    await user.click(screen.getByRole("button", { name: "Account" }));
    await user.click(await screen.findByRole("menuitem", { name: "Sign out" }));

    expect(await screen.findByRole("link", { name: "Sign in" })).toBeInTheDocument();
    await waitFor(async () => expect(await rows("Datasets")).toEqual(["Census Shared by texera Made Nov 12, 2026"]));
    expect(screen.queryByRole("button", { name: /^More actions/ })).not.toBeInTheDocument();
    expect(localStorage.getItem("access_token")).toBeNull();
  });

  it("read an account that is not active yet as a guest, which keeps its menu to sign out by", async () => {
    addDataset(db, { name: "Census", ownerUid: reader.uid, isPublic: true });
    addDataset(db, { name: "Patients", ownerUid: reader.uid });

    renderApp("/datasets", { signedIn: signedInUserFor(newcomer) });

    expect(await rows("Datasets")).toEqual(["Census Shared by reader@example.com Made Nov 12, 2026"]);
    expect(screen.getByRole("button", { name: "Account" })).toHaveTextContent(newcomer.name);
    expect(screen.queryByRole("button", { name: "New dataset" })).not.toBeInTheDocument();
    expect(navigationLinks().map(([label]) => label)).toEqual(["Workflows", "Datasets", "Models"]);
  });

  it("send a guest to sign in for a kind whose public ones the deployment does not list them", async () => {
    addDataset(db, { name: "Census", isPublic: true });
    db.settings.dataset_enabled = "false";

    const datasets = renderApp("/datasets");
    expect(await screen.findByRole("heading", { name: "Sign in to Texera" })).toBeInTheDocument();
    expect(datasets.router.state.location.search).toEqual({ redirect: "/datasets" });
    datasets.unmount();

    // The other kinds keep their pages, and the navigation leaves that one out.
    const workflows = renderApp("/workflows");
    expect(await screen.findByRole("heading", { level: 1, name: "Workflows" })).toBeInTheDocument();
    expect(navigationLinks().map(([label]) => label)).toEqual(["Workflows", "Models"]);
    workflows.unmount();

    // With the hub off, a guest is listed none of the three.
    db.settings.hub_enabled = "false";
    const { router } = renderApp("/workflows");
    expect(await screen.findByRole("heading", { name: "Sign in to Texera" })).toBeInTheDocument();
    expect(router.state.location.search).toEqual({ redirect: "/workflows" });
  });

  it("list a user everything of the kind they may open, whatever the deployment lists to guests", async () => {
    db.settings.hub_enabled = "false";
    addDataset(db, { name: "Patients" });
    addDataset(db, { name: "Census", ownerUid: reader.uid, isPublic: true, creationTime: nov11 });

    renderApp("/datasets", { signedIn: signedInUserFor(admin) });

    expect(await rows("Datasets")).toEqual([
      "Patients Private Yours Made Nov 12, 2026",
      "Census Public Shared by reader@example.com Made Nov 11, 2026",
    ]);
  });
});
