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

import type { Decorator, Meta, StoryObj } from "@storybook/react-vite";
import { SparklesIcon } from "lucide-react";
import { useState } from "react";
import { expect, fn, waitFor, within } from "storybook/test";
import { FloatingArea } from "@/components/floating/floating-area";
import { FloatingPanel } from "@/components/floating/floating-panel";
import { useFloatingPanel } from "@/components/floating/use-floating-panel";
import { backendRequests, recordRequests, smallText } from "@/testing/stories";
import type { ChatStep, ResourceReference } from "../protocol";
import { turnsOf } from "../turns";
import { ChatBody, type ChatBodyChat } from "./chat-body";
import type { ChatSize } from "./chat-size";

const alice = { uid: 7, name: "Alice Liddell" };

const spots: ResourceReference = {
  kind: "dataset",
  id: 4,
  name: "Mouse-brain-spots",
  ownerEmail: "alice@example.com",
  description: "Cells counted in 12 regions of 40 mouse brains",
  version: "v2",
  path: "/dataset/alice@example.com/Mouse-brain-spots/v2",
};

/** Alice's question, and the agent's answer so far: it found the data and read the code that counts the cells. */
function working(sentAt: number): ChatStep[] {
  const step = (id: string, more: Partial<ChatStep>): ChatStep => ({
    id,
    messageId: "m1",
    role: "agent",
    content: "",
    timestamp: sentAt,
    isEnd: false,
    ...more,
  });
  return [
    {
      id: "s0",
      messageId: "m1",
      role: "user",
      content: "Which regions of the brain have the densest cells?",
      timestamp: sentAt,
      isEnd: true,
      author: alice,
    },
    step("s1", {
      toolCalls: [{ toolName: "list_resources", toolCallId: "c1", input: { kind: "dataset", query: "brain" } }],
      toolResults: [{ toolCallId: "c1", output: { text: "1 found", resources: [spots] } }],
    }),
    // The file is being read: the agent asked for it and has not been told what is in it yet.
    step("s2", {
      content: "Mouse-brain-spots has the counts. I will read how they were made before I compare the regions.",
      toolCalls: [{ toolName: "read_file", toolCallId: "c2", input: { path: "/repository/analysis.py" } }],
    }),
  ];
}

/** The same question, answered, once the file was read. */
function answered(sentAt: number): ChatStep[] {
  const steps = working(sentAt).map(each =>
    each.id === "s2" ? { ...each, toolResults: [{ toolCallId: "c2", output: "import numpy as np" }] } : each
  );
  return [
    ...steps,
    {
      id: "s3",
      messageId: "m1",
      role: "agent",
      content: [
        "The densest cells are in the **cerebellum**, then the olfactory bulb, in Mouse-brain-spots:",
        "",
        "| Region | Cells per mm³ |",
        "| --- | --- |",
        "| Cerebellum | 12.4 |",
        "| Olfactory bulb | 9.8 |",
        "| Cortex | 6.1 |",
        "",
        "The counts are of both sides of each brain together.",
      ].join("\n"),
      timestamp: sentAt + 30_000,
      isEnd: true,
    },
  ];
}

/** A chat as the body has it from the hook that keeps it open, made of its steps, with nothing behind it. */
function Chat({ steps, size }: { steps: (sentAt: number) => ChatStep[]; size: ChatSize }) {
  // The message was sent a minute and five seconds before the story is drawn, so its time reads the same each time.
  const [chat] = useState((): ChatBodyChat => {
    const turns = turnsOf(steps(Date.now() - 65_000));
    return {
      chat: undefined,
      resource: undefined,
      turns,
      working: turns.some(turn => !turn.done),
      connected: true,
      refused: false,
      say: fn(),
      stop: fn(),
      problem: undefined,
    };
  });
  return (
    <ChatBody
      chat={chat}
      userId={alice.uid}
      empty={null}
      size={size}
    />
  );
}

/** The start page's column, where the chat has the page to itself. */
const onThePage: Decorator = Story => (
  <section className="mx-auto flex h-screen w-full max-w-5xl flex-col bg-background px-4 pb-4">
    <Story />
  </section>
);

/** A panel as wide and as tall as the Agent panel beside a workflow's canvas. */
const inThePanel: Decorator = Story => (
  <div className="flex h-160 w-100 flex-col overflow-hidden rounded-xl border bg-card">
    <Story />
  </div>
);

const meta = {
  component: Chat,
  args: { steps: working, size: "panel" },
  parameters: { layout: "fullscreen" },
  beforeEach: recordRequests,
  afterEach: async () => {
    await expect(smallText()).toEqual([]);
    await expect(backendRequests()).toEqual([]);
  },
} satisfies Meta<typeof Chat>;

export default meta;

type Story = StoryObj<typeof meta>;

/** The size of the text a person's message is drawn in. */
const textSizeOf = (element: Element) => getComputedStyle(element).fontSize;

/**
 * While the agent works, a line under its answer says what it is at: the step under way, here reading a file, or
 * "Thinking" between two steps, and how long ago the message was sent, which goes on by the second. Its mark pulses,
 * and the box offers to stop it.
 */
export const WorkingInThePanel: Story = {
  decorators: [inThePanel],
  play: async ({ canvas }) => {
    const answer = canvas.getByRole("region", { name: "Texera Agent answered" });
    await expect(within(answer).getByRole("status")).toHaveTextContent(/^Read a file: analysis\.py$/);
    await expect(within(answer).getByText(/^1 min \d+ s$/)).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Stop the agent" })).toBeVisible();
    await expect(textSizeOf(canvas.getByRole("region", { name: "You said" }))).toBe("14px");
  },
};

/** The same, on a page of its own: a wider column, and the page's size of text. */
export const WorkingOnThePage: Story = {
  args: { size: "page" },
  decorators: [onThePage],
  globals: { viewport: { value: "desktop" } },
  play: async ({ canvas }) => {
    const answer = canvas.getByRole("region", { name: "Texera Agent answered" });
    await expect(within(answer).getByRole("status")).toHaveTextContent(/^Read a file: analysis\.py$/);
    await expect(canvas.getByRole("button", { name: "Stop the agent" })).toBeVisible();
    await expect(textSizeOf(canvas.getByRole("region", { name: "You said" }))).toBe("16px");
    await expect(textSizeOf(within(answer).getByText(/^Mouse-brain-spots has the counts/))).toBe("16px");
  },
};

/** An answer on a page of its own: the agent's words formatted in the page's size of text, what it did folded away. */
export const AnsweredOnThePage: Story = {
  args: { steps: answered, size: "page" },
  decorators: [onThePage],
  globals: { viewport: { value: "desktop" } },
  play: async ({ canvas }) => {
    const answer = canvas.getByRole("region", { name: "Texera Agent answered" });
    await expect(within(answer).queryByRole("status")).not.toBeInTheDocument();
    await expect(textSizeOf(within(answer).getByText(/^The counts are of both sides/))).toBe("16px");
    await expect(within(answer).getByRole("button", { name: "2 steps" })).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Send" })).toBeVisible();
    await expect(canvas.getByRole("log").getBoundingClientRect().width).toBeLessThanOrEqual(1024);
  },
};

/** The same answer beside the canvas, a step smaller. */
export const AnsweredInThePanel: Story = {
  args: { steps: answered },
  decorators: [inThePanel],
  play: async ({ canvas }) => {
    const answer = canvas.getByRole("region", { name: "Texera Agent answered" });
    await expect(textSizeOf(within(answer).getByText(/^The counts are of both sides/))).toBe("14px");
  },
};

/** The chat in a panel beside a canvas, as the workflow's editor has it, which the user maximizes over the canvas. */
function BesideTheCanvas(args: { steps: (sentAt: number) => ChatStep[]; size: ChatSize }) {
  const panel = useFloatingPanel({
    id: "story-agent",
    dock: "right",
    size: { width: 400, height: 640 },
    maximizable: true,
  });
  return (
    <FloatingArea
      className="h-screen w-full bg-muted"
      panels={
        <FloatingPanel
          panel={panel}
          title="Agent"
          icon={SparklesIcon}
          status={<span role="status">Working</span>}>
          <Chat {...args} />
        </FloatingPanel>
      }>
      <p className="p-6 text-muted-foreground">The workflow's canvas</p>
    </FloatingArea>
  );
}

/** Maximized, the chat covers the canvas, to be read at length, and is restored beside it as it was. */
export const MaximizedBesideTheCanvas: Story = {
  render: args => <BesideTheCanvas {...args} />,
  globals: { viewport: { value: "desktop" } },
  beforeEach: () => localStorage.removeItem("texera.panel.story-agent"),
  play: async ({ canvas, userEvent }) => {
    const panel = canvas.getByRole("region", { name: "Agent" });
    await userEvent.type(within(panel).getByRole("textbox", { name: "Message the agent" }), "And per side?");

    await userEvent.click(within(panel).getByRole("button", { name: "Maximize Agent" }));

    await waitFor(() => expect(panel.getBoundingClientRect().width).toBe(panel.parentElement!.clientWidth));
    await expect(within(panel).getByRole("textbox", { name: "Message the agent" })).toHaveValue("And per side?");
    await expect(within(panel).getByRole("button", { name: "Restore Agent" })).toBeVisible();
  },
};
