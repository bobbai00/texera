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

import { act, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderWithProviders } from "@/testing/render";
import { agentName, type ChatStep, type ResourceReference } from "../protocol";
import { resourcesOf, turnsOf } from "../turns";
import type { ChatSize } from "./chat-size";
import { ChatThread, type ChatThreadProps } from "./chat-thread";

// The thread is drawn from a chat's steps as the service tells them. The clock is the test's: the time since a
// message was sent is counted on it.

const alice = { uid: 1, name: "Alice Liddell" };
const sentAt = Date.UTC(2026, 11, 2, 9, 0, 0);

/** Alice's message, and the steps of the agent's answer to it so far. */
function chat(...answer: Partial<ChatStep>[]): ChatStep[] {
  return [
    {
      id: "s0",
      messageId: "m1",
      role: "user",
      content: "Which regions are dense?",
      timestamp: sentAt,
      isEnd: true,
      author: alice,
    },
    ...answer.map((step, index): ChatStep => ({
      id: `s${index + 1}`,
      messageId: "m1",
      role: "agent",
      content: "",
      timestamp: sentAt + 1000 * (index + 1),
      isEnd: false,
      ...step,
    })),
  ];
}

/** A step of the agent's that is reading a file: it asked for it, and has not been told what is in it yet. */
const readingAFile: Partial<ChatStep> = {
  toolCalls: [
    { toolName: "read_file", toolCallId: "c1", input: { kind: "dataset", rid: 4, vno: 1, file: "analysis.py" } },
  ],
};

/** A step of the agent's that read a file, and was told what is in it. */
const readsAFile: Partial<ChatStep> = {
  ...readingAFile,
  toolResults: [{ toolCallId: "c1", output: "import numpy" }],
};

/** The thread of a chat's steps, among the app's links: what a card of a resource opens is a page of the app. */
function thread(steps: ChatStep[], size?: ChatSize, more: Partial<ChatThreadProps> = {}) {
  return renderWithProviders(
    <ChatThread
      turns={turnsOf(steps, more.replayed !== undefined)}
      resources={resourcesOf(steps)}
      agentName={agentName}
      userId={alice.uid}
      picked={[]}
      size={size}
      {...more}
    />
  );
}

const model = (id: number, name: string): ResourceReference => ({
  kind: "model",
  id,
  name,
  ownerEmail: "alice@example.com",
});

/** A step of the agent's that looked for models, and found these. */
const findsModels = (...resources: ResourceReference[]): Partial<ChatStep> => ({
  toolCalls: [{ toolName: "list_resources", toolCallId: "c9", input: { kind: "model", query: "diabetes" } }],
  toolResults: [{ toolCallId: "c9", output: { text: `${resources.length} models`, resources } }],
});

const answer = () => screen.getByRole("region", { name: `${agentName} answered` });
const pulsing = () => answer().querySelector(".motion-safe\\:animate-pulse");
/** What the opened step lines in an element show, by the word over each part: "Given", "Answered". */
const partsIn = (element: HTMLElement) =>
  within(element)
    .getAllByRole("term")
    .map(term => term.textContent);

describe("ChatThread", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(sentAt + 8_000);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("says under the answer that the agent is thinking before it did anything, and how long since the message", () => {
    thread(chat());

    expect(answer()).toHaveAttribute("aria-busy", "true");
    expect(within(answer()).getByRole("status")).toHaveTextContent(/^Thinking$/);
    expect(within(answer()).getByText("8 s")).toBeVisible();
    // The agent's mark pulses while it works, unless the reader asked for less motion.
    expect(pulsing()).not.toBeNull();
  });

  it("says the step under way while the agent works, and counts the time on by the second, without calling it out", () => {
    thread(chat(readingAFile));
    const status = within(answer()).getByRole("status");
    expect(status).toHaveTextContent(/^Read a file: analysis\.py$/);

    act(() => {
      vi.advanceTimersByTime(1_000);
    });
    expect(within(answer()).getByText("9 s")).toBeVisible();
    act(() => {
      vi.advanceTimersByTime(56_000);
    });
    expect(within(answer()).getByText("1 min 5 s")).toBeVisible();

    // Only the step is said as it changes: the time stands beside it, out of the status, to be read.
    expect(within(answer()).getByRole("status")).toBe(status);
    expect(status).toHaveTextContent(/^Read a file: analysis\.py$/);
    expect(within(answer()).getAllByRole("status")).toHaveLength(1);
  });

  it("says the agent is thinking between two steps, not the step it already finished", () => {
    thread(chat(readsAFile));

    expect(within(answer()).getByRole("status")).toHaveTextContent(/^Thinking$/);
    // The finished step stays where it was said, among what the agent did.
    expect(within(answer()).getByRole("list", { name: "What the agent did" })).toHaveTextContent("Read a file");
  });

  it("counts a message that a clock ahead of this one says was sent later as just sent", () => {
    vi.setSystemTime(sentAt - 3_000);
    thread(chat());

    expect(within(answer()).getByText("0 s")).toBeVisible();
    act(() => {
      vi.advanceTimersByTime(4_000);
    });
    expect(within(answer()).getByText("1 s")).toBeVisible();
  });

  it("says nothing more of the work once the answer is over, and the agent's mark stands still", () => {
    thread(chat(readsAFile, { content: "The cortex is.", isEnd: true }));

    expect(answer()).toHaveAttribute("aria-busy", "false");
    expect(within(answer()).queryByRole("status")).not.toBeInTheDocument();
    expect(within(answer()).queryByText(/\d s$/)).not.toBeInTheDocument();
    expect(pulsing()).toBeNull();
    expect(within(answer()).getByRole("button", { name: "1 step" })).toBeVisible();
  });

  it("is drawn in a panel a step smaller than on a page of its own, in its text and in what is said about it", () => {
    const steps = chat(readsAFile, { content: "The **cortex** is.", isEnd: true });
    const { unmount } = thread(steps);
    expect(screen.getByRole("region", { name: "You said" })).toHaveClass("text-sm");
    expect(answer()).toHaveClass("text-sm");
    expect(within(answer()).getByText("cortex").closest(".prose")).toHaveClass("prose-sm");
    expect(within(answer()).getByRole("button", { name: "1 step" })).toHaveClass("text-xs");
    unmount();

    thread(steps, "page");

    expect(screen.getByRole("region", { name: "You said" })).toHaveClass("text-base");
    expect(answer()).toHaveClass("text-base");
    expect(within(answer()).getByText("cortex").closest(".prose")).toHaveClass("prose-base");
    // What is said about what is said stays a step smaller than it, and no smaller.
    expect(within(answer()).getByRole("button", { name: "1 step" })).toHaveClass("text-sm");
  });

  it("draws a card where the answer links to a resource, and none of what a search found besides", () => {
    thread(
      chat(findsModels(model(1, "Onset-risk"), model(2, "Readmission-risk"), model(3, "Progression")), {
        content: "This one screens for it:\n\n[Onset-risk](/models/1)\n\nShall I try it on your cohort?",
        isEnd: true,
      })
    );

    const recommended = within(answer()).getByRole("list", { name: "What the agent recommends" });
    const card = within(recommended).getByRole("article", { name: "Model Onset-risk" });
    expect(within(card).getByRole("link", { name: "Onset-risk" })).toHaveAttribute("href", "/models/1");
    // The search is one step among what the agent did, and what it found stays there.
    expect(within(answer()).getAllByRole("article")).toHaveLength(1);
    expect(within(answer()).queryByText("Readmission-risk")).not.toBeInTheDocument();
    // The words around the card are the answer's, in their order.
    expect(answer()).toHaveTextContent(/This one screens for it:.*Onset-risk.*Shall I try it on your cohort\?/);
  });

  it("opens a link to a resource among the words on its page in the app, and any other link beside the app", () => {
    thread(
      chat({
        content: "I read [Fruit-sales](/datasets/12) as [the docs](https://texera.apache.org/docs) say.",
        isEnd: true,
      })
    );

    const resource = within(answer()).getByRole("link", { name: "Fruit-sales" });
    expect(resource).toHaveAttribute("href", "/datasets/12");
    expect(resource).not.toHaveAttribute("target");
    expect(within(answer()).getByRole("link", { name: "the docs" })).toHaveAttribute("target", "_blank");
    // A link in a sentence is no card.
    expect(within(answer()).queryByRole("article")).not.toBeInTheDocument();
  });

  it("opens a step to what its tool was given and what it answered, and closes it again", () => {
    thread(chat(readsAFile, { content: "The cortex is.", isEnd: true }));
    fireEvent.click(within(answer()).getByRole("button", { name: "1 step" }));

    const step = within(answer()).getByRole("button", { name: /Read a file: analysis\.py/ });
    expect(step).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(step);
    expect(step).toHaveAttribute("aria-expanded", "true");
    const [given, answered] = within(answer()).getAllByRole("definition");
    expect(partsIn(answer())).toEqual(["Given", "Answered"]);
    expect(given).toHaveTextContent('"file": "analysis.py"');
    expect(answered).toHaveTextContent("import numpy");

    fireEvent.click(step);
    expect(within(answer()).queryByText("import numpy")).not.toBeInTheDocument();
    expect(within(answer()).queryByRole("definition")).not.toBeInTheDocument();
  });

  it("opens a step that is under way to what its tool was given, before it has answered", () => {
    thread(chat(readingAFile));

    const step = within(answer()).getByRole("button", { name: /Read a file: analysis\.py/ });
    fireEvent.click(step);
    expect(partsIn(answer())).toEqual(["Given"]);
    expect(within(answer()).getByRole("definition")).toHaveTextContent('"file": "analysis.py"');
  });

  it("offers to replay an answer that is over, beside its steps, and none that is under way", () => {
    const onReplay = vi.fn();
    const { unmount } = thread(chat(readsAFile), undefined, { onReplay });
    expect(within(answer()).queryByRole("button", { name: "Replay" })).not.toBeInTheDocument();
    unmount();

    thread(chat(readsAFile, { content: "The cortex is.", isEnd: true }), undefined, { onReplay });
    fireEvent.click(within(answer()).getByRole("button", { name: "Replay" }));

    expect(onReplay).toHaveBeenCalledExactlyOnceWith("m1");
  });

  it("shows a replay as the chat stood at a step: its steps listed, that step open, and nothing under way", () => {
    const steps = chat(readsAFile, {
      toolCalls: [{ toolName: "get_workflow", toolCallId: "c2", input: {} }],
      toolResults: [{ toolCallId: "c2", output: "op1: CSV File Scan" }],
    });
    thread(steps, undefined, { replayed: "s2" });

    expect(answer()).toHaveAttribute("aria-busy", "false");
    expect(within(answer()).queryByRole("status")).not.toBeInTheDocument();
    expect(pulsing()).toBeNull();
    const did = within(within(answer()).getByRole("list", { name: "What the agent did" })).getAllByRole("listitem");
    expect(did.map(each => each.getAttribute("aria-current"))).toEqual([null, "step"]);
    // The step the replay stands at is open to what its tool answered; the one before it is not. A tool given nothing
    // shows only what it answered.
    expect(within(did[1]).getByText("op1: CSV File Scan")).toBeVisible();
    expect(partsIn(did[1])).toEqual(["Answered"]);
    expect(within(answer()).queryByText("import numpy")).not.toBeInTheDocument();
  });

  it("lists the steps of the answer a replay stands in when that answer is over, too", () => {
    thread(chat(readsAFile, { content: "The cortex is.", isEnd: true }), undefined, { replayed: "s2" });

    expect(within(answer()).getByRole("list", { name: "What the agent did" })).toHaveTextContent("Read a file");
    expect(within(answer()).queryByRole("button", { name: "1 step" })).not.toBeInTheDocument();
    expect(answer()).toHaveTextContent("The cortex is.");
  });
});
