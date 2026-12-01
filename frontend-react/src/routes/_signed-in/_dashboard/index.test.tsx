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
import type { ResourceReference } from "@/features/agent/protocol";
import { admin, reader } from "@/testing/fixtures";
import { db } from "@/testing/mock-api";
import { addChat } from "@/testing/mock-api/agent";
import { addDataset } from "@/testing/mock-api/dataset";
import { addModel } from "@/testing/mock-api/model";
import { addWorkflow } from "@/testing/mock-api/workflow";
import { renderApp } from "@/testing/render";
import { sessionFor } from "@/testing/session";

// The start page against the fake services: the agent's answers are scripted, as in the Agent panel's tests.

const newPatients: ResourceReference = {
  kind: "dataset",
  id: 2,
  name: "New-patients",
  ownerEmail: "texera",
  description: "154 women the model never saw",
  version: "v1",
  path: "/dataset/texera/New-patients/v1",
};

const chatOf = () => screen.findByRole("region", { name: "Agent" });
const box = () => screen.getByRole("textbox", { name: "Message the agent" });

describe("the start page", () => {
  it("shows the user's datasets, models, workflows and recent chats on four cards over the chat box", async () => {
    addDataset(db, { name: "Past-patients", description: "614 women and whether they got diabetes" });
    addModel(db, { name: "Diabetes-risk", description: "The chance of diabetes within five years" });
    addWorkflow(db, { name: "Screening" });
    addChat(db, { by: admin, title: "Which patients are at risk?" });

    renderApp("/", { session: sessionFor(admin) });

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
      expect.stringMatching(/^\/\?chat=chat-\d+$/)
    );
  });

  it("starts a chat with the first message, names it in the address, and shows the agent's cards", async () => {
    db.agent.answer = () => [
      {
        toolCalls: [{ toolName: "list_resources", toolCallId: "c1", input: { kind: "dataset" } }],
        toolResults: [{ toolCallId: "c1", output: { text: "1 found", resources: [newPatients] } }],
      },
      { content: "You have one dataset of patients." },
    ];
    const { user, router } = renderApp("/", { session: sessionFor(admin) });
    await chatOf();

    await user.type(box(), "What data do we have?{Enter}");

    expect(await screen.findByRole("region", { name: "You said" })).toHaveTextContent("What data do we have?");
    expect(await screen.findByRole("article", { name: "Dataset New-patients" })).toBeInTheDocument();
    const [started] = db.agent.chats;
    expect(started.info.workflowId).toBeUndefined();
    await waitFor(() => expect(router.state.location.search).toEqual({ chat: started.info.id }));
    // The cards of what the user has are gone: the chat is what the page is about now.
    expect(screen.queryByRole("region", { name: "Datasets" })).not.toBeInTheDocument();
  });

  it("moves to the workflow the agent starts, with the chat beside its canvas", async () => {
    db.agent.startsWorkflow = "High-risk new patients";
    db.agent.answer = () => [{ content: "Started the workflow." }];
    const { user, router } = renderApp("/", { session: sessionFor(admin) });
    await chatOf();

    await user.type(box(), "Use this model on these patients{Enter}");

    const [started] = db.agent.chats;
    await waitFor(() => expect(started.info.workflowId).toBeDefined());
    await waitFor(() => expect(router.state.location.pathname).toBe(`/workflows/${String(started.info.workflowId)}`));
    expect(router.state.location.search).toEqual({ chat: started.info.id });
    // The chat is the editor's Agent panel now, with its message, and the canvas is the workflow's.
    const panel = await chatOf();
    expect(await within(panel).findByRole("region", { name: "You said" })).toHaveTextContent(
      "Use this model on these patients"
    );
    expect(await screen.findByRole("heading", { name: "High-risk new patients" })).toBeInTheDocument();
  });

  it("opens a chat of the user's own by its address, and nobody else's", async () => {
    const hers = addChat(db, { by: reader, title: "Hers" });

    renderApp(`/?chat=${hers.info.id}`, { session: sessionFor(admin) });

    // The service says there is no such chat, and closes the socket: the page says so, whichever arrives first.
    expect(await screen.findByText(/^(There is no such chat\.|This chat cannot be opened\.)$/)).toBeInTheDocument();
    expect(screen.queryByText("Hers")).not.toBeInTheDocument();
  });
});
