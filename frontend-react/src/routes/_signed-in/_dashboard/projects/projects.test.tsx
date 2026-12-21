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
import { describe, expect, it } from "vitest";
import { admin, reader } from "@/testing/fixtures";
import { db } from "@/testing/mock-api";
import { addProject } from "@/testing/mock-api/catalog";
import { addDataset } from "@/testing/mock-api/dataset";
import { addWorkflow } from "@/testing/mock-api/workflow";
import { renderApp } from "@/testing/render";
import { signedInUserFor } from "@/testing/sign-in";

/** Has the user work in a project, as choosing it in the navigation keeps it. */
function workIn(uid: number, project: number) {
  db.userConfig[uid] = { working_project: String(project) };
}

/** The names a list of resources shows, in its order. */
async function namesIn(list: string) {
  const found = await screen.findByRole("list", { name: list });
  return within(found)
    .getAllByRole("listitem")
    .map(item => within(item).getAllByRole("link")[0].textContent);
}

describe("projects", () => {
  it("narrow every list to the project the user picks at the top of the navigation, which is kept", async () => {
    const lab = addProject(db, { name: "Lab" });
    addWorkflow(db, { name: "Screening", project: lab.rid });
    addWorkflow(db, { name: "Elsewhere" });
    const { user } = renderApp("/workflows", { signedIn: signedInUserFor(admin) });

    // Working in no project, the user has all of their workflows.
    expect(await namesIn("Workflows")).toEqual(expect.arrayContaining(["Screening", "Elsewhere"]));
    await user.click(screen.getByRole("button", { name: "Project: All" }));
    await user.click(await screen.findByRole("menuitemradio", { name: "Lab" }));

    expect(await screen.findByRole("button", { name: "Project: Lab" })).toBeInTheDocument();
    await waitFor(async () => expect(await namesIn("Workflows")).toEqual(["Screening"]));
    expect(screen.getByText(/^In Lab\./)).toBeInTheDocument();
    expect(db.userConfig[admin.uid]).toEqual({ working_project: String(lab.rid) });

    // "All" works in no project again.
    await user.click(screen.getByRole("button", { name: "Project: Lab" }));
    await user.click(await screen.findByRole("menuitemradio", { name: "All" }));
    await waitFor(async () => expect(await namesIn("Workflows")).toHaveLength(2));
    expect(db.userConfig[admin.uid]).toEqual({});
  });

  it("start with the one the user worked in last, and one that is gone counts as none", async () => {
    const lab = addProject(db, { name: "Lab" });
    addWorkflow(db, { name: "Screening", project: lab.rid });
    addWorkflow(db, { name: "Elsewhere" });
    workIn(admin.uid, lab.rid);
    const first = renderApp("/workflows", { signedIn: signedInUserFor(admin) });

    expect(await screen.findByRole("button", { name: "Project: Lab" })).toBeInTheDocument();
    expect(await namesIn("Workflows")).toEqual(["Screening"]);
    first.unmount();

    workIn(admin.uid, 987);
    renderApp("/workflows", { signedIn: signedInUserFor(admin) });
    expect(await screen.findByRole("button", { name: "Project: All" })).toBeInTheDocument();
    expect(await namesIn("Workflows")).toHaveLength(2);
  });

  it("are made from the navigation: a new one is the one the user works in, and its page opens", async () => {
    const { user, router } = renderApp("/workflows", { signedIn: signedInUserFor(admin) });

    await user.click(await screen.findByRole("button", { name: "Project: All" }));
    await user.click(await screen.findByRole("menuitem", { name: "New project" }));
    const dialog = await screen.findByRole("dialog", { name: "New project" });
    await user.type(within(dialog).getByLabelText("Name"), "Lab");
    await user.type(within(dialog).getByLabelText("Description"), "Blood sugar screening");
    await user.click(within(dialog).getByRole("button", { name: "Create" }));

    expect(await screen.findByRole("heading", { level: 1, name: "Lab" })).toBeInTheDocument();
    const [lab] = db.projects;
    expect(lab).toMatchObject({ name: "Lab", description: "Blood sugar screening" });
    expect(router.state.location.pathname).toBe(`/projects/${lab.rid}`);
    expect(screen.getByRole("button", { name: "Project: Lab" })).toBeInTheDocument();
    expect(db.userConfig[admin.uid]).toEqual({ working_project: String(lab.rid) });
  });

  it("hold what the user makes on a page while they work in one", async () => {
    const lab = addProject(db, { name: "Lab" });
    workIn(admin.uid, lab.rid);
    const { user } = renderApp("/workflows", { signedIn: signedInUserFor(admin) });

    await user.click(await screen.findByRole("button", { name: "New workflow" }));

    await waitFor(() => expect(db.workflows).toHaveLength(1));
    const made = db.resources.find(each => each.type === "workflow");
    expect(made?.project).toBe(lab.rid);
    // The new workflow opens in the editor: the test ends once it is open, not while the page is still changing.
    expect(
      await screen.findByRole("heading", { level: 1, name: "Untitled workflow" }, { timeout: 5000 })
    ).toBeVisible();
  });

  it("hold the chats the user starts while working in one, and what those chats make", async () => {
    const lab = addProject(db, { name: "Lab" });
    workIn(admin.uid, lab.rid);
    db.agent.startsWorkflow = "High-risk new patients";
    db.agent.answer = () => [{ content: "Started the workflow." }];
    const { user } = renderApp("/", { signedIn: signedInUserFor(admin) });

    await user.type(await screen.findByRole("textbox", { name: "Message the agent" }), "Find the patients{Enter}");

    await waitFor(() => expect(db.conversations[0]?.wid).toBeDefined());
    const [chat] = db.conversations;
    expect(db.resources.find(each => each.id === chat.cid)?.project).toBe(lab.rid);
    // What the chat made goes into the chat's project, as the catalog puts it there.
    expect(db.resources.find(each => each.id === chat.wid)?.project).toBe(lab.rid);
    // The page moves on to the workflow the chat made: the test ends once it is there, not while it is moving.
    expect(
      await screen.findByRole("heading", { level: 1, name: "High-risk new patients" }, { timeout: 5000 })
    ).toBeVisible();
  });

  it("refuse what the user makes in a project they may only view, and make nothing", async () => {
    const lab = addProject(db, { name: "Lab", ownerUid: reader.uid, grants: [{ uid: admin.uid, privilege: "READ" }] });
    workIn(admin.uid, lab.rid);
    const { user } = renderApp("/workflows", { signedIn: signedInUserFor(admin) });

    await user.click(await screen.findByRole("button", { name: "New workflow" }));

    expect(await screen.findByRole("alert")).toHaveTextContent('You need edit access to project "Lab".');
    expect(db.workflows).toEqual([]);
  });

  it("share what is in them with their members, which their lists say came through the project", async () => {
    const lab = addProject(db, { name: "Lab", grants: [{ uid: reader.uid, privilege: "READ" }] });
    addWorkflow(db, { name: "Screening", project: lab.rid });
    addWorkflow(db, { name: "Not in it" });
    renderApp("/workflows", { signedIn: signedInUserFor(reader) });

    expect(await namesIn("Workflows")).toEqual(["Screening"]);
    expect(screen.getByRole("list", { name: "Workflows" })).toHaveTextContent(
      "Shared by texera through the project Lab"
    );
  });

  it("each have a page with their members and what is in them", async () => {
    const lab = addProject(db, {
      name: "Lab",
      description: "Blood sugar screening",
      grants: [{ uid: reader.uid, privilege: "WRITE" }],
    });
    addWorkflow(db, { name: "Screening", project: lab.rid });
    addDataset(db, { name: "glucose", project: lab.rid });
    addWorkflow(db, { name: "Not in it" });
    renderApp(`/projects/${lab.rid}`, { signedIn: signedInUserFor(admin) });

    expect(await screen.findByRole("heading", { level: 1, name: "Lab" })).toBeInTheDocument();
    expect(screen.getByText("Blood sugar screening")).toBeInTheDocument();
    const members = await screen.findByRole("list", { name: "Members" });
    expect(
      within(members)
        .getAllByRole("listitem")
        .map(item => item.textContent)
    ).toEqual([expect.stringContaining("Owner"), expect.stringContaining(reader.email)]);
    expect(within(members).getByRole("combobox", { name: `What ${reader.name} may do` })).toHaveTextContent("Can edit");
    expect((await namesIn("In this project")).sort()).toEqual(["Screening", "glucose"]);
  });

  it("show what is in them as cards too, in the view the browser keeps for every list of resources", async () => {
    const lab = addProject(db, { name: "Lab" });
    addWorkflow(db, { name: "Screening", project: lab.rid });
    const { user, unmount } = renderApp(`/projects/${lab.rid}`, { signedIn: signedInUserFor(admin) });
    expect(await namesIn("In this project")).toEqual(["Screening"]);
    expect(screen.getByRole("radio", { name: "List" })).toBeChecked();

    await user.click(screen.getByRole("radio", { name: "Cards" }));

    expect(screen.getByRole("radio", { name: "Cards" })).toBeChecked();
    expect(await namesIn("In this project")).toEqual(["Screening"]);
    unmount();
    // The page of a kind opens in the view that was chosen here.
    renderApp("/workflows", { signedIn: signedInUserFor(admin) });
    expect(await screen.findByRole("radio", { name: "Cards" })).toBeChecked();
  });

  it("are changed in place on their page: the name and the description", async () => {
    const lab = addProject(db, { name: "Lab" });
    const { user } = renderApp(`/projects/${lab.rid}`, { signedIn: signedInUserFor(admin) });

    await user.click(await screen.findByRole("button", { name: "More actions for Lab" }));
    await user.click(await screen.findByRole("menuitem", { name: "Rename" }));
    const name = await screen.findByRole("textbox", { name: "Name" });
    await user.clear(name);
    await user.type(name, "Clinic");
    await user.type(screen.getByRole("textbox", { name: "Description" }), "Weekly screening");
    await user.click(screen.getByRole("button", { name: "Save" }));

    expect(await screen.findByRole("heading", { level: 1, name: "Clinic" })).toBeInTheDocument();
    expect(db.projects[0]).toMatchObject({ name: "Clinic", description: "Weekly screening" });
  });

  it("take what their owner moves in from its page, and let it go again", async () => {
    const lab = addProject(db, { name: "Lab" });
    const { did } = addDataset(db, { name: "glucose", versions: [{ name: "v1", files: { "a.csv": "x\n1" } }] });
    const { user } = renderApp(`/datasets/${did}`, { signedIn: signedInUserFor(admin) });

    const header = await screen.findByText(/^Owner: texera/);
    await waitFor(() => expect(header).toHaveTextContent("Project: None"));
    await user.click(within(header).getByRole("button", { name: "Move it into another project" }));
    await user.click(await screen.findByRole("menuitemradio", { name: "Lab" }));

    await waitFor(() => expect(db.resources.find(each => each.id === did)?.project).toBe(lab.rid));
    expect(await within(header).findByRole("link", { name: "Lab" })).toHaveAttribute("href", `/projects/${lab.rid}`);

    await user.click(within(header).getByRole("button", { name: "Move it into another project" }));
    await user.click(await screen.findByRole("menuitemradio", { name: "No project" }));
    await waitFor(() => expect(db.resources.find(each => each.id === did)?.project).toBeUndefined());
  });

  it("are not mentioned on the page of what a user owns while they have none", async () => {
    const { did } = addDataset(db, { name: "glucose", versions: [{ name: "v1", files: { "a.csv": "x\n1" } }] });
    renderApp(`/datasets/${did}`, { signedIn: signedInUserFor(admin) });

    const header = await screen.findByText(/^Owner: texera/);
    expect(header).toHaveTextContent(/^Owner: texera · Created/);
    // The page has asked for the user's projects by now.
    await waitFor(() => expect(header).not.toHaveTextContent("Project"));
  });
});
