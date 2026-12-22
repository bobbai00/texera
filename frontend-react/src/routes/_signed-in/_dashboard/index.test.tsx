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
import type { ChatStep, Reference, ResourceReference } from "@/features/agent/protocol";
import { admin, reader, type TestUser } from "@/testing/fixtures";
import { db } from "@/testing/mock-api";
import { addChat } from "@/testing/mock-api/agent";
import { addDataset } from "@/testing/mock-api/dataset";
import { addModel } from "@/testing/mock-api/model";
import { addWorkflow } from "@/testing/mock-api/workflow";
import { renderApp } from "@/testing/render";
import { signedInUserFor } from "@/testing/sign-in";

// The start page against the fake services: the catalog keeps the chats, and the agent's answers are scripted, as in
// the Agent panel's tests.

const newPatients: ResourceReference = {
  kind: "dataset",
  id: 2,
  name: "New-patients",
  ownerEmail: "texera",
  description: "154 women the model never saw",
  version: "v1",
  vno: 1,
};

const chatOf = () => screen.findByRole("region", { name: "Agent" });
const box = () => screen.getByRole("textbox", { name: "Message the agent" });

/** A message someone said, as a chat that is there already holds it. */
const said = (by: TestUser, content: string): ChatStep => ({
  id: "s1",
  messageId: "m1",
  role: "user",
  content,
  timestamp: Date.now(),
  isEnd: true,
  author: { uid: by.uid, name: by.name },
});

describe("the start page", () => {
  it("shows the user's datasets, models, workflows and recent chats on four cards over the chat box", async () => {
    addDataset(db, { name: "Past-patients", description: "614 women and whether they got diabetes" });
    addModel(db, { name: "Diabetes-risk", description: "The chance of diabetes within five years" });
    addWorkflow(db, { name: "Screening" });
    const asked = addChat(db, { by: admin, title: "Which patients are at risk?" });

    renderApp("/", { signedIn: signedInUserFor(admin) });

    const chat = await chatOf();
    for (const [card, name] of [
      ["Datasets", "Past-patients"],
      ["Models", "Diabetes-risk"],
      ["Workflows", "Screening"],
      ["Recent chats", "Which patients are at risk?"],
    ]) {
      expect(await within(chat).findByRole("region", { name: card })).toHaveTextContent(name);
    }
    expect(within(chat).getByRole("link", { name: /Which patients are at risk\?/ })).toHaveAttribute(
      "href",
      `/?chat=${asked.id}`
    );
  });

  it("shows on the card of recent chats the one written in last, a chat of someone else's with whose it is", async () => {
    addChat(db, { by: admin, title: "Mine, from last week", startedAt: Date.UTC(2026, 10, 20, 9) });
    const { wid } = addWorkflow(db, { name: "Neuron count", ownerUid: reader.uid });
    const hers = addChat(db, {
      by: reader,
      title: "How many neurons are there?",
      workflowId: wid,
      grants: [{ uid: admin.uid, privilege: "WRITE" }],
      startedAt: Date.UTC(2026, 10, 28, 9),
    });
    // What nobody shared with the user is on no card of theirs.
    addChat(db, { by: reader, title: "Hers alone" });

    renderApp("/", { signedIn: signedInUserFor(admin) });

    const card = await within(await chatOf()).findByRole("region", { name: "Recent chats" });
    const shown = await within(card).findByRole("link", { name: /How many neurons are there\?/ });
    expect(shown).toHaveTextContent("by reader · Nov 28, 2026");
    // A chat that has a workflow opens in that workflow's editor, beside its canvas.
    expect(shown).toHaveAttribute("href", `/workflows/${wid}?chat=${hers.id}`);
    // Two chats are the user's to read: the card says how many.
    expect(within(card).getByText("2", { exact: true })).toBeVisible();
  });

  it("starts a chat with the first message, names it in the address, and shows what the agent recommends as a card", async () => {
    db.agent.answer = () => [
      {
        toolCalls: [{ toolName: "list_resources", toolCallId: "c1", input: { kind: "dataset" } }],
        toolResults: [{ toolCallId: "c1", output: { text: "1 found", resources: [newPatients] } }],
      },
      { content: `You have one dataset of patients:\n\n[New-patients](/datasets/${String(newPatients.id)})` },
    ];
    const { user, router } = renderApp("/", { signedIn: signedInUserFor(admin) });
    await chatOf();

    await user.type(box(), "What data do we have?{Enter}");

    expect(await screen.findByRole("region", { name: "You said" })).toHaveTextContent("What data do we have?");
    expect(await screen.findByRole("article", { name: "Dataset New-patients" })).toBeInTheDocument();
    // The chat is a conversation of the catalog's, the user's own, with no workflow, and its id is in the address.
    const [started] = db.conversations;
    expect(started).toMatchObject({ name: "What data do we have?", modelType: "claude-sonnet-5.5" });
    expect(started.wid).toBeUndefined();
    await waitFor(() => expect(router.state.location.search).toEqual({ chat: started.cid }));
    // The cards of what the user has are gone: the chat is what the page is about now, under its name.
    expect(screen.queryByRole("region", { name: "Datasets" })).not.toBeInTheDocument();
    expect(await within(await chatOf()).findByRole("heading", { name: "What data do we have?" })).toBeVisible();
  });

  it("makes a file brought to the chat a dataset of the user's, which goes with the next message by its version", async () => {
    const asked: Reference[][] = [];
    db.agent.answer = ({ references }) => {
      asked.push(references);
      return [{ content: "It holds one penguin." }];
    };
    const { user } = renderApp("/", { signedIn: signedInUserFor(admin) });
    await chatOf();

    await user.upload(screen.getByLabelText("File to attach"), new File(["species\nAdelie\n"], "penguins.csv"));
    const picked = await screen.findByRole("list", { name: "Picked to go with your message" });
    await waitFor(() => expect(db.datasets).toHaveLength(1));
    const [dataset] = db.datasets;
    expect(await within(picked).findByText(dataset.name)).toBeVisible();
    await user.type(box(), "What is in this file?{Enter}");

    // The agent is told which version of it to read, by its number, as a workflow reads it.
    await waitFor(() => expect(asked).toHaveLength(1));
    expect(asked[0]).toEqual([
      {
        kind: "dataset",
        id: dataset.did,
        name: dataset.name,
        ownerEmail: admin.email,
        description: "Attached to a chat with the agent: penguins.csv",
        version: dataset.versions[0].name,
        vno: 1,
      },
    ]);
  });

  it("moves to the workflow the agent starts, with the chat beside its canvas, and the workflow is made in the chat", async () => {
    db.agent.startsWorkflow = "High-risk new patients";
    db.agent.answer = () => [{ content: "Started the workflow." }];
    const { user, router } = renderApp("/", { signedIn: signedInUserFor(admin) });
    await chatOf();

    await user.type(box(), "Use this model on these patients{Enter}");

    await waitFor(() => expect(db.conversations[0]?.wid).toBeDefined());
    const [started] = db.conversations;
    await waitFor(() => expect(router.state.location.pathname).toBe(`/workflows/${String(started.wid)}`));
    expect(router.state.location.search).toEqual({ chat: started.cid });
    // The chat is the editor's Agent panel now, with its message, and the canvas is the workflow's.
    const panel = await chatOf();
    expect(await within(panel).findByRole("region", { name: "You said" })).toHaveTextContent(
      "Use this model on these patients"
    );
    expect(await screen.findByRole("heading", { name: "High-risk new patients" })).toBeInTheDocument();
    // The editor says where the workflow came from, with the way back to the chat.
    expect(db.resources.find(each => each.id === started.wid)).toMatchObject({ createdIn: started.cid });
    const toolbar = screen.getByRole("toolbar", { name: "Workflow" });
    expect(toolbar).toHaveTextContent("Made in the chat Use this model on these patients");
    expect(within(toolbar).getByRole("link", { name: "Use this model on these patients" })).toHaveAttribute(
      "href",
      `/?chat=${started.cid}`
    );
  });

  it("opens a chat by its address when it is the user's own or shared with them, and nobody else's", async () => {
    const hers = addChat(db, { by: reader, title: "Hers", steps: [said(reader, "Only for me")] });

    renderApp(`/?chat=${hers.id}`, { signedIn: signedInUserFor(admin) });

    // The service says there is no such chat, and closes the socket for good: the page says so, and takes no words.
    expect(await screen.findByRole("alert")).toHaveTextContent("There is no such chat.");
    await waitFor(() => expect(box()).toBeDisabled());
    expect(screen.getByText("Nothing can be said in this chat.")).toBeVisible();
    expect(screen.queryByText("Connecting to the agent…")).not.toBeInTheDocument();
    expect(screen.queryByText("Hers")).not.toBeInTheDocument();
    expect(screen.queryByText("Only for me")).not.toBeInTheDocument();
  });

  it("opens a chat that someone shared with the user, says whose it is, and lets them write in it under their name", async () => {
    const hers = addChat(db, {
      by: reader,
      title: "Screening",
      steps: [said(reader, "Which patients are at risk?")],
      grants: [{ uid: admin.uid, privilege: "WRITE" }],
    });
    const { user } = renderApp(`/?chat=${hers.id}`, { signedIn: signedInUserFor(admin) });

    const chat = await chatOf();
    expect(await within(chat).findByRole("region", { name: "reader said" })).toHaveTextContent(
      "Which patients are at risk?"
    );
    const header = within(chat).getByRole("heading", { name: "Screening" }).parentElement;
    expect(header).toHaveTextContent("by reader");

    await user.type(box(), "And the others?{Enter}");

    expect(await within(chat).findByRole("region", { name: "You said" })).toHaveTextContent("And the others?");
    expect(hers.steps.at(1)).toMatchObject({ content: "And the others?", author: { uid: admin.uid } });
  });

  it("closes the box of a chat that is shared with the user only to read, and offers them nothing to share it by", async () => {
    const hers = addChat(db, {
      by: reader,
      title: "Screening",
      steps: [said(reader, "Which patients are at risk?")],
      grants: [{ uid: admin.uid, privilege: "READ" }],
    });
    renderApp(`/?chat=${hers.id}`, { signedIn: signedInUserFor(admin) });

    const chat = await chatOf();
    expect(await within(chat).findByRole("region", { name: "reader said" })).toBeVisible();
    expect(box()).toBeDisabled();
    expect(within(chat).getByText("You can read this chat but not write in it.")).toBeVisible();
    expect(within(chat).queryByRole("button", { name: "Share this chat" })).not.toBeInTheDocument();
  });

  it("shares the chat from its header, and tells what the chat made, which goes with it", async () => {
    const mine = addChat(db, { by: admin, title: "How many neurons are there?", steps: [said(admin, "How many?")] });
    addWorkflow(db, { name: "Neuron count", createdIn: mine.id });
    const { user } = renderApp(`/?chat=${mine.id}`, { signedIn: signedInUserFor(admin) });

    await user.click(await within(await chatOf()).findByRole("button", { name: "Share this chat" }));
    const dialog = await screen.findByRole("dialog", { name: "Share How many neurons are there?" });
    expect(await within(dialog).findByText(/Also shared: the workflow/)).toHaveTextContent("Neuron count");
    await user.type(within(dialog).getByLabelText("Email"), reader.email);
    await user.click(within(dialog).getByRole("combobox", { name: "Access" }));
    await user.click(await screen.findByRole("option", { name: "Can edit" }));
    await user.click(within(dialog).getByRole("button", { name: "Share" }));

    await waitFor(() =>
      expect(db.resources.find(each => each.id === mine.id)?.grants).toEqual([{ uid: reader.uid, privilege: "WRITE" }])
    );
    // Only the chat was shared: the workflow has no one of its own.
    expect(db.resources.find(each => each.type === "workflow")?.grants).toEqual([]);
  });

  it("moves on to the editor of the chat's workflow when a chat that has one is opened here", async () => {
    const { wid } = addWorkflow(db, { name: "Neuron count" });
    const mine = addChat(db, { by: admin, title: "Counting", workflowId: wid, steps: [said(admin, "How many?")] });

    const { router } = renderApp(`/?chat=${mine.id}`, { signedIn: signedInUserFor(admin) });

    await waitFor(() => expect(router.state.location.pathname).toBe(`/workflows/${wid}`));
    expect(router.state.location.search).toEqual({ chat: mine.id });
    expect(await within(await chatOf()).findByRole("region", { name: "You said" })).toHaveTextContent("How many?");
  });

  it("reads an address that names no chat as the page a new chat starts on", async () => {
    renderApp("/?chat=chat-3-1f2e", { signedIn: signedInUserFor(admin) });

    const chat = await chatOf();
    expect(within(chat).getByRole("heading", { name: /^Good (morning|afternoon|evening), texera$/ })).toBeVisible();
    expect(await within(chat).findByRole("region", { name: "Recent chats" })).toBeVisible();
  });
});
