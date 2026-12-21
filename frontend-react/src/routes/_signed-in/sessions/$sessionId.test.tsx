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
import { describe, expect, it, onTestFinished } from "vitest";
import { WorkflowDocument } from "@/lib/workflow/document";
import { WorkflowRoom } from "@/lib/workflow/room";
import { admin, reader } from "@/testing/fixtures";
import { db } from "@/testing/mock-api";
import { addSession } from "@/testing/mock-api/workflow";
import { renderApp } from "@/testing/render";
import { signedInUserFor } from "@/testing/sign-in";
import { link, operator, workflowContent } from "@/testing/workflow";

/** The penguins of one version of a dataset, the heavier ones, and the first five of those: scan -> filter -> limit. */
const penguins = workflowContent(
  [
    {
      ...operator("CSVFileScan", "scan", { fileName: "/dataset/texera/penguins/v1/penguins.csv" }),
      customDisplayName: "Load penguins",
    },
    {
      ...operator("Filter", "filter", { predicates: [{ attribute: "mass", condition: ">", value: "3600" }] }),
      customDisplayName: "Heavier ones",
    },
  ],
  [link("scan", "filter")]
);

/** Opens a session's page, once its room has let the user in and its graph is drawn. */
async function openSession(sid: number, signedIn = signedInUserFor(admin)) {
  const rendered = renderApp(`/sessions/${sid}`, { signedIn });
  await screen.findByRole("heading", { level: 1, name: "Heavy penguins" }, { timeout: 5000 });
  await screen.findByLabelText("Resource graph");
  return rendered;
}

/** Someone else who has the session open, in a browser of their own. They leave when the test ends. */
async function joiner(sid: number, name: string) {
  const document = new WorkflowDocument();
  const room = new WorkflowRoom(document, sid, name);
  onTestFinished(() => room.leave());
  room.enter();
  await waitFor(() => expect(room.state().entry).toBe("entered"));
  return { document, room };
}

describe("a session's page", () => {
  it("opens on the session's graph, with what it reads and what is made of it listed beside it", async () => {
    const { wid } = addSession(db, { name: "Heavy penguins", content: penguins });
    await openSession(wid);

    const listed = screen.getByRole("region", { name: "On this session" });
    const read = await within(listed).findByRole("region", { name: "Resources" });
    expect(within(read).getByRole("button", { name: /penguins/ })).toHaveTextContent("Dataset · v1");
    const made = within(listed).getByRole("region", { name: "Results" });
    expect(
      within(made)
        .getAllByRole("listitem")
        .map(item => item.textContent)
    ).toEqual([expect.stringContaining("Load penguins"), expect.stringContaining("Heavier ones")]);
    // The chat comes beside the graph, in a panel of its own.
    expect(screen.getByRole("region", { name: "Chat" })).toHaveTextContent("The chat with the agent");
  });

  it("folds the list and the chat, which stay folded when the page is opened again", async () => {
    const { wid } = addSession(db, { name: "Heavy penguins", content: penguins });
    const { user, unmount } = await openSession(wid);

    await user.click(screen.getByRole("button", { name: "Minimize On this session" }));
    await user.click(screen.getByRole("button", { name: "Minimize Chat" }));
    expect(screen.queryByRole("region", { name: "On this session" })).not.toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Chat" })).not.toBeInTheDocument();

    unmount();
    await openSession(wid);
    expect(screen.queryByRole("region", { name: "On this session" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "On this session" }));
    expect(await screen.findByRole("region", { name: "On this session" })).toBeVisible();
    expect(screen.queryByRole("region", { name: "Chat" })).not.toBeInTheDocument();
  });

  it("shows who is in the session, and each sees the graph change as another changes it", async () => {
    const { wid } = addSession(db, { name: "Heavy penguins", content: penguins });
    await openSession(wid);
    const grace = await joiner(wid, "Grace");

    const people = await screen.findByRole("list", { name: "In this session" });
    await waitFor(() =>
      expect(
        within(people)
          .getAllByRole("listitem")
          .map(item => item.textContent)
      ).toEqual([expect.stringContaining("texera (you)"), expect.stringContaining("Grace")])
    );
    grace.document.add({
      operators: [{ ...operator("Limit", "limit", { limit: 5 }), customDisplayName: "First five" }],
    });
    grace.document.link(link("filter", "limit"));
    const made = within(screen.getByRole("region", { name: "On this session" })).getByRole("region", {
      name: "Results",
    });
    await waitFor(() => expect(made).toHaveTextContent("First five"));

    grace.room.leave();
    await waitFor(() => expect(within(people).getAllByRole("listitem")).toHaveLength(1));
  });

  it("is renamed in place by whoever may edit it", async () => {
    const { wid } = addSession(db, { name: "Heavy penguins", content: penguins });
    const { user } = await openSession(wid);

    await user.click(screen.getByRole("button", { name: "More actions for Heavy penguins" }));
    await user.click(await screen.findByRole("menuitem", { name: "Rename" }));
    const name = await screen.findByRole("textbox", { name: "Name" });
    await user.clear(name);
    await user.type(name, "Penguins by mass{Enter}");

    expect(await screen.findByRole("heading", { level: 1, name: "Penguins by mass" })).toBeVisible();
    expect(db.workflows.find(each => each.wid === wid)?.name).toBe("Penguins by mass");
  });

  it("is shown to someone it is shared with to view, who changes nothing", async () => {
    const { wid } = addSession(db, {
      name: "Heavy penguins",
      content: penguins,
      grants: [{ uid: reader.uid, privilege: "READ" }],
    });
    await openSession(wid, signedInUserFor(reader));

    expect(screen.getByRole("status")).toHaveTextContent("View only");
    expect(screen.queryByRole("button", { name: "More actions for Heavy penguins" })).not.toBeInTheDocument();
  });

  it("is not found by someone it is not shared with", async () => {
    const { wid } = addSession(db, { name: "Heavy penguins", content: penguins });
    renderApp(`/sessions/${wid}`, { signedIn: signedInUserFor(reader) });

    expect(await screen.findByText(`No resource ${wid}.`)).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Heavy penguins" })).not.toBeInTheDocument();
  });
});
