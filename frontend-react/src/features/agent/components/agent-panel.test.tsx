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

import { act, screen, waitFor, within } from "@testing-library/react";
import { delay, http, HttpResponse } from "msw";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { FloatingArea } from "@/components/floating/floating-area";
import { admin, reader, type TestUser } from "@/testing/fixtures";
import { db } from "@/testing/mock-api";
import { addChat, type AnswerStep, cutOff, readOnly } from "@/testing/mock-api/agent";
import { addSession, addWorkflow } from "@/testing/mock-api/workflow";
import { renderWithProviders } from "@/testing/render";
import { server } from "@/testing/server";
import { signedInUserFor } from "@/testing/sign-in";
import { workflowContent } from "@/testing/workflow";
import { chatListsKey } from "../api";
import {
  type ChatStep,
  type OperatorReference,
  type Reference,
  resourceLink,
  type ResourceReference,
} from "../protocol";
import { AgentPanel } from "./agent-panel";

// The panel is tested against the fake catalog, which keeps the chats and who each is shared with, and the fake Agent
// Service, which tells a chat's steps as the real one does: what the agent answers is scripted by each test.

const onset: ResourceReference = {
  kind: "model",
  id: 1,
  name: "Onset-risk",
  ownerEmail: "texera",
  description: "Who develops diabetes within five years",
  framework: "sklearn",
  format: "joblib",
  version: "v1 - fitted",
  path: "/model/texera/Onset-risk/v1 - fitted",
};
const cohort: ResourceReference = {
  kind: "dataset",
  id: 2,
  name: "Screening-cohort",
  ownerEmail: "texera",
  description: "154 women screened at a clinic",
  version: "v1",
  path: "/dataset/texera/Screening-cohort/v1",
};

/** An answer's line that is a link to a resource and nothing more: where the chat draws the resource's card. */
const linkTo = (resource: ResourceReference) => `[${resource.name}](${resourceLink(resource.kind, resource.id)})`;

/** An answer that found resources, then says something about them, and recommends those it links to. */
const finds = (resources: ResourceReference[], words: string, recommended: ResourceReference[] = []): AnswerStep[] => [
  {
    toolCalls: [{ toolName: "list_resources", toolCallId: "c1", input: { kind: resources[0].kind } }],
    toolResults: [{ toolCallId: "c1", output: { text: `${resources.length} found`, resources } }],
  },
  { content: [words, "", ...recommended.map(linkTo)].join("\n").trim() },
];

/**
 * Opens the panel beside a new workflow, once the page knows the project the user works in, as the page's route has
 * it before the page shows.
 */
async function open(
  user: TestUser = admin,
  onUnit?: (unit: number) => void,
  attach?: (file: File) => Promise<ResourceReference>,
  chatOf?: (workflowId: number) => number | undefined
) {
  const { wid } = addWorkflow(db, {
    name: "Screening",
    content: workflowContent([]),
    grants: [{ uid: reader.uid, privilege: "WRITE" }],
  });
  const chatId = chatOf?.(wid);
  const view = renderWithProviders(
    <FloatingArea
      className="h-200 w-300"
      panels={
        <AgentPanel
          workflowId={wid}
          userId={user.uid}
          chatId={chatId}
          onUnit={onUnit}
          attach={attach}
        />
      }>
      <div />
    </FloatingArea>,
    { signedIn: signedInUserFor(user) }
  );
  await screen.findByRole("region", { name: "Agent" });
  return { ...view, wid, panel: () => screen.getByRole("region", { name: "Agent" }) };
}

const box = () => screen.getByRole("textbox", { name: "Message the agent" });

/** The operator "Calculate densities" of a workflow, as a message is about it. */
const densitiesIn = (workflowId: number): OperatorReference => ({
  kind: "operator",
  workflowId,
  operatorId: "op6",
  name: "Calculate densities",
  operatorType: "PythonUDFV2",
});

/**
 * The panel as the editor's page has it: the page keeps the operator the user asks about, which goes with the next
 * message, and is told which operator to show when a message's is clicked. `ask` asks about an operator, as the
 * canvas's menu does. `before` is given the workflow before the panel opens, to start a chat about it.
 */
async function openAsking(onShowOperator = vi.fn(), before?: (workflowId: number) => void) {
  const { wid } = addWorkflow(db, { name: "Densities", content: workflowContent([]) });
  before?.(wid);
  let ask: (operator: OperatorReference) => void = () => {};
  function Page() {
    const [about, setAbout] = useState<OperatorReference>();
    ask = setAbout;
    return (
      <AgentPanel
        workflowId={wid}
        userId={admin.uid}
        about={about}
        onAbout={setAbout}
        onShowOperator={onShowOperator}
      />
    );
  }
  const view = renderWithProviders(
    <FloatingArea
      className="h-200 w-300"
      panels={<Page />}>
      <div />
    </FloatingArea>,
    { signedIn: signedInUserFor(admin) }
  );
  await screen.findByRole("region", { name: "Agent" });
  const densities = (workflowId = wid) => densitiesIn(workflowId);
  return { ...view, wid, densities, ask: (operator: OperatorReference) => act(() => ask(operator)) };
}

/** Shows the panel of a workflow that is there already, to one of its people, once the page knows their project. */
async function openPanel(workflowId: number, user: TestUser, kind?: "workflow" | "session") {
  const view = renderWithProviders(
    <FloatingArea
      className="h-200 w-300"
      panels={
        <AgentPanel
          workflowId={workflowId}
          {...(kind && { kind })}
          userId={user.uid}
        />
      }>
      <div />
    </FloatingArea>,
    { signedIn: signedInUserFor(user) }
  );
  await screen.findByRole("region", { name: "Agent" });
  return view;
}

/** Says something in a chat as someone would from a browser of their own, over a socket of theirs, which it returns. */
async function sayAs(user: TestUser, chatId: number, content: string): Promise<WebSocket> {
  const url = new URL(`/api/agents/chats/${chatId}/socket`, window.location.href);
  url.protocol = "ws:";
  url.searchParams.set("access-token", signedInUserFor(user).token);
  const socket = new WebSocket(url);
  // The service hears a socket once it has told it the chat.
  await new Promise(resolve => socket.addEventListener("message", resolve, { once: true }));
  socket.send(JSON.stringify({ type: "prompt", content }));
  return socket;
}

/** A message someone said, as a chat that is there already holds it. */
const said = (by: TestUser, content: string, id = "s1"): ChatStep => ({
  id,
  messageId: `m-${id}`,
  role: "user",
  content,
  timestamp: Date.now(),
  isEnd: true,
  author: { uid: by.uid, name: by.name },
});

describe("AgentPanel", () => {
  it("starts a chat with the first message, in the model that is chosen, and shows the agent's answer", async () => {
    const { user, wid } = await open();
    expect(await screen.findByText("Ask the agent about this workflow")).toBeInTheDocument();
    // The box says the model a new chat is started with: the first the deployment offers, until another is chosen.
    expect(await screen.findByRole("button", { name: "Model: claude-sonnet-5.5" })).toBeVisible();

    await user.type(box(), "What is in this workflow?{Enter}");

    const answer = await screen.findByRole("region", { name: "Texera Agent answered" });
    expect(await within(answer).findByText("Done.")).toBeInTheDocument();
    expect(
      within(screen.getByRole("region", { name: "You said" })).getByText("What is in this workflow?")
    ).toBeVisible();
    expect(box()).toHaveValue("");
    // The chat is a conversation of the catalog's, about the workflow, its starter's own, named by its first message.
    expect(db.conversations).toHaveLength(1);
    expect(db.conversations[0]).toMatchObject({
      wid,
      modelType: "claude-sonnet-5.5",
      name: "What is in this workflow?",
      messageCount: 1,
    });
    expect(db.resources.find(each => each.type === "conversation")).toMatchObject({ ownerUid: admin.uid, grants: [] });
    // A chat that is there thinks with the model it was started with: the box says it, and offers no other.
    expect(screen.queryByRole("button", { name: /^Model:/ })).not.toBeInTheDocument();
    expect(screen.getByTitle("The model this chat's agent thinks with")).toHaveTextContent("claude-sonnet-5.5");
  });

  it("starts a chat in the model that is chosen in the box", async () => {
    const { user } = await open();

    await user.click(await screen.findByRole("button", { name: "Model: claude-sonnet-5.5" }));
    await user.click(await screen.findByRole("menuitemradio", { name: "claude-haiku-4.5" }));
    expect(screen.getByRole("button", { name: "Model: claude-haiku-4.5" })).toBeVisible();
    await user.type(box(), "What is in this workflow?{Enter}");

    expect(await screen.findByText("Done.")).toBeInTheDocument();
    expect(db.conversations[0]).toMatchObject({ modelType: "claude-haiku-4.5" });
    expect(screen.getByTitle("The model this chat's agent thinks with")).toHaveTextContent("claude-haiku-4.5");
  });

  it("keeps a message written before the page knows the models or the chats, and says it where it belongs", async () => {
    // The services take their time: the user writes before either has answered.
    server.use(
      http.get("/api/models", async () => {
        await delay(150);
        return HttpResponse.json({ data: [{ id: "slow-model" }] });
      })
    );
    const first = await open();
    await first.user.type(box(), "Quick question{Enter}");

    expect(await screen.findByRole("region", { name: "You said" })).toHaveTextContent("Quick question");
    expect(db.conversations.map(chat => chat.modelType)).toEqual(["slow-model"]);
    first.unmount();

    // A teammate shared a chat to write in that the page has not heard of yet: the message goes there, and no new
    // chat is made.
    const { wid } = addWorkflow(db, { name: "Theirs", content: workflowContent([]) });
    const theirs = addChat(db, {
      workflowId: wid,
      by: reader,
      title: "Earlier",
      grants: [{ uid: admin.uid, privilege: "WRITE" }],
    });
    // The catalog takes its time, and then answers as it does.
    server.use(http.get("/api/v1/conversations", () => delay(150).then(() => undefined)));
    const second = await openPanel(wid, admin);
    await second.user.type(box(), "Following up{Enter}");

    expect(await screen.findByRole("region", { name: "You said" })).toHaveTextContent("Following up");
    expect(db.conversations.filter(chat => chat.wid === wid)).toHaveLength(1);
    expect(theirs.steps.at(0)).toMatchObject({ content: "Following up" });
  });

  it("starts a chat of the user's own for a message written before the page knows of a chat they may only read", async () => {
    const { wid } = addWorkflow(db, { name: "Theirs", content: workflowContent([]) });
    const theirs = addChat(db, {
      workflowId: wid,
      by: reader,
      title: "Earlier",
      grants: [{ uid: admin.uid, privilege: "READ" }],
    });
    server.use(http.get("/api/v1/conversations", () => delay(150).then(() => undefined)));
    const { user } = await openPanel(wid, admin);

    await user.type(box(), "My own question{Enter}");

    expect(await screen.findByRole("region", { name: "You said" })).toHaveTextContent("My own question");
    expect(theirs.steps).toEqual([]);
    expect(db.conversations.filter(chat => chat.wid === wid).map(chat => chat.name)).toEqual([
      "Earlier",
      "My own question",
    ]);
  });

  it("draws a card of each resource the answer links to, and sends what is picked from them with the next message", async () => {
    const asked: Reference[][] = [];
    db.agent.answer = ({ references }) => {
      asked.push(references);
      return finds([onset, cohort], "This model fits this cohort:", [onset, cohort]);
    };
    const { user } = await open();

    await user.type(box(), "Which model fits which data?{Enter}");
    const card = await screen.findByRole("article", { name: "Model Onset-risk" });
    expect(within(card).getByText("Who develops diabetes within five years")).toBeVisible();
    expect(within(card).getByText(/sklearn, joblib/)).toBeVisible();

    await user.click(within(card).getByRole("button", { name: "Add Onset-risk to your message" }));
    await user.click(screen.getByRole("button", { name: "Add Screening-cohort to your message" }));
    const picked = screen.getByRole("list", { name: "Picked to go with your message" });
    expect(
      within(picked)
        .getAllByRole("listitem")
        .map(item => item.textContent)
    ).toEqual(["ModelOnset-risk", "DatasetScreening-cohort"]);
    // A pick is let go of from the box, as from its card.
    await user.click(within(picked).getByRole("button", { name: "Take Screening-cohort out of your message" }));
    expect(screen.getByRole("button", { name: "Add Screening-cohort to your message" })).toHaveAttribute(
      "aria-pressed",
      "false"
    );

    await user.type(box(), "Apply this model{Enter}");

    await waitFor(() => expect(asked).toHaveLength(2));
    expect(asked[1]).toEqual([onset]);
    // The message that was sent says what went with it, and nothing is picked any more.
    const sent = screen.getAllByRole("region", { name: "You said" })[1];
    expect(
      within(within(sent).getByRole("list", { name: "Picked to go with this message" })).getByText("Onset-risk")
    ).toBeVisible();
    expect(screen.queryByRole("list", { name: "Picked to go with your message" })).not.toBeInTheDocument();
  });

  it("takes a file, which goes with the next message once the agent can read it, and says why when it cannot", async () => {
    const asked: Reference[][] = [];
    db.agent.answer = ({ references }) => {
      asked.push(references);
      return [{ content: "It holds 154 women." }];
    };
    let brought: (reference: ResourceReference) => void = () => {};
    const attach = vi.fn(
      (file: File) =>
        new Promise<ResourceReference>((resolve, reject) => {
          if (file.name === "huge.bin") reject(new Error("The file is larger than a dataset takes."));
          brought = resolve;
        })
    );
    const { user } = await open(admin, undefined, attach);
    const file = new File(["a,b\n1,2\n"], "cohort.csv", { type: "text/csv" });

    await user.upload(screen.getByLabelText("File to attach"), file);

    // While the file is on its way nothing is sent: the message waits for what goes with it.
    expect(await screen.findByText("Bringing cohort.csv…")).toBeVisible();
    await user.type(box(), "What is in this data?");
    expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
    brought({ ...cohort, name: "cohort-ab12cd" });
    expect(
      await within(await screen.findByRole("list", { name: "Picked to go with your message" })).findByText(
        "cohort-ab12cd"
      )
    ).toBeVisible();

    await user.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(asked).toEqual([[{ ...cohort, name: "cohort-ab12cd" }]]));
    expect(attach).toHaveBeenCalledWith(file);

    await user.upload(screen.getByLabelText("File to attach"), new File(["x"], "huge.bin"));
    expect(await screen.findByText("The file is larger than a dataset takes.")).toBeVisible();
  });

  it("puts an operator asked about in the box, with the keyboard, and sends it with the message as the service reads it", async () => {
    const asked: Reference[][] = [];
    db.agent.answer = ({ references }) => {
      asked.push(references);
      return [{ content: "Both sides together have 12.4 cells per cubic millimetre." }];
    };
    const onShowOperator = vi.fn();
    const { user, ask, densities } = await openAsking(onShowOperator);
    await screen.findByRole("region", { name: "Agent" });

    ask(densities());

    const picked = await screen.findByRole("list", { name: "Picked to go with your message" });
    expect(within(picked).getByText("About: Calculate densities")).toBeVisible();
    await waitFor(() => expect(box()).toHaveFocus());
    await user.keyboard("Also give the density of both sides together.{Enter}");

    await waitFor(() => expect(asked).toHaveLength(1));
    expect(asked[0]).toEqual([
      {
        kind: "operator",
        workflowId: densities().workflowId,
        operatorId: "op6",
        name: "Calculate densities",
        operatorType: "PythonUDFV2",
      },
    ]);
    expect(screen.queryByRole("list", { name: "Picked to go with your message" })).not.toBeInTheDocument();
    // The message that was sent says what it was about, which shows the operator on the canvas.
    const sent = await screen.findByRole("region", { name: "You said" });
    await user.click(within(sent).getByRole("button", { name: "About: Calculate densities" }));
    expect(onShowOperator).toHaveBeenCalledExactlyOnceWith("op6");
  });

  it("takes an operator that was asked about out of the message, which then goes without it", async () => {
    const asked: Reference[][] = [];
    db.agent.answer = ({ references }) => {
      asked.push(references);
      return [{ content: "Done." }];
    };
    const { user, ask, densities } = await openAsking();
    await screen.findByRole("region", { name: "Agent" });
    ask(densities());

    await user.click(await screen.findByRole("button", { name: "Take Calculate densities out of your message" }));
    await user.type(box(), "What is the workflow for?{Enter}");

    await waitFor(() => expect(asked).toEqual([[]]));
    expect(screen.queryByRole("button", { name: /^About:/ })).not.toBeInTheDocument();
  });

  it("asks about one operator at a time: another one asked about takes its place in the box", async () => {
    const { ask, densities } = await openAsking();
    await screen.findByRole("region", { name: "Agent" });

    ask(densities());
    ask({ ...densities(), operatorId: "op7", name: "Count by region" });

    const picked = await screen.findByRole("list", { name: "Picked to go with your message" });
    await waitFor(() =>
      expect(
        within(picked)
          .getAllByRole("listitem")
          .map(item => item.textContent)
      ).toEqual(["About: Count by region"])
    );
  });

  it("shows on the canvas only an operator of this workflow that a message is about", async () => {
    const onShowOperator = vi.fn();
    const { user } = await openAsking(onShowOperator, wid => {
      const chat = addChat(db, { workflowId: wid, by: admin });
      chat.steps = [
        { ...said(admin, "Why so few?", "s1"), references: [densitiesIn(wid + 100)] },
        { ...said(admin, "And here?", "s2"), references: [densitiesIn(wid)] },
      ];
    });

    const [elsewhere, here] = await screen.findAllByRole("button", { name: "About: Calculate densities" });
    await user.click(elsewhere);
    await user.click(here);

    expect(onShowOperator).toHaveBeenCalledExactlyOnceWith("op6");
  });

  it("shows as a card an external resource the agent added, which opens its page", async () => {
    db.agent.answer = () => [
      {
        toolCalls: [
          {
            toolName: "add_external_resource",
            toolCallId: "c1",
            input: { url: "https://github.com/brainglobe/brainglobe-utils" },
          },
        ],
        toolResults: [
          {
            toolCallId: "c1",
            output: JSON.stringify({
              rid: 21,
              kind: "external-resource",
              name: "brainglobe-utils",
              description: "Shared general purpose tools for the BrainGlobe project",
              url: "https://github.com/brainglobe/brainglobe-utils",
              revision: "9f3b2c1d8e7a6b5c4d3e2f1a0b9c8d7e6f5a4b3c",
              fileCount: 87,
            }),
          },
        ],
      },
      { content: "I added the repository:\n\n[brainglobe-utils](/external-resources/21)" },
    ];
    const { user } = await open();

    await user.type(await screen.findByRole("textbox", { name: "Message the agent" }), "Use brainglobe-utils{Enter}");

    const card = await screen.findByRole("article", { name: "External resource brainglobe-utils" });
    expect(within(card).getByRole("link", { name: "brainglobe-utils" })).toHaveAttribute(
      "href",
      "/external-resources/21"
    );
    expect(card).toHaveTextContent("Shared general purpose tools for the BrainGlobe project");
    expect(card).toHaveTextContent("github.com/brainglobe/brainglobe-utils · 9f3b2c1");
    // It is no dataset or model to pick for the next message.
    expect(within(card).queryByRole("button")).not.toBeInTheDocument();
  });

  it("offers no file to bring where the page gives it no way to keep one", async () => {
    await open();

    expect(await screen.findByRole("textbox", { name: "Message the agent" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "Attach a file" })).not.toBeInTheDocument();
  });

  it("folds what the agent did into one line once it has answered, which opens again", async () => {
    db.agent.answer = () => finds([onset], "One model.");
    const { user } = await open();

    await user.type(box(), "What models are there?{Enter}");

    const steps = await screen.findByRole("button", { name: "1 step" });
    expect(screen.queryByRole("list", { name: "What the agent did" })).not.toBeInTheDocument();
    await user.click(steps);
    expect(
      within(screen.getByRole("list", { name: "What the agent did" })).getByText("Looked for models")
    ).toBeVisible();
  });

  it("asks the agent's question with its choices, and says the one that is picked", async () => {
    const said: string[] = [];
    db.agent.answer = ({ content }) => {
      said.push(content);
      return said.length === 1
        ? [
            {
              toolCalls: [
                {
                  toolName: "ask_user",
                  toolCallId: "c1",
                  input: {
                    question: "Where should this run?",
                    options: [{ label: "Local unit", description: "Running now" }, { label: "A new Small unit" }],
                  },
                },
              ],
            },
          ]
        : [{ content: "Running it there." }];
    };
    const { user } = await open();

    await user.type(box(), "Build it{Enter}");
    const question = await screen.findByRole("group", { name: "The agent asks" });
    expect(within(question).getByText("Where should this run?")).toBeVisible();
    await user.click(within(question).getByRole("button", { name: /A new Small unit/ }));

    expect(await screen.findByText("Running it there.")).toBeInTheDocument();
    expect(said).toEqual(["Build it", "A new Small unit"]);
    // A question that was answered shows what was picked, and takes no other answer.
    const answered = screen.getByRole("group", { name: "The agent asks" });
    expect(within(answered).getByRole("button", { name: /A new Small unit/ })).toHaveAttribute("aria-pressed", "true");
    expect(within(answered).getByRole("button", { name: /Local unit/ })).toBeDisabled();
  });

  it("asks before it goes on in manual mode, takes the pick, and asks nothing more once Auto is chosen", async () => {
    db.agent.asks = {
      question: "Add 2 operators to the workflow?",
      details: ["Add CSV File Scan", "Add Limit"],
      options: [{ label: "Approve" }, { label: "Decline" }],
    };
    db.agent.answer = ({ content }) => [{ content: `Answered: ${content}` }];
    const { user } = await open();
    // The box says the mode the agent works in, and opens to both.
    const mode = () => screen.getByRole("button", { name: /^Mode:/ });
    const asked = () => screen.findByRole("group", { name: "The agent asks before it goes on" });
    // The agent asks first until the person chooses otherwise.
    expect(mode()).toHaveAccessibleName("Mode: Manual");

    await user.type(box(), "Build it{Enter}");
    expect(within(await asked()).getByText("Add 2 operators to the workflow?")).toBeVisible();
    expect(within(await asked()).getByText("Add Limit")).toBeVisible();
    await user.click(within(await asked()).getByRole("button", { name: "Decline" }));

    expect(await screen.findByText("Answered: Build it")).toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "The agent asks before it goes on" })).not.toBeInTheDocument();
    expect(db.agent.chats[0]).toMatchObject({ mode: "manual", picked: 1 });

    // Auto, chosen while the agent waits, takes what the agent would do: the first option.
    await user.type(box(), "And more{Enter}");
    await asked();
    await user.click(mode());
    await user.click(await screen.findByRole("menuitemradio", { name: /^Auto/ }));
    expect(await screen.findByText("Answered: And more")).toBeInTheDocument();
    expect(db.agent.chats[0]).toMatchObject({ mode: "auto", picked: 0 });

    // From then on a message is answered without asking.
    await user.type(box(), "Once more{Enter}");
    expect(await screen.findByText("Answered: Once more")).toBeInTheDocument();
    expect(mode()).toHaveAccessibleName("Mode: Auto");
  });

  it("opens the chat about the workflow that is shared with the user, with what others said in it, and names who said what", async () => {
    const { wid } = addWorkflow(db, {
      name: "Shared",
      content: workflowContent([]),
      grants: [{ uid: reader.uid, privilege: "WRITE" }],
    });
    // Another chat about the workflow is its starter's alone: being on the workflow shows it to no one.
    addChat(db, { workflowId: wid, by: admin, title: "Private notes", steps: [said(admin, "Only for me", "s0")] });
    addChat(db, {
      workflowId: wid,
      by: admin,
      title: "Which model fits?",
      grants: [{ uid: reader.uid, privilege: "WRITE" }],
      steps: [
        {
          id: "s1",
          messageId: "m1",
          role: "user",
          content: "Which model fits?",
          timestamp: 1,
          isEnd: true,
          author: { uid: admin.uid, name: admin.name },
        },
        { id: "s2", messageId: "m1", role: "agent", content: "The onset-risk model.", timestamp: 2, isEnd: true },
      ],
    });
    const { user } = await openPanel(wid, reader);

    expect(await screen.findByRole("region", { name: `${admin.name} said` })).toHaveTextContent("Which model fits?");
    expect(screen.getByText("The onset-risk model.")).toBeVisible();
    expect(screen.queryByText("Only for me")).not.toBeInTheDocument();
    // One chat is theirs to open, so there is none to choose between.
    expect(screen.queryByRole("combobox", { name: "Chat" })).not.toBeInTheDocument();

    await user.type(box(), "Thanks{Enter}");

    expect(await screen.findByRole("region", { name: "You said" })).toHaveTextContent("Thanks");
    expect(db.conversations).toHaveLength(2);
    expect(db.agent.chats.at(-1)?.steps.at(-2)).toMatchObject({ content: "Thanks", author: { uid: reader.uid } });
  });

  it("asks about the session on a session's page, and starts a chat made in the session", async () => {
    const { wid } = addSession(db, { name: "Who is at risk", content: workflowContent([]) });
    const { user } = await openPanel(wid, admin, "session");

    expect(await screen.findByText("Ask the agent about this session")).toBeVisible();
    expect(screen.getByText(/adds operations on them here on the graph/)).toBeVisible();

    await user.type(box(), "Which patients are at risk?{Enter}");

    expect(await screen.findByRole("region", { name: "You said" })).toHaveTextContent("Which patients are at risk?");
    await waitFor(() => expect(db.conversations).toHaveLength(1));
    const chat = db.resources.find(each => each.type === "conversation")!;
    expect(chat.createdIn).toBe(wid);
  });

  it("shows no chat about a workflow to someone the chat is not shared with, though they may open the workflow", async () => {
    const { wid } = addWorkflow(db, {
      name: "Shared",
      content: workflowContent([]),
      grants: [{ uid: reader.uid, privilege: "WRITE" }],
    });
    const theirs = addChat(db, { workflowId: wid, by: admin, title: "Mine", steps: [said(admin, "Only for me")] });
    const { user } = await openPanel(wid, reader);

    expect(await screen.findByText("Ask the agent about this workflow")).toBeVisible();
    expect(screen.queryByText("Only for me")).not.toBeInTheDocument();

    // What they write starts a chat of their own.
    await user.type(box(), "My own question{Enter}");

    expect(await screen.findByRole("region", { name: "You said" })).toHaveTextContent("My own question");
    expect(theirs.steps).toHaveLength(1);
    expect(db.resources.filter(each => each.type === "conversation").map(each => each.ownerUid)).toEqual([
      admin.uid,
      reader.uid,
    ]);
  });

  it("lets someone the chat is shared with only to read watch it, with the box closed and nothing to pick", async () => {
    db.agent.stepMs = 150;
    const { wid } = addWorkflow(db, {
      name: "Shared",
      content: workflowContent([]),
      grants: [{ uid: reader.uid, privilege: "READ" }],
    });
    const chat = addChat(db, {
      workflowId: wid,
      by: admin,
      title: "Which model fits?",
      grants: [{ uid: reader.uid, privilege: "READ" }],
      steps: [
        said(admin, "Which model fits?"),
        {
          id: "s2",
          messageId: "m-s1",
          role: "agent",
          content: `This one:\n\n${linkTo(onset)}`,
          timestamp: 2,
          isEnd: true,
          toolCalls: [{ toolName: "list_resources", toolCallId: "c1", input: { kind: "model" } }],
          toolResults: [{ toolCallId: "c1", output: { text: "1 found", resources: [onset] } }],
        },
      ],
    });
    await openPanel(wid, reader);

    expect(await screen.findByRole("region", { name: `${admin.name} said` })).toHaveTextContent("Which model fits?");
    expect(box()).toBeDisabled();
    expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
    expect(screen.getByRole("status")).toHaveTextContent("You can read this chat but not write in it.");
    // The agent's card shows what it recommends, with nothing to pick it by, and the chat is not theirs to share.
    const card = screen.getByRole("article", { name: "Model Onset-risk" });
    expect(within(card).queryByRole("button")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Share this chat" })).not.toBeInTheDocument();

    // What the owner goes on to say reaches them as it is said. The answer under way is not theirs to stop.
    const owner = await sayAs(admin, chat.id, "And for the other cohort?");
    expect(await screen.findByText("And for the other cohort?")).toBeVisible();
    expect(await screen.findByRole("button", { name: "Stop the agent" })).toBeDisabled();
    expect(screen.getByRole("region", { name: "Agent" })).toHaveTextContent("Working");
    expect(await screen.findByRole("button", { name: "Send" })).toBeDisabled();
    owner.close();
  });

  it("opens the box once the catalog says that someone who only read may write, and closes it when it says no more", async () => {
    const { wid } = addWorkflow(db, {
      name: "Shared",
      content: workflowContent([]),
      grants: [{ uid: reader.uid, privilege: "READ" }],
    });
    const chat = addChat(db, {
      workflowId: wid,
      by: admin,
      title: "Which model fits?",
      grants: [{ uid: reader.uid, privilege: "READ" }],
      steps: [said(admin, "Which model fits?")],
    });
    const shares = db.resources.find(each => each.id === chat.id)!;
    const { user, queryClient } = await openPanel(wid, reader);
    await screen.findByRole("region", { name: `${admin.name} said` });
    expect(box()).toBeDisabled();

    // The owner lets them write. The chat's socket says nothing of it: the workflow's chats, listed again, do.
    shares.grants = [{ uid: reader.uid, privilege: "WRITE" }];
    await queryClient.invalidateQueries({ queryKey: chatListsKey });

    await waitFor(() => expect(box()).toBeEnabled());
    expect(screen.queryByText(readOnly)).not.toBeInTheDocument();
    expect(await screen.findByRole("button", { name: "Share this chat" })).toBeVisible();
    await user.type(box(), "Thanks{Enter}");
    expect(await screen.findByRole("region", { name: "You said" })).toHaveTextContent("Thanks");
    expect(await screen.findByText("Done.")).toBeVisible();
    await screen.findByRole("button", { name: "Send" });

    // The owner takes it back to reading. The service finds out at their next message, refuses it, and tells them.
    shares.grants = [{ uid: reader.uid, privilege: "READ" }];
    await user.type(box(), "And this?{Enter}");

    expect(await screen.findByRole("alert")).toHaveTextContent(readOnly);
    await waitFor(() => expect(box()).toBeDisabled());
    expect(screen.queryByText("And this?")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Share this chat" })).not.toBeInTheDocument();
  });

  it("shows an answer that stopped without an end as cut off, with why, and takes the next message", async () => {
    db.agent.answer = () => finds([onset], "One model.");
    db.agent.stopsWith = "Someone else wrote in this chat while the agent was answering, so the answer stops here.";
    const { user } = await open();

    await user.type(box(), "What models are there?{Enter}");

    const answer = await screen.findByRole("region", { name: "Texera Agent answered" });
    expect(await within(answer).findByText(cutOff)).toBeVisible();
    await waitFor(() => expect(answer).toHaveAttribute("aria-busy", "false"));
    expect(screen.getByRole("alert")).toHaveTextContent("Someone else wrote in this chat");
    // The chat was told anew: what was shown step by step is there once, and the message with it.
    expect(screen.getAllByRole("region", { name: "You said" })).toHaveLength(1);
    expect(screen.getAllByRole("button", { name: "1 step" })).toHaveLength(1);

    db.agent.stopsWith = undefined;
    db.agent.answer = () => [{ content: "Here I am again." }];
    await user.type(box(), "Go on{Enter}");

    expect(await screen.findByText("Here I am again.")).toBeVisible();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("says that the service cannot open the chat while it cannot, and opens it once it can", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ["setTimeout", "clearTimeout"] });
    db.agent.catalogDown = true;
    await open(admin, undefined, undefined, wid => {
      return addChat(db, { workflowId: wid, by: admin, title: "Earlier", steps: [said(admin, "From before")] }).id;
    });

    expect(await screen.findByRole("alert")).toHaveTextContent("The catalog could not be reached.");
    expect(screen.getByText("Connecting to the agent…")).toBeVisible();
    expect(box()).toBeEnabled();

    db.agent.catalogDown = false;
    await vi.advanceTimersByTimeAsync(3_000);

    expect(await screen.findByRole("region", { name: "You said" })).toHaveTextContent("From before");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.queryByText("Connecting to the agent…")).not.toBeInTheDocument();
    vi.useRealTimers();
  });

  it("shares the chat from the panel, by the dialog every resource is shared with", async () => {
    const { user } = await open();
    await user.type(box(), "What is in this workflow?{Enter}");
    await screen.findByRole("region", { name: "Texera Agent answered" });

    await user.click(await screen.findByRole("button", { name: "Share this chat" }));
    const dialog = await screen.findByRole("dialog", { name: "Share What is in this workflow?" });
    await user.type(within(dialog).getByLabelText("Email"), reader.email);
    await user.click(within(dialog).getByRole("button", { name: "Share" }));

    await waitFor(() =>
      expect(db.resources.find(each => each.type === "conversation")?.grants).toEqual([
        { uid: reader.uid, privilege: "READ" },
      ])
    );
    expect(await within(dialog).findByText(reader.email)).toBeVisible();
  });

  it("opens the chat the page was opened with, as one that moved here from the start page, before the newest", async () => {
    let moved = 0;
    await open(admin, undefined, undefined, wid => {
      moved = addChat(db, {
        workflowId: wid,
        by: admin,
        title: "From the start page",
        startedAt: Date.now() - 60_000,
        steps: [said(admin, "Use this model on these patients")],
      }).id;
      addChat(db, { workflowId: wid, by: admin, title: "Newer", steps: [] });
      return moved;
    });

    expect(await screen.findByRole("region", { name: "You said" })).toHaveTextContent(
      "Use this model on these patients"
    );
    // The others are there to choose, the one written in last first.
    const choice = await screen.findByRole("combobox", { name: "Chat" });
    expect(choice).toHaveTextContent("From the start page");
    expect(moved).not.toBe(0);
  });

  it("opens the chat written in last where the page was opened with none, and another when it is chosen", async () => {
    const { user } = await open(admin, undefined, undefined, wid => {
      addChat(db, {
        workflowId: wid,
        by: admin,
        title: "Older",
        startedAt: Date.now() - 60_000,
        steps: [said(admin, "The older one")],
      });
      addChat(db, { workflowId: wid, by: admin, title: "Newer", steps: [said(admin, "The newer one", "s2")] });
      return undefined;
    });

    expect(await screen.findByRole("region", { name: "You said" })).toHaveTextContent("The newer one");
    await user.click(screen.getByRole("combobox", { name: "Chat" }));
    await user.click(await screen.findByRole("option", { name: "Older" }));

    expect(await screen.findByRole("region", { name: "You said" })).toHaveTextContent("The older one");
  });

  it("opens the workflow's own chat in place of another workflow's that the page was opened with", async () => {
    const { wid: elsewhere } = addWorkflow(db, { name: "Elsewhere", content: workflowContent([]) });
    await open(admin, undefined, undefined, wid => {
      addChat(db, { workflowId: wid, by: admin, title: "This one's", steps: [said(admin, "Hello here", "s2")] });
      return addChat(db, { workflowId: elsewhere, by: admin, title: "Elsewhere's" }).id;
    });

    expect(await screen.findByRole("region", { name: "You said" })).toHaveTextContent("Hello here");
  });

  it("says under the answer what the agent is at while it works, beside the button that stops it, until it answers", async () => {
    // Each step takes long enough to be seen before the next.
    db.agent.stepMs = 300;
    db.agent.answer = () => finds([onset], "One model.");
    const { user } = await open();

    await user.type(box(), "What models are there?{Enter}");

    const answer = await screen.findByRole("region", { name: "Texera Agent answered" });
    expect(within(answer).getByRole("status")).toHaveTextContent(/^Thinking$/);
    expect(within(answer).getByText(/^\d+ s$/)).toBeVisible();
    expect(screen.getByRole("button", { name: "Stop the agent" })).toBeEnabled();
    // A step it finished is said among what it did, and the line under the answer says it is at work on the next.
    await waitFor(() =>
      expect(within(answer).getByRole("list", { name: "What the agent did" })).toHaveTextContent("Looked for models")
    );
    expect(within(answer).getByRole("status")).toHaveTextContent(/^Thinking$/);
    expect(screen.getByRole("button", { name: "Stop the agent" })).toBeEnabled();

    expect(await within(answer).findByText("One model.")).toBeVisible();
    expect(within(answer).queryByRole("status")).not.toBeInTheDocument();
    expect(await screen.findByRole("button", { name: "Send" })).toBeInTheDocument();
  });

  it("is maximized over the canvas to read the chat at length, and restored beside it as it was left", async () => {
    const { user } = await open();
    await user.type(box(), "Half a thought");

    await user.click(screen.getByRole("button", { name: "Maximize Agent" }));

    expect(screen.getByRole("button", { name: "Restore Agent" })).toBeVisible();
    // It is the same chat, maximized: what was written in it stays.
    expect(box()).toHaveValue("Half a thought");
    expect(JSON.parse(localStorage.getItem("texera.panel.workflow-agent")!)).toMatchObject({ maximized: true });
    await user.click(box());
    await user.keyboard("{Escape}");
    expect(screen.getByRole("button", { name: "Maximize Agent" })).toBeVisible();
    expect(box()).toHaveValue("Half a thought");

    // Minimized while it is maximized, it is maximized again when it is shown.
    await user.click(screen.getByRole("button", { name: "Maximize Agent" }));
    await user.click(screen.getByRole("button", { name: "Minimize Agent" }));
    await user.click(screen.getByRole("button", { name: "Agent" }));
    expect(await screen.findByRole("button", { name: "Restore Agent" })).toBeVisible();
  });

  it("lets the answer be stopped while the agent works, and says whose message it is answering", async () => {
    db.agent.stepMs = 150;
    db.agent.answer = () => [{ content: "One" }, { content: "Two" }, { content: "Three" }];
    const { user } = await open();

    await user.type(box(), "Count{Enter}");
    const stop = await screen.findByRole("button", { name: "Stop the agent" });
    expect(screen.getByRole("region", { name: "Agent" })).toHaveTextContent("Working");
    await user.click(stop);

    expect(await screen.findByRole("button", { name: "Send" })).toBeInTheDocument();
    expect(screen.queryByText("Three")).not.toBeInTheDocument();
  });

  it("tells the page the computing unit the agent chose, and starts a new chat when asked", async () => {
    db.agent.choosesUnit = 4;
    const onUnit = vi.fn();
    const { user } = await open(admin, onUnit);

    await user.type(box(), "Run it{Enter}");
    await waitFor(() => expect(onUnit).toHaveBeenCalledWith(4));

    await user.click(screen.getByRole("button", { name: "New chat" }));
    expect(screen.getByText("Ask the agent about this workflow")).toBeVisible();
    await user.type(box(), "Another question{Enter}");
    await waitFor(() => expect(db.conversations).toHaveLength(2));
    // With more than one chat, the panel offers them by what each began with.
    expect(await screen.findByRole("combobox", { name: "Chat" })).toHaveTextContent("Another question");
  });
});
