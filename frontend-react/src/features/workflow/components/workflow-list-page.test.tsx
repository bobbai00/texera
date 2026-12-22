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
import { resourceListKey } from "@/components/resource/api";
import { admin, reader } from "@/testing/fixtures";
import { db } from "@/testing/mock-api";
import { addChat } from "@/testing/mock-api/agent";
import { addWorkflow } from "@/testing/mock-api/workflow";
import { renderApp } from "@/testing/render";
import { signedInUserFor } from "@/testing/sign-in";

// What the list does for every kind of resource is tested in components/resource/resource-list-page.test.tsx.
describe("the workflows page", () => {
  it("lists the user's workflows, each opening in the editor", async () => {
    const { wid } = addWorkflow(db, { name: "Iris classification", description: "A decision tree" });

    renderApp("/workflows", { signedIn: signedInUserFor(admin) });

    expect(await screen.findByRole("heading", { level: 1, name: "Workflows" })).toBeInTheDocument();
    const list = await screen.findByRole("list", { name: "Workflows" });
    expect(within(list).getByRole("link", { name: "Iris classification" })).toHaveAttribute(
      "href",
      `/workflows/${wid}`
    );
  });

  it("deletes a workflow that the user owns from its row", async () => {
    addWorkflow(db, { name: "Iris classification" });
    const { user } = renderApp("/workflows", { signedIn: signedInUserFor(admin) });

    await user.click(await screen.findByRole("button", { name: "More actions for Iris classification" }));
    await user.click(await screen.findByRole("menuitem", { name: "Delete" }));
    const dialog = await screen.findByRole("dialog", { name: "Delete Iris classification?" });
    expect(dialog).toHaveTextContent("Its versions and the results of its executions are deleted too.");
    await user.click(within(dialog).getByRole("button", { name: "Delete" }));

    expect(await screen.findByText("No workflows yet")).toBeInTheDocument();
    await waitFor(() => expect(db.workflows).toEqual([]));
  });

  it("offers no delete for a workflow that is only shared with the user, which the server would not delete", async () => {
    addWorkflow(db, { name: "Shared", ownerUid: reader.uid, grants: [{ uid: admin.uid, privilege: "WRITE" }] });
    const { user } = renderApp("/workflows", { signedIn: signedInUserFor(admin) });

    await user.click(await screen.findByRole("button", { name: "More actions for Shared" }));

    const items = within(await screen.findByRole("menu")).getAllByRole("menuitem");
    expect(items.map(item => item.textContent)).toEqual(["Share"]);
  });

  it("shares a workflow by itself, from its row, and the person it is shared with finds it in their list", async () => {
    const { wid } = addWorkflow(db, { name: "Iris classification" });
    const mine = renderApp("/workflows", { signedIn: signedInUserFor(admin) });

    await mine.user.click(await screen.findByRole("button", { name: "More actions for Iris classification" }));
    await mine.user.click(await screen.findByRole("menuitem", { name: "Share" }));
    const dialog = await screen.findByRole("dialog", { name: "Share Iris classification" });
    await mine.user.type(within(dialog).getByLabelText("Email"), reader.email);
    await mine.user.click(within(dialog).getByRole("button", { name: "Share" }));

    await waitFor(() =>
      expect(db.resources.find(resource => resource.type === "workflow")?.grants).toEqual([
        { uid: reader.uid, privilege: "READ" },
      ])
    );
    mine.unmount();

    // In the other person's browser the workflow is among theirs, with no chat to it.
    renderApp("/workflows", { signedIn: signedInUserFor(reader) });
    const list = await screen.findByRole("list", { name: "Workflows" });
    expect(within(list).getByRole("link", { name: "Iris classification" })).toHaveAttribute(
      "href",
      `/workflows/${wid}`
    );
    expect(list).not.toHaveTextContent("through the chat");
  });

  it("lists a workflow that reached the user through a chat, marked with the chat, until the chat is taken back", async () => {
    // The admin's chat made a workflow, and the admin shared the chat with the reader: nothing else.
    const chat = addChat(db, {
      by: admin,
      title: "How many neurons are there?",
      grants: [{ uid: reader.uid, privilege: "WRITE" }],
    });
    const { wid } = addWorkflow(db, { name: "Neuron count", createdIn: chat.id });
    addWorkflow(db, { name: "Not shared" });
    expect(db.resources.find(each => each.id === wid)?.grants).toEqual([]);

    const { user, queryClient } = renderApp("/workflows", { signedIn: signedInUserFor(reader) });

    const list = await screen.findByRole("list", { name: "Workflows" });
    expect(within(list).getAllByRole("listitem")).toHaveLength(1);
    expect(within(list).getByRole("link", { name: "Neuron count" })).toHaveAttribute("href", `/workflows/${wid}`);
    expect(list).toHaveTextContent("Shared by texera through the chat How many neurons are there?");
    expect(within(list).getByRole("link", { name: "How many neurons are there?" })).toHaveAttribute(
      "href",
      `/?chat=${chat.id}`
    );
    // With the chat's level they may change the workflow and share it on, and not delete it.
    await user.click(screen.getByRole("button", { name: "More actions for Neuron count" }));
    expect(
      within(await screen.findByRole("menu"))
        .getAllByRole("menuitem")
        .map(item => item.textContent)
    ).toEqual(["Share"]);
    await user.keyboard("{Escape}");

    // The owner takes the chat back: the workflow goes with it.
    db.resources.find(each => each.id === chat.id)!.grants = [];
    await queryClient.invalidateQueries({ queryKey: resourceListKey("workflow") });

    expect(await screen.findByText("No workflows yet")).toBeInTheDocument();
  });

  it("opens a workflow that reached the user through a chat, and says in the editor which chat", async () => {
    const chat = addChat(db, {
      by: admin,
      title: "How many neurons are there?",
      grants: [{ uid: reader.uid, privilege: "WRITE" }],
    });
    const { wid } = addWorkflow(db, { name: "Neuron count", createdIn: chat.id });
    db.conversations[0].wid = wid;
    const { user, router } = renderApp("/workflows", { signedIn: signedInUserFor(reader) });

    await user.click(await screen.findByRole("link", { name: "Neuron count" }));

    await waitFor(() => expect(router.state.location.pathname).toBe(`/workflows/${wid}`));
    // The editor is loaded on demand and enters the workflow's room first, which can take more than a moment.
    const toolbar = await screen.findByRole("toolbar", { name: "Workflow" }, { timeout: 5000 });
    expect(toolbar).toHaveTextContent("Shared with you through the chat How many neurons are there?");
    // They may change it, as the chat was shared with them to write in.
    expect(within(toolbar).getByRole("status")).not.toHaveTextContent("View only");
    // The chat about the workflow is theirs to read in the editor, since it is shared with them.
    expect(await screen.findByRole("region", { name: "Agent" })).toBeInTheDocument();
  });
});
