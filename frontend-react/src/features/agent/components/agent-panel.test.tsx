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
import { delay, http, HttpResponse } from "msw";
import { describe, expect, it, vi } from "vitest";
import { FloatingArea } from "@/components/floating/floating-area";
import { admin, reader, type TestUser } from "@/testing/fixtures";
import { db } from "@/testing/mock-api";
import { addChat, type AnswerStep } from "@/testing/mock-api/agent";
import { addWorkflow } from "@/testing/mock-api/workflow";
import { renderWithProviders } from "@/testing/render";
import { server } from "@/testing/server";
import { sessionFor } from "@/testing/session";
import { workflowContent } from "@/testing/workflow";
import type { ResourceReference } from "../protocol";
import { AgentPanel } from "./agent-panel";

// The panel is tested against the fake Agent Service, which tells a chat's steps as the real one does: what the
// agent answers is scripted by each test.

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

/** An answer that found resources, then says something about them. */
const finds = (resources: ResourceReference[], words: string): AnswerStep[] => [
  {
    toolCalls: [{ toolName: "list_resources", toolCallId: "c1", input: { kind: resources[0].kind } }],
    toolResults: [{ toolCallId: "c1", output: { text: `${resources.length} found`, resources } }],
  },
  { content: words },
];

function open(
  user: TestUser = admin,
  onUnit?: (unit: number) => void,
  attach?: (file: File) => Promise<ResourceReference>,
  chatOf?: (workflowId: number) => string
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
    { session: sessionFor(user) }
  );
  return { ...view, wid, panel: () => screen.getByRole("region", { name: "Agent" }) };
}

const box = () => screen.getByRole("textbox", { name: "Message the agent" });

describe("AgentPanel", () => {
  it("starts a chat with the first message, in the model that is chosen, and shows the agent's answer", async () => {
    const { user, wid } = open();
    expect(await screen.findByText("Ask the agent about this workflow")).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("combobox", { name: "Model" })).toHaveTextContent("claude-sonnet-5.5"));

    await user.type(box(), "What is in this workflow?{Enter}");

    const answer = await screen.findByRole("region", { name: "Texera Agent answered" });
    expect(await within(answer).findByText("Done.")).toBeInTheDocument();
    expect(
      within(screen.getByRole("region", { name: "You said" })).getByText("What is in this workflow?")
    ).toBeVisible();
    expect(box()).toHaveValue("");
    expect(db.agent.chats).toHaveLength(1);
    expect(db.agent.chats[0].info).toMatchObject({ workflowId: wid, modelType: "claude-sonnet-5.5" });
  });

  it("keeps a message written before the page knows the models or the chats, and says it where it belongs", async () => {
    // The services take their time: the user writes before either has answered.
    server.use(
      http.get("/api/models", async () => {
        await delay(150);
        return HttpResponse.json({ data: [{ id: "slow-model" }] });
      })
    );
    const first = open();
    await first.user.type(box(), "Quick question{Enter}");

    expect(await screen.findByRole("region", { name: "You said" })).toHaveTextContent("Quick question");
    expect(db.agent.chats.map(chat => chat.info.modelType)).toEqual(["slow-model"]);
    first.unmount();

    // A teammate started a chat that the page has not heard of yet: the message goes there, and no new chat is made.
    const { wid } = addWorkflow(db, { name: "Theirs", content: workflowContent([]) });
    const theirs = addChat(db, { workflowId: wid, by: admin, title: "Earlier" });
    server.use(
      http.get("/api/agents/chats", async () => {
        await delay(150);
        return HttpResponse.json({ chats: [theirs.info] });
      })
    );
    const second = renderWithProviders(
      <FloatingArea
        className="h-200 w-300"
        panels={
          <AgentPanel
            workflowId={wid}
            userId={admin.uid}
          />
        }>
        <div />
      </FloatingArea>,
      { session: sessionFor(admin) }
    );
    await second.user.type(box(), "Following up{Enter}");

    expect(await screen.findByRole("region", { name: "You said" })).toHaveTextContent("Following up");
    expect(db.agent.chats.filter(chat => chat.info.workflowId === wid)).toHaveLength(1);
    expect(theirs.steps.at(0)).toMatchObject({ content: "Following up" });
  });

  it("shows what the agent found as cards, and sends what is picked from them with the next message", async () => {
    const asked: ResourceReference[][] = [];
    db.agent.answer = ({ references }) => {
      asked.push(references);
      return finds([onset, cohort], "Onset-risk fits the Screening-cohort.");
    };
    const { user } = open();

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
    const asked: ResourceReference[][] = [];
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
    const { user } = open(admin, undefined, attach);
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

  it("offers no file to bring where the page gives it no way to keep one", async () => {
    open();

    expect(await screen.findByRole("textbox", { name: "Message the agent" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "Attach a file" })).not.toBeInTheDocument();
  });

  it("folds what the agent did into one line once it has answered, which opens again", async () => {
    db.agent.answer = () => finds([onset], "One model.");
    const { user } = open();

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
    // The question comes a moment after the message is shown, so that what each brings into view can be told apart.
    db.agent.stepMs = 100;
    const shown = vi.spyOn(Element.prototype, "scrollIntoView");
    const { user } = open();

    await user.type(box(), "Build it{Enter}");
    await screen.findByRole("region", { name: "You said" });
    shown.mockClear();
    const question = await screen.findByRole("group", { name: "The agent asks" });
    expect(within(question).getByText("Where should this run?")).toBeVisible();
    // The question is what the reader has to answer: the chat brings it into view.
    expect(shown).toHaveBeenCalled();
    shown.mockRestore();
    await user.click(within(question).getByRole("button", { name: /A new Small unit/ }));

    expect(await screen.findByText("Running it there.")).toBeInTheDocument();
    expect(said).toEqual(["Build it", "A new Small unit"]);
    // A question that was answered shows what was picked, and takes no other answer.
    const answered = screen.getByRole("group", { name: "The agent asks" });
    expect(within(answered).getByRole("button", { name: /A new Small unit/ })).toHaveAttribute("aria-pressed", "true");
    expect(within(answered).getByRole("button", { name: /Local unit/ })).toBeDisabled();
  });

  it("opens the workflow's newest chat, with what others said in it, and names who said what", async () => {
    const { wid } = addWorkflow(db, {
      name: "Shared",
      content: workflowContent([]),
      grants: [{ uid: reader.uid, privilege: "WRITE" }],
    });
    addChat(db, {
      workflowId: wid,
      by: admin,
      title: "Which model fits?",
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
    const { user } = renderWithProviders(
      <FloatingArea
        className="h-200 w-300"
        panels={
          <AgentPanel
            workflowId={wid}
            userId={reader.uid}
          />
        }>
        <div />
      </FloatingArea>,
      { session: sessionFor(reader) }
    );

    expect(await screen.findByRole("region", { name: `${admin.name} said` })).toHaveTextContent("Which model fits?");
    expect(screen.getByText("The onset-risk model.")).toBeVisible();

    await user.type(box(), "Thanks{Enter}");

    expect(await screen.findByRole("region", { name: "You said" })).toHaveTextContent("Thanks");
    expect(db.agent.chats).toHaveLength(1);
    expect(db.agent.chats[0].steps.at(-2)).toMatchObject({ content: "Thanks", author: { uid: reader.uid } });
  });

  it("opens the chat the page was opened with, as one that moved here from the start page, before the newest", async () => {
    let moved = "";
    open(admin, undefined, undefined, wid => {
      addChat(db, { workflowId: wid, by: admin, title: "Newer", steps: [] });
      moved = addChat(db, {
        workflowId: wid,
        by: admin,
        title: "From the start page",
        steps: [
          {
            id: "s1",
            messageId: "m1",
            role: "user",
            content: "Use this model on these patients",
            timestamp: Date.now(),
            isEnd: true,
            author: { uid: admin.uid, name: admin.name },
          },
        ],
      }).info.id;
      db.agent.chats.reverse();
      return moved;
    });

    expect(await screen.findByRole("region", { name: "You said" })).toHaveTextContent(
      "Use this model on these patients"
    );
    expect(moved).not.toBe("");
  });

  it("opens the workflow's own chat in place of another workflow's that the page was opened with", async () => {
    const { wid: elsewhere } = addWorkflow(db, { name: "Elsewhere", content: workflowContent([]) });
    open(admin, undefined, undefined, wid => {
      addChat(db, {
        workflowId: wid,
        by: admin,
        title: "This one's",
        steps: [
          {
            id: "s2",
            messageId: "m2",
            role: "user",
            content: "Hello here",
            timestamp: Date.now(),
            isEnd: true,
            author: { uid: admin.uid, name: admin.name },
          },
        ],
      });
      return addChat(db, { workflowId: elsewhere, by: admin, title: "Elsewhere's" }).info.id;
    });

    expect(await screen.findByRole("region", { name: "You said" })).toHaveTextContent("Hello here");
  });

  it("lets the answer be stopped while the agent works, and says whose message it is answering", async () => {
    db.agent.stepMs = 150;
    db.agent.answer = () => [{ content: "One" }, { content: "Two" }, { content: "Three" }];
    const { user } = open();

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
    const { user } = open(admin, onUnit);

    await user.type(box(), "Run it{Enter}");
    await waitFor(() => expect(onUnit).toHaveBeenCalledWith(4));

    await user.click(screen.getByRole("button", { name: "New chat" }));
    expect(screen.getByText("Ask the agent about this workflow")).toBeVisible();
    await user.type(box(), "Another question{Enter}");
    await waitFor(() => expect(db.agent.chats).toHaveLength(2));
    // With more than one chat, the panel offers them by what each began with.
    expect(await screen.findByRole("combobox", { name: "Chat" })).toHaveTextContent("Another question");
  });
});
