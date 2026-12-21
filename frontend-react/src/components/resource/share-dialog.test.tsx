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
import { http, HttpResponse } from "msw/http";
import { describe, expect, it } from "vitest";
import { Button } from "@/components/ui/button";
import type { AccessLevel, ResourceKind } from "@/lib/resource";
import { admin, newcomer, reader } from "@/testing/fixtures";
import { db } from "@/testing/mock-api";
import type { MockResource } from "@/testing/mock-api/access";
import { addChat } from "@/testing/mock-api/agent";
import { addDataset } from "@/testing/mock-api/dataset";
import { addWorkflow } from "@/testing/mock-api/workflow";
import { renderWithProviders } from "@/testing/render";
import { server } from "@/testing/server";
import { signedInUserFor } from "@/testing/sign-in";
import { ShareDialog } from "./share-dialog";

// The dialog against the fake catalog, which keeps who every kind of resource is shared with, by the one access rule.

/** Opens the dialog for dataset 12, "iris", from its button, as its owner, the admin, with these grants to others. */
async function openShareDialog(grants: MockResource["grants"] = []) {
  db.resources.push({ type: "dataset", id: 12, ownerUid: admin.uid, isPublic: false, grants });
  const rendered = renderWithProviders(
    <ShareDialog resource={{ kind: "dataset", id: 12, name: "iris", access: "owner" }}>
      <Button>Share</Button>
    </ShareDialog>,
    { signedIn: signedInUserFor(admin) }
  );
  await rendered.user.click(screen.getByRole("button", { name: "Share" }));
  return rendered;
}

/** Shows the dialog of a resource, open, to whoever is signed in. */
function showShareDialog(resource: { kind: ResourceKind; id: number; name: string; access?: AccessLevel }, as = admin) {
  return renderWithProviders(
    <ShareDialog
      resource={{ access: "owner", ...resource }}
      open
    />,
    { signedIn: signedInUserFor(as) }
  );
}

/** The rows of the list "People with access", each as its text. */
function peopleWithAccess() {
  const list = screen.getByRole("list", { name: "People with access" });
  return within(list)
    .getAllByRole("listitem")
    .map(row => row.textContent);
}

async function share(user: UserEvent, email: string, access: "Can view" | "Can edit" = "Can view") {
  // user-event cannot type an empty text.
  if (email) await user.type(screen.getByLabelText("Email"), email);
  await user.click(screen.getByRole("combobox", { name: "Access" }));
  await user.click(await screen.findByRole("option", { name: access }));
  await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Share" }));
}

describe("ShareDialog", () => {
  it("gives the focus back to the button that opened it when it closes", async () => {
    const { user } = await openShareDialog();

    await user.keyboard("{Escape}");

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Share" })).toHaveFocus();
  });

  it("lists the owner and everyone the resource is shared with, by name", async () => {
    await openShareDialog([
      { uid: reader.uid, privilege: "READ" },
      { uid: newcomer.uid, privilege: "WRITE" },
    ]);

    expect(screen.getByRole("dialog", { name: "Share iris" })).toBeInTheDocument();
    await waitFor(() =>
      expect(peopleWithAccess()).toEqual([
        "texera Owner",
        "newcomer@example.com Can edit",
        "reader@example.com Can view",
      ])
    );
  });

  it("shows only the owner when the resource is shared with no one", async () => {
    await openShareDialog();

    await waitFor(() => expect(peopleWithAccess()).toEqual(["texera Owner"]));
    expect(screen.queryByRole("button", { name: /^Remove / })).not.toBeInTheDocument();
  });

  it.each(["Can view", "Can edit"] as const)("shares the resource with the access %j", async access => {
    const { user } = await openShareDialog();

    await share(user, reader.email, access);

    await waitFor(() => expect(peopleWithAccess()).toEqual(["texera Owner", `reader@example.com ${access}`]));
    expect(screen.getByLabelText("Email")).toHaveValue("");
  });

  it("finds the account by its email, then gives it access by its id", async () => {
    const asked: string[] = [];
    server.events.on("request:start", ({ request }) => {
      const { pathname, search } = new URL(request.url);
      if (request.method !== "GET" || pathname.endsWith("/users")) asked.push(`${request.method} ${pathname}${search}`);
    });
    const { user } = await openShareDialog();

    await share(user, reader.email, "Can edit");

    await waitFor(() => expect(peopleWithAccess()).toEqual(["texera Owner", "reader@example.com Can edit"]));
    expect(asked).toEqual([
      `GET /api/v1/users?email=${encodeURIComponent(reader.email)}`,
      `PUT /api/v1/datasets/12/access/${reader.uid}`,
    ]);
    server.events.removeAllListeners();
  });

  it("shares the resource with an email that has a # in it", async () => {
    db.users.push({ uid: 4, name: "lab", email: "lab#3@example.com", password: "lab-password", role: "REGULAR" });
    const { user } = await openShareDialog();

    await share(user, "lab#3@example.com");

    await waitFor(() => expect(peopleWithAccess()).toEqual(["texera Owner", "lab#3@example.com Can view"]));
  });

  it("changes what a person may do when the resource is shared with them again", async () => {
    const { user } = await openShareDialog([{ uid: reader.uid, privilege: "READ" }]);

    await share(user, reader.email, "Can edit");

    await waitFor(() => expect(peopleWithAccess()).toEqual(["texera Owner", "reader@example.com Can edit"]));
  });

  it.each([
    ["is empty", ""],
    ["has no @", "reader"],
    ["has a space", "reader @example.com"],
  ])("asks for an email address when the email %s", async (_, email) => {
    const { user } = await openShareDialog();

    await share(user, email);

    expect(await screen.findByRole("alert")).toHaveTextContent("Enter an email address, such as name@example.com.");
    expect(screen.getByLabelText("Email")).toBeInvalid();
  });

  it("says plainly that no account has an email, and shares with no one", async () => {
    const { user } = await openShareDialog();

    await share(user, "nobody@example.com");

    expect(await screen.findByRole("alert")).toHaveTextContent("No Texera account has the email nobody@example.com.");
    expect(db.resources[0].grants).toEqual([]);
    // What was typed stays, to be corrected.
    expect(screen.getByLabelText("Email")).toHaveValue("nobody@example.com");
  });

  it("shows the server's message when the resource cannot be shared with the person", async () => {
    db.resources.push({
      type: "dataset",
      id: 12,
      ownerUid: reader.uid,
      isPublic: false,
      grants: [{ uid: admin.uid, privilege: "WRITE" }],
    });
    const { user } = showShareDialog({ kind: "dataset", id: 12, name: "iris", access: "edit" });

    // The owner has every access already, which the catalog says in its own words.
    await share(user, reader.email);

    expect(await screen.findByRole("alert")).toHaveTextContent("The owner already has every access to it.");
  });

  it("removes a person", async () => {
    const { user } = await openShareDialog([{ uid: reader.uid, privilege: "READ" }]);

    await user.click(await screen.findByRole("button", { name: "Remove reader@example.com" }));

    await waitFor(() => expect(peopleWithAccess()).toEqual(["texera Owner"]));
    expect(db.resources[0].grants).toEqual([]);
  });

  it("shows the server's message when a person cannot be removed", async () => {
    server.use(
      http.delete("/api/v1/datasets/12/access/:uid", () =>
        HttpResponse.json({ code: "forbidden", message: "You need edit access to the dataset iris." }, { status: 403 })
      )
    );
    const { user } = await openShareDialog([{ uid: reader.uid, privilege: "READ" }]);

    await user.click(await screen.findByRole("button", { name: "Remove reader@example.com" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("You need edit access to the dataset iris.");
    expect(peopleWithAccess()).toEqual(["texera Owner", "reader@example.com Can view"]);
  });

  it.each([
    [
      "fails",
      () => HttpResponse.json({ code: "failed", message: "The request could not be answered." }, { status: 500 }),
      "The request could not be answered.",
    ],
    [
      "sends a list that cannot be read",
      () => HttpResponse.text("[{"),
      "The server sent a response that could not be read.",
    ],
    ["cannot be reached", () => HttpResponse.error(), "Could not reach the server."],
    [
      "answers with no word of why",
      () => new HttpResponse(null, { status: 502 }),
      "The server returned an error (502).",
    ],
  ])("shows an error when the server %s", async (_, response, message) => {
    server.use(http.get("/api/v1/datasets/12/access", response));
    await openShareDialog();

    expect(await screen.findByRole("alert")).toHaveTextContent(message);
    expect(screen.queryByRole("list", { name: "People with access" })).not.toBeInTheDocument();
  });

  it.each([
    ["workflow", "workflows"],
    ["dataset", "datasets"],
    ["model", "models"],
    ["computing-unit", "computing-units"],
    ["conversation", "conversations"],
  ] as const)("shares a %s through the one route every kind has, under %s", async (kind, plural) => {
    const asked: string[] = [];
    server.events.on("request:start", ({ request }) => {
      if (request.method !== "GET") asked.push(`${request.method} ${new URL(request.url).pathname}`);
    });
    db.resources.push({ type: kind, id: 7, ownerUid: admin.uid, isPublic: false, grants: [] });
    const { user } = showShareDialog({ kind, id: 7, name: "Iris classification" });

    await share(user, reader.email, "Can edit");

    await waitFor(() => expect(peopleWithAccess()).toEqual(["texera Owner", "reader@example.com Can edit"]));
    expect(db.resources[0].grants).toEqual([{ uid: reader.uid, privilege: "WRITE" }]);
    await user.click(screen.getByRole("button", { name: "Remove reader@example.com" }));
    await waitFor(() => expect(peopleWithAccess()).toEqual(["texera Owner"]));
    expect(asked).toEqual([
      `PUT /api/v1/${plural}/7/access/${reader.uid}`,
      `DELETE /api/v1/${plural}/7/access/${reader.uid}`,
    ]);
    server.events.removeAllListeners();
  });

  it("opens without a button of its own, for a place that opens it from a menu", async () => {
    db.resources.push({ type: "dataset", id: 12, ownerUid: admin.uid, isPublic: false, grants: [] });
    showShareDialog({ kind: "dataset", id: 12, name: "iris" });

    expect(await screen.findByRole("dialog", { name: "Share iris" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Share", expanded: true })).not.toBeInTheDocument();
  });

  it("says whether a resource is public, for anyone to find and open, and lets its owner change that", async () => {
    const { did } = addDataset(db, { name: "census", isPublic: true });
    const { user } = showShareDialog({ kind: "dataset", id: did, name: "census" });

    const visibility = await screen.findByRole("checkbox", { name: "Public" });
    expect(visibility).toBeChecked();
    await user.click(visibility);

    await waitFor(() => expect(db.resources[0].isPublic).toBe(false));
    await waitFor(() => expect(screen.getByRole("checkbox", { name: "Public" })).not.toBeChecked());
  });

  it("shows someone who is not its owner whether it is public, with nothing to change it by", async () => {
    const { did } = addDataset(db, {
      name: "census",
      ownerUid: reader.uid,
      isPublic: true,
      grants: [{ uid: admin.uid, privilege: "WRITE" }],
    });
    showShareDialog({ kind: "dataset", id: did, name: "census", access: "edit" });

    const visibility = await screen.findByRole("checkbox", { name: "Public" });
    expect(visibility).toBeChecked();
    expect(visibility).toBeDisabled();
    expect(screen.getByRole("dialog")).toHaveTextContent("Only its owner changes this.");
  });

  it("puts the switch back, and says why, when the server does not make the resource public", async () => {
    const { did } = addDataset(db, { name: "census" });
    server.use(
      http.patch(`/api/v1/datasets/${did}`, () =>
        HttpResponse.json(
          { code: "forbidden", message: "You need to own access to the dataset census." },
          { status: 403 }
        )
      )
    );
    const { user } = showShareDialog({ kind: "dataset", id: did, name: "census" });

    await user.click(await screen.findByRole("checkbox", { name: "Public" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("You need to own access to the dataset census.");
    expect(screen.getByRole("checkbox", { name: "Public" })).not.toBeChecked();
  });

  it.each(["computing-unit", "conversation"] as const)(
    "has no Public switch for a %s, which cannot be public",
    async kind => {
      db.resources.push({ type: kind, id: 5, ownerUid: admin.uid, isPublic: false, grants: [] });
      showShareDialog({ kind, id: 5, name: "Small" });

      await waitFor(() => expect(peopleWithAccess()).toEqual(["texera Owner"]));
      expect(screen.queryByRole("checkbox", { name: "Public" })).not.toBeInTheDocument();
    }
  );

  describe("of a chat", () => {
    it("shares the chat by email, and says what the chat made, which goes to the same people", async () => {
      const chat = addChat(db, { by: admin, title: "How many neurons are there?" });
      const { wid } = addWorkflow(db, { name: "Neuron count", createdIn: chat.id });
      const { user } = showShareDialog({ kind: "conversation", id: chat.id, name: "How many neurons are there?" });

      const dialog = await screen.findByRole("dialog", { name: "Share How many neurons are there?" });
      await waitFor(() => expect(dialog).toHaveTextContent("Also shared: the workflow Neuron count."));
      expect(within(dialog).getByRole("link", { name: "Neuron count" })).toHaveAttribute("href", `/workflows/${wid}`);
      expect(dialog).toHaveTextContent(
        "What a chat makes goes to everyone the chat is shared with, and is taken back with it."
      );

      await share(user, reader.email, "Can edit");

      await waitFor(() => expect(peopleWithAccess()).toEqual(["texera Owner", "reader@example.com Can edit"]));
      // Nothing was shared but the chat: the workflow has no one of its own, and the reader has it through the chat.
      expect(db.resources.find(each => each.type === "workflow")?.grants).toEqual([]);
      expect(db.resources.find(each => each.type === "conversation")?.grants).toEqual([
        { uid: reader.uid, privilege: "WRITE" },
      ]);
    });

    it("names everything the chat made, each by its kind, and what the app has no page for without a link", async () => {
      const chat = addChat(db, { by: admin, title: "Screening" });
      addWorkflow(db, { name: "High-risk patients", createdIn: chat.id });
      const { did } = addDataset(db, { name: "Screening-cohort" });
      db.resources.find(each => each.id === did)!.createdIn = chat.id;
      db.resources.push({
        type: "execution",
        id: 90,
        ownerUid: admin.uid,
        isPublic: false,
        grants: [],
        createdIn: chat.id,
      });
      showShareDialog({ kind: "conversation", id: chat.id, name: "Screening" });

      const dialog = await screen.findByRole("dialog");
      await waitFor(() =>
        expect(dialog).toHaveTextContent(
          "Also shared: the workflow High-risk patients, the dataset Screening-cohort and the execution execution 90."
        )
      );
      expect(within(dialog).getByRole("link", { name: "Screening-cohort" })).toHaveAttribute(
        "href",
        `/datasets/${did}`
      );
      expect(within(dialog).queryByRole("link", { name: "execution 90" })).not.toBeInTheDocument();
    });

    it("says how sharing a chat works where the chat has made nothing yet", async () => {
      const chat = addChat(db, { by: admin });
      showShareDialog({ kind: "conversation", id: chat.id, name: "New chat" });

      const dialog = await screen.findByRole("dialog");
      await waitFor(() => expect(dialog).toHaveTextContent("What a chat makes goes to everyone"));
      expect(dialog).not.toHaveTextContent("Also shared");
    });
  });

  describe("of something a chat made", () => {
    it("names the chat whose people have it too, with the way to the chat", async () => {
      const chat = addChat(db, { by: admin, title: "How many neurons are there?" });
      const { wid } = addWorkflow(db, { name: "Neuron count", createdIn: chat.id });
      showShareDialog({ kind: "workflow", id: wid, name: "Neuron count" });

      const dialog = await screen.findByRole("dialog", { name: "Share Neuron count" });
      await waitFor(() =>
        expect(dialog).toHaveTextContent(
          "This workflow is also shared with everyone the chat How many neurons are there? is shared with."
        )
      );
      expect(within(dialog).getByRole("link", { name: "How many neurons are there?" })).toHaveAttribute(
        "href",
        `/?chat=${chat.id}`
      );
    });

    it("says nothing of a chat for what no chat made", async () => {
      const { wid } = addWorkflow(db, { name: "By hand" });
      showShareDialog({ kind: "workflow", id: wid, name: "By hand" });

      await waitFor(() => expect(peopleWithAccess()).toEqual(["texera Owner"]));
      expect(screen.getByRole("dialog")).not.toHaveTextContent(/chat/i);
    });

    it("shows it to someone who has it through the chat, who is none of the people it is shared with itself", async () => {
      const chat = addChat(db, {
        by: admin,
        title: "How many neurons are there?",
        grants: [{ uid: reader.uid, privilege: "WRITE" }],
      });
      const { wid } = addWorkflow(db, { name: "Neuron count", createdIn: chat.id });
      showShareDialog({ kind: "workflow", id: wid, name: "Neuron count", access: "edit" }, reader);

      await waitFor(() => expect(peopleWithAccess()).toEqual(["texera Owner"]));
      expect(screen.getByRole("dialog")).toHaveTextContent("is also shared with everyone the chat");
    });
  });
});
