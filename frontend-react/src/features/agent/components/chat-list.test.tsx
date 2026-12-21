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
import { delay } from "msw";
import { http, HttpResponse } from "msw/http";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChatStep } from "@/features/agent/protocol";
import { admin, newcomer, reader, type TestUser } from "@/testing/fixtures";
import { db } from "@/testing/mock-api";
import { addChat } from "@/testing/mock-api/agent";
import { addSession, addWorkflow } from "@/testing/mock-api/workflow";
import { renderApp } from "@/testing/render";
import { server } from "@/testing/server";
import { signedInUserFor } from "@/testing/sign-in";
import { workflowContent } from "@/testing/workflow";

// The navigation's list of chats, in the whole app, against the fake catalog, which keeps the chats and who each is
// shared with, and the fake Agent Service, which tells a chat that is open.

const nov = (day: number) => Date.UTC(2026, 10, day, 9);

/** A message someone said, as a chat that is there already holds it. */
const said = (by: TestUser, content: string): ChatStep => ({
  id: `s-${content}`,
  messageId: `m-${content}`,
  role: "user",
  content,
  timestamp: Date.now(),
  isEnd: true,
  author: { uid: by.uid, name: by.name },
});

const chatList = () => screen.findByRole("list", { name: "Chats" });

/** The links of the navigation's list of chats, each as what it says and where it leads. */
async function chatLinks() {
  return within(await chatList())
    .getAllByRole("link")
    .map(link => [link.textContent, link.getAttribute("href")]);
}

const menuOf = (name: string) => screen.findByRole("button", { name: `More actions for ${name}` });

afterEach(() => {
  vi.useRealTimers();
});

describe("the navigation's list of chats", () => {
  it("lists the user's own chats and those shared with them under New chat, the one written in last first", async () => {
    const mine = addChat(db, { by: admin, title: "Which patients are at risk?", startedAt: nov(20) });
    const { wid } = addWorkflow(db, { name: "Neuron count" });
    const building = addChat(db, { by: admin, title: "Count the neurons", workflowId: wid, startedAt: nov(25) });
    const hers = addChat(db, {
      by: reader,
      title: "Screening",
      grants: [{ uid: admin.uid, privilege: "READ" }],
      startedAt: nov(28),
    });
    // What nobody shared with the user is not theirs to see.
    addChat(db, { by: reader, title: "Hers alone", startedAt: nov(29) });
    // The oldest chat was written in last.
    db.conversations.find(each => each.cid === mine.id)!.lastMessageTime = nov(30);

    renderApp("/datasets", { signedIn: signedInUserFor(admin) });

    await waitFor(async () =>
      expect(await chatLinks()).toEqual([
        ["New chat", "/"],
        ["Which patients are at risk?", `/?chat=${mine.id}`],
        // A chat of someone else's says whose it is.
        ["Screening by reader", `/?chat=${hers.id}`],
        // A chat that has a workflow opens in that workflow's editor.
        ["Count the neurons", `/workflows/${wid}?chat=${building.id}`],
      ])
    );
  });

  it("opens a chat started in a session on the session's page, not in the editor of its draft", async () => {
    const { wid } = addSession(db, { name: "Who is at risk" });
    const started = addChat(db, { by: admin, title: "Who is at risk, and why", workflowId: wid });

    renderApp("/datasets", { signedIn: signedInUserFor(admin) });

    await waitFor(async () =>
      expect(await chatLinks()).toContainEqual(["Who is at risk, and why", `/sessions/${wid}?chat=${started.id}`])
    );
  });

  it("opens a chat without a workflow on the start page, and marks it as the one that is open", async () => {
    const mine = addChat(db, {
      by: admin,
      title: "Which patients are at risk?",
      steps: [said(admin, "Who is at risk?")],
    });
    addChat(db, { by: admin, title: "Another" });
    const { user, router } = renderApp("/datasets", { signedIn: signedInUserFor(admin) });

    await user.click(await within(await chatList()).findByRole("link", { name: "Which patients are at risk?" }));

    await waitFor(() => expect(router.state.location.search).toEqual({ chat: mine.id }));
    expect(router.state.location.pathname).toBe("/");
    expect(await screen.findByRole("region", { name: "You said" })).toHaveTextContent("Who is at risk?");
    const list = await chatList();
    await waitFor(() =>
      expect(within(list).getByRole("link", { name: "Which patients are at risk?" })).toHaveAttribute(
        "aria-current",
        "page"
      )
    );
    // No other chat is, nor the page a new chat starts on.
    expect(within(list).getByRole("link", { name: "Another" })).not.toHaveAttribute("aria-current");
    expect(within(list).getByRole("link", { name: "New chat" })).not.toHaveAttribute("aria-current");
  });

  it("opens a chat that has a workflow in the workflow's editor, with the chat beside the canvas", async () => {
    const { wid } = addWorkflow(db, { name: "Neuron count", content: workflowContent([]) });
    const building = addChat(db, {
      by: admin,
      title: "Count the neurons",
      workflowId: wid,
      steps: [said(admin, "How many neurons are there?")],
    });
    const { user, router } = renderApp("/datasets", { signedIn: signedInUserFor(admin) });

    await user.click(await within(await chatList()).findByRole("link", { name: "Count the neurons" }));

    await waitFor(() => expect(router.state.location.pathname).toBe(`/workflows/${wid}`));
    expect(router.state.location.search).toEqual({ chat: building.id });
    const panel = await screen.findByRole("region", { name: "Agent" });
    expect(await within(panel).findByRole("region", { name: "You said" })).toHaveTextContent(
      "How many neurons are there?"
    );
  });

  it("starts a new chat from New chat, and lists it as soon as its first message names it", async () => {
    const earlier = addChat(db, {
      by: admin,
      title: "Earlier",
      steps: [said(admin, "From before")],
      startedAt: nov(20),
    });
    const { user, router } = renderApp(`/?chat=${earlier.id}`, { signedIn: signedInUserFor(admin) });
    await screen.findByText("From before");

    await user.click(within(await chatList()).getByRole("link", { name: "New chat" }));
    await waitFor(() => expect(router.state.location.search).toEqual({}));
    expect(within(await chatList()).getByRole("link", { name: "New chat" })).toHaveAttribute("aria-current", "page");
    await user.type(await screen.findByRole("textbox", { name: "Message the agent" }), "What data do we have?{Enter}");

    await waitFor(async () =>
      expect((await chatLinks()).map(([name]) => name)).toEqual(["New chat", "What data do we have?", "Earlier"])
    );
    const started = db.conversations.find(each => each.name === "What data do we have?")!;
    expect(within(await chatList()).getByRole("link", { name: "What data do we have?" })).toHaveAttribute(
      "href",
      `/?chat=${started.cid}`
    );
  });

  it("offers of a chat what the user may do with it: all of it for their own, less for one shared with them", async () => {
    addChat(db, { by: admin, title: "Mine" });
    addChat(db, { by: reader, title: "To edit", grants: [{ uid: admin.uid, privilege: "WRITE" }] });
    addChat(db, { by: reader, title: "To read", grants: [{ uid: admin.uid, privilege: "READ" }] });
    const { user } = renderApp("/datasets", { signedIn: signedInUserFor(admin) });

    const itemsOf = async (name: string) => {
      await user.click(await menuOf(name));
      const items = within(await screen.findByRole("menu")).getAllByRole("menuitem");
      const names = items.map(item => item.textContent);
      await user.keyboard("{Escape}");
      return names;
    };

    expect(await itemsOf("Mine")).toEqual(["Rename", "Share", "Delete"]);
    // Only its owner deletes a chat.
    expect(await itemsOf("To edit")).toEqual(["Rename", "Share"]);
    // Someone who only reads a chat changes nothing of it.
    expect(within(await chatList()).getByRole("link", { name: /To read/ })).toBeVisible();
    expect(screen.queryByRole("button", { name: "More actions for To read" })).not.toBeInTheDocument();
  });

  it("renames a chat in its row, and the chat that is open says its new name", async () => {
    const mine = addChat(db, { by: admin, title: "Which patients are at risk?", steps: [said(admin, "Who?")] });
    const { user } = renderApp(`/?chat=${mine.id}`, { signedIn: signedInUserFor(admin) });
    const open = await screen.findByRole("region", { name: "Agent" });
    expect(await within(open).findByRole("heading", { name: "Which patients are at risk?" })).toBeVisible();

    await user.click(await menuOf("Which patients are at risk?"));
    await user.click(await screen.findByRole("menuitem", { name: "Rename" }));
    const name = await screen.findByRole("textbox", { name: "Name of the chat Which patients are at risk?" });
    // The name is there to type over, with the keyboard in it.
    expect(name).toHaveValue("Which patients are at risk?");
    await waitFor(() => expect(name).toHaveFocus());
    await user.keyboard("Screening{Enter}");

    await waitFor(async () => expect(await chatLinks()).toContainEqual(["Screening", `/?chat=${mine.id}`]));
    expect(db.conversations[0].name).toBe("Screening");
    expect(await within(open).findByRole("heading", { name: "Screening" })).toBeVisible();
    expect(screen.queryByRole("textbox", { name: /^Name of the chat/ })).not.toBeInTheDocument();
  });

  it("keeps a chat's new name when its socket goes on to tell the chat under the name it had", async () => {
    const mine = addChat(db, { by: admin, title: "Which patients are at risk?", steps: [said(admin, "Who?")] });
    db.agent.stepMs = 300;
    db.agent.answer = () => [{ content: "Thinking" }, { content: "These three." }];
    const { user, queryClient } = renderApp(`/?chat=${mine.id}`, { signedIn: signedInUserFor(admin) });
    const open = await screen.findByRole("region", { name: "Agent" });
    await within(open).findByText("Who?");

    // While the agent answers, the chat is renamed. The service asked the catalog for the chat when the message
    // came, and tells it under that name until it asks again.
    await user.type(within(open).getByRole("textbox", { name: "Message the agent" }), "And who else?{Enter}");
    await within(open).findByRole("button", { name: "Stop the agent" });
    await user.click(await menuOf("Which patients are at risk?"));
    await user.click(await screen.findByRole("menuitem", { name: "Rename" }));
    await waitFor(() => expect(screen.getByRole("textbox", { name: /^Name of the chat/ })).toHaveFocus());
    await user.keyboard("Screening{Enter}");
    await waitFor(async () => expect(await chatLinks()).toContainEqual(["Screening", `/?chat=${mine.id}`]));
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    // From here on the catalog is slow to list the chats: what the lists are told meanwhile shows for a while.
    let listings = 0;
    server.use(
      http.get("/api/v1/conversations", async () => {
        listings += 1;
        await delay(400);
      })
    );

    // The answer ends, and the chat is told again as the service has it: the name stays what it was made, at once,
    // and the lists are not read again for a name that is no news.
    expect(await within(open).findByText("These three.")).toBeVisible();
    await within(open).findByRole("button", { name: "Send" });
    expect(mine.kept?.title).toBe("Which patients are at risk?");
    expect(await chatLinks()).toContainEqual(["Screening", `/?chat=${mine.id}`]);
    expect(within(open).getByRole("heading", { name: "Screening" })).toBeVisible();
    expect(listings).toBe(0);

    // At the next message the service asks the catalog again, and tells the chat under its new name.
    db.agent.stepMs = 0;
    await user.type(within(open).getByRole("textbox", { name: "Message the agent" }), "Thanks{Enter}");
    await waitFor(() => expect(mine.kept?.title).toBe("Screening"));
    expect(await chatLinks()).toContainEqual(["Screening", `/?chat=${mine.id}`]);
  });

  it("gives a chat the name that was typed when the box is left, and leaves it as it was on Escape", async () => {
    addChat(db, { by: admin, title: "First" });
    const { user } = renderApp("/datasets", { signedIn: signedInUserFor(admin) });

    await user.click(await menuOf("First"));
    await user.click(await screen.findByRole("menuitem", { name: "Rename" }));
    await waitFor(() => expect(screen.getByRole("textbox", { name: "Name of the chat First" })).toHaveFocus());
    // The whole name is selected, so what is typed takes its place.
    await user.keyboard("A draft{Escape}");

    expect(await within(await chatList()).findByRole("link", { name: "First" })).toBeVisible();
    expect(db.conversations[0].name).toBe("First");

    await user.click(await menuOf("First"));
    await user.click(await screen.findByRole("menuitem", { name: "Rename" }));
    await waitFor(() => expect(screen.getByRole("textbox", { name: "Name of the chat First" })).toHaveFocus());
    await user.keyboard("First draft");
    await user.click(screen.getByRole("heading", { name: "Datasets" }));

    expect(await within(await chatList()).findByRole("link", { name: "First draft" })).toBeVisible();
    expect(db.conversations[0].name).toBe("First draft");
  });

  it("says why a name was not given, and keeps what was typed to change it", async () => {
    addChat(db, { by: admin, title: "First" });
    server.use(
      http.patch("/api/v1/conversations/:rid", () =>
        HttpResponse.json(
          { code: "forbidden", message: "You need edit access to the conversation First." },
          { status: 403 }
        )
      )
    );
    const { user } = renderApp("/datasets", { signedIn: signedInUserFor(admin) });

    await user.click(await menuOf("First"));
    await user.click(await screen.findByRole("menuitem", { name: "Rename" }));
    const name = await screen.findByRole("textbox", { name: "Name of the chat First" });
    await waitFor(() => expect(name).toHaveFocus());
    await user.keyboard("First again{Enter}");

    expect(await within(await chatList()).findByRole("alert")).toHaveTextContent(
      "You need edit access to the conversation First."
    );
    expect(name).toHaveValue("First again");
    expect(name).toBeInvalid();
  });

  it("deletes a chat of the user's own, leaves the page it was open on, and keeps what the chat made", async () => {
    const mine = addChat(db, { by: admin, title: "Count the neurons", steps: [said(admin, "How many?")] });
    addChat(db, { by: admin, title: "Another", startedAt: nov(20) });
    const made = addWorkflow(db, { name: "Neuron count", createdIn: mine.id });
    // The workflow is no chat's own here, so the chat stays where it was started.
    const { user, router } = renderApp(`/?chat=${mine.id}`, { signedIn: signedInUserFor(admin) });
    await screen.findByText("How many?");

    await user.click(await menuOf("Count the neurons"));
    await user.click(await screen.findByRole("menuitem", { name: "Delete" }));
    const dialog = await screen.findByRole("dialog", { name: "Delete Count the neurons?" });
    expect(dialog).toHaveTextContent(
      "Its messages are deleted too. What it made, such as a workflow, stays, but is no longer shared through this chat."
    );
    await user.click(within(dialog).getByRole("button", { name: "Delete" }));

    await waitFor(async () => expect((await chatLinks()).map(([name]) => name)).toEqual(["New chat", "Another"]));
    await waitFor(() => expect(router.state.location.search).toEqual({}));
    expect(router.state.location.pathname).toBe("/");
    expect(db.conversations.map(each => each.name)).toEqual(["Another"]);
    expect(db.workflows.map(each => each.wid)).toEqual([made.wid]);
    expect(db.resources.find(each => each.id === made.wid)).not.toHaveProperty("createdIn");
  });

  it("stays on the page when a chat that is not the open one is deleted", async () => {
    const open = addChat(db, { by: admin, title: "Open", steps: [said(admin, "Still here")] });
    addChat(db, { by: admin, title: "Other", startedAt: nov(20) });
    const { user, router } = renderApp(`/?chat=${open.id}`, { signedIn: signedInUserFor(admin) });
    await screen.findByText("Still here");

    await user.click(await menuOf("Other"));
    await user.click(await screen.findByRole("menuitem", { name: "Delete" }));
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Delete" }));

    await waitFor(async () => expect((await chatLinks()).map(([name]) => name)).toEqual(["New chat", "Open"]));
    expect(router.state.location.search).toEqual({ chat: open.id });
    expect(screen.getByText("Still here")).toBeVisible();
  });

  it("shares a chat from its row, by the dialog every resource is shared with", async () => {
    const mine = addChat(db, { by: admin, title: "Count the neurons" });
    addWorkflow(db, { name: "Neuron count", createdIn: mine.id });
    const { user } = renderApp("/datasets", { signedIn: signedInUserFor(admin) });

    await user.click(await menuOf("Count the neurons"));
    await user.click(await screen.findByRole("menuitem", { name: "Share" }));
    const dialog = await screen.findByRole("dialog", { name: "Share Count the neurons" });
    expect(await within(dialog).findByRole("link", { name: "Neuron count" })).toBeVisible();
    await user.type(within(dialog).getByLabelText("Email"), reader.email);
    await user.click(within(dialog).getByRole("button", { name: "Share" }));

    await waitFor(() =>
      expect(db.resources.find(each => each.id === mine.id)?.grants).toEqual([{ uid: reader.uid, privilege: "READ" }])
    );
  });

  it("lists a chat that someone shares with the user while the page is open, a while later", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const hers = addChat(db, { by: reader, title: "Screening" });
    renderApp("/datasets", { signedIn: signedInUserFor(admin) });
    await waitFor(async () => expect(await chatLinks()).toEqual([["New chat", "/"]]));

    db.resources.find(each => each.id === hers.id)!.grants = [{ uid: admin.uid, privilege: "WRITE" }];
    vi.advanceTimersByTime(30_000);

    await waitFor(async () => expect(await chatLinks()).toContainEqual(["Screening by reader", `/?chat=${hers.id}`]));
  });

  it("lists twenty chats, and more of them when asked", async () => {
    for (let number = 1; number <= 23; number++) {
      addChat(db, { by: admin, title: `Chat ${String(number).padStart(2, "0")}`, startedAt: nov(1) + number });
    }
    const { user } = renderApp("/datasets", { signedIn: signedInUserFor(admin) });

    await waitFor(async () => expect(await chatLinks()).toHaveLength(21));
    expect((await chatLinks()).at(1)?.[0]).toBe("Chat 23");
    await user.click(within(await chatList()).getByRole("button", { name: "Show more" }));

    await waitFor(async () => expect(await chatLinks()).toHaveLength(24));
    expect((await chatLinks()).at(-1)?.[0]).toBe("Chat 01");
    expect(within(await chatList()).queryByRole("button", { name: "Show more" })).not.toBeInTheDocument();
  });

  it("says why the chats cannot be listed, under New chat, and keeps the rest of the navigation", async () => {
    server.use(
      http.get("/api/v1/conversations", () =>
        HttpResponse.json({ code: "failed", message: "The request could not be answered." }, { status: 500 })
      )
    );
    renderApp("/datasets", { signedIn: signedInUserFor(admin) });

    const list = await chatList();
    expect(await within(list).findByRole("alert")).toHaveTextContent("The request could not be answered.");
    expect(within(list).getByRole("link", { name: "New chat" })).toBeVisible();
    expect(screen.getByRole("link", { name: "Workflows" })).toBeVisible();
  });

  it("has no chats for someone who is not signed in, or where a user's own work is switched off", async () => {
    addChat(db, { by: admin, title: "Mine" });

    // A page that anyone may open: a guest has the public workflows there.
    const signedOut = renderApp("/workflows");
    expect(await screen.findByRole("list", { name: "Public" })).toBeVisible();
    expect(screen.queryByRole("list", { name: "Chats" })).not.toBeInTheDocument();
    signedOut.unmount();

    db.settings.your_work_enabled = "false";
    renderApp("/workflows", { signedIn: signedInUserFor(admin) });
    expect(await screen.findByRole("list", { name: "Public" })).toBeVisible();
    expect(screen.queryByRole("list", { name: "Chats" })).not.toBeInTheDocument();
  });

  it("has no chats for an account that is not active yet, which the catalog lists nothing for", async () => {
    renderApp("/workflows", { signedIn: signedInUserFor(newcomer) });

    // It reads as a guest does, and has no work of its own.
    expect(await screen.findByRole("list", { name: "Public" })).toBeVisible();
    expect(screen.queryByRole("list", { name: "Your work" })).not.toBeInTheDocument();
    expect(screen.queryByRole("list", { name: "Chats" })).not.toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("lists the user's chats beside a page that anyone may open too, once they are signed in", async () => {
    const mine = addChat(db, { by: admin, title: "Mine" });

    renderApp("/workflows", { signedIn: signedInUserFor(admin) });

    await waitFor(async () => expect(await chatLinks()).toContainEqual(["Mine", `/?chat=${mine.id}`]));
  });
});
