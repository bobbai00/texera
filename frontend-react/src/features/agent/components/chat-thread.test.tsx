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

import { act, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { agentName, type ChatStep } from "../protocol";
import { turnsOf } from "../turns";
import type { ChatSize } from "./chat-size";
import { ChatThread } from "./chat-thread";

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
  toolCalls: [{ toolName: "read_file", toolCallId: "c1", input: { path: "/repository/analysis.py" } }],
};

/** A step of the agent's that read a file, and was told what is in it. */
const readsAFile: Partial<ChatStep> = {
  ...readingAFile,
  toolResults: [{ toolCallId: "c1", output: "import numpy" }],
};

function thread(steps: ChatStep[], size?: ChatSize) {
  return render(
    <ChatThread
      turns={turnsOf(steps)}
      agentName={agentName}
      userId={alice.uid}
      picked={[]}
      size={size}
    />
  );
}

const answer = () => screen.getByRole("region", { name: `${agentName} answered` });
const pulsing = () => answer().querySelector(".motion-safe\\:animate-pulse");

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
});
