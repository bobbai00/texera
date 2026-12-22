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
import { useMemo, useState } from "react";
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
  vno: 2,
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
      toolCalls: [
        { toolName: "read_file", toolCallId: "c2", input: { kind: "dataset", rid: 4, vno: 1, file: "analysis.py" } },
      ],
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
        "The densest cells are in the **cerebellum**, then the olfactory bulb. The counts are from this dataset:",
        "",
        "[Mouse-brain-spots](/datasets/4)",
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
function chatOf(steps: ChatStep[]): ChatBodyChat {
  return {
    chat: undefined,
    resource: undefined,
    steps,
    working: turnsOf(steps).some(turn => !turn.done),
    connected: true,
    refused: false,
    say: fn(),
    stop: fn(),
    decide: fn(),
    models: ["claude-sonnet-5.5", "claude-haiku-4.5"],
    model: "claude-sonnet-5.5",
    problem: undefined,
  };
}

function Chat({ steps, size }: { steps: (sentAt: number) => ChatStep[]; size: ChatSize }) {
  // The message was sent a minute and five seconds before the story is drawn, so its time reads the same each time.
  const [chat] = useState(() => chatOf(steps(Date.now() - 65_000)));
  return (
    <ChatBody
      chat={chat}
      userId={alice.uid}
      empty={null}
      size={size}
    />
  );
}

/** A chat whose agent goes on working: each press of the button under it is one more step of its answer. */
function GrowingChat({ size }: { size: ChatSize }) {
  const [sentAt] = useState(() => Date.now() - 65_000);
  const [more, setMore] = useState(0);
  const chat = useMemo(() => {
    const read = Array.from({ length: more }, (_, at): ChatStep => ({
      id: `more-${at}`,
      messageId: "m1",
      role: "agent",
      content: `The file ${at + 1} says how the cells of one more region were counted, and by whom.`,
      timestamp: sentAt,
      isEnd: false,
      toolCalls: [
        {
          toolName: "read_file",
          toolCallId: `r${at}`,
          input: { kind: "dataset", rid: 4, vno: 1, file: `region-${at + 1}.py` },
        },
      ],
      toolResults: [{ toolCallId: `r${at}`, output: "import numpy as np" }],
    }));
    return chatOf([...working(sentAt), ...read]);
  }, [sentAt, more]);
  return (
    <>
      <ChatBody
        chat={chat}
        userId={alice.uid}
        empty={null}
        size={size}
      />
      <button
        type="button"
        className="shrink-0 border-t p-2 text-sm"
        onClick={() => setMore(more + 12)}>
        The agent works on
      </button>
    </>
  );
}

/** The start page, where the chat has the window's height to itself and is read in a column in its middle. */
const onThePage: Decorator = Story => (
  <section className="flex h-screen flex-col bg-background">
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
    // The page scrolls from edge to edge, and what is read is one column in its middle: the words and the box.
    await expect(answer.getBoundingClientRect().width).toBeLessThanOrEqual(768);
    await expect(canvas.getByRole("textbox").getBoundingClientRect().width).toBeLessThanOrEqual(768);
  },
};

/**
 * The same answer beside the canvas, a step smaller. The dataset the answer links to on a line of its own is a card,
 * where the answer names it; what the search found is one line among what the agent did, which opens to what the tool
 * answered.
 */
export const AnsweredInThePanel: Story = {
  args: { steps: answered },
  decorators: [inThePanel],
  play: async ({ canvas, userEvent }) => {
    const answer = canvas.getByRole("region", { name: "Texera Agent answered" });
    await expect(textSizeOf(within(answer).getByText(/^The counts are of both sides/))).toBe("14px");

    const card = within(answer).getByRole("article", { name: "Dataset Mouse-brain-spots" });
    await expect(within(card).getByRole("link", { name: "Mouse-brain-spots" }).getAttribute("href")).toMatch(
      /\/datasets\/4$/
    );
    // The card stands between the words before it and the table after it, as the answer has them.
    const before = within(answer).getByText(/^The densest cells are in the/);
    const after = within(answer).getByRole("table");
    await expect(before.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await expect(card.compareDocumentPosition(after) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    await userEvent.click(within(answer).getByRole("button", { name: "2 steps" }));
    const search = within(answer).getByRole("button", { name: /Looked for datasets: brain · 1 found/ });
    await userEvent.click(search);
    await expect(within(answer).getByText("1 found")).toBeVisible();
  },
};

/**
 * A chat that grows while it is read stays on its end. Once the reader scrolls up it leaves them there, a line under
 * the chat says there is more, and that line takes them back to the end, which is followed again.
 */
export const FollowsItsEnd: Story = {
  render: args => <GrowingChat size={args.size} />,
  decorators: [inThePanel],
  play: async ({ canvas, userEvent }) => {
    const log = canvas.getByRole("log");
    const more = canvas.getByRole("button", { name: "The agent works on" });
    /** How far the chat's end is under what shows of it. */
    const fromEnd = () => Math.round(log.scrollHeight - log.scrollTop - log.clientHeight);
    const settled = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));

    await userEvent.click(more);
    await userEvent.click(more);
    await userEvent.click(more);
    await settled();
    // The chat is now longer than what shows of it, and what shows is its end.
    await expect(log.scrollHeight).toBeGreaterThan(log.clientHeight + 200);
    await expect(fromEnd()).toBe(0);
    await expect(canvas.queryByRole("button", { name: "Latest" })).not.toBeInTheDocument();

    // The reader scrolls up, and the agent works on: they stay where they are.
    log.scrollTop = 40;
    await settled();
    await userEvent.click(more);
    await settled();
    await expect(log.scrollTop).toBe(40);
    await userEvent.click(canvas.getByRole("button", { name: "Latest" }));
    await settled();
    await expect(fromEnd()).toBe(0);
    await expect(canvas.queryByRole("button", { name: "Latest" })).not.toBeInTheDocument();

    // Back at the end, the chat is followed again.
    await userEvent.click(more);
    await settled();
    await expect(fromEnd()).toBe(0);
    // The newest step is the lowest thing in the chat, above the line that says the agent is thinking.
    await expect(within(log).getByRole("status")).toBeVisible();
  },
};

/**
 * A replay of an answer: the chat as it stood step by step, steered from where the box is. The step it stands at is
 * open to what its tool answered. Leaving it shows the chat as it is, and the box again.
 */
export const Replayed: Story = {
  args: { steps: answered },
  decorators: [inThePanel],
  play: async ({ canvas, userEvent }) => {
    const answer = () => canvas.getByRole("region", { name: "Texera Agent answered" });
    await userEvent.click(within(answer()).getByRole("button", { name: "Replay" }));

    const replay = canvas.getByRole("group", { name: "Replay of the chat" });
    await expect(within(replay).getByRole("status")).toHaveTextContent("Replay · step 1 of 4");
    await expect(canvas.queryByRole("textbox", { name: "Message the agent" })).not.toBeInTheDocument();
    // Only the message has been played: nothing of the answer shows yet.
    await expect(canvas.queryByRole("region", { name: "Texera Agent answered" })).not.toBeInTheDocument();
    // The slider has the keyboard, so the arrow keys step through the chat.
    const slider = within(replay).getByRole("slider", { name: "Step of the chat" });
    await expect(slider).toHaveFocus();

    await userEvent.click(within(replay).getByRole("button", { name: "Next step" }));
    await userEvent.click(within(replay).getByRole("button", { name: "Next step" }));
    await expect(within(replay).getByRole("status")).toHaveTextContent("Replay · step 3 of 4");
    const did = within(within(answer()).getByRole("list", { name: "What the agent did" })).getAllByRole("listitem");
    await expect(did).toHaveLength(2);
    await expect(did[1]).toHaveAttribute("aria-current", "step");
    await expect(within(did[1]).getByText("import numpy as np")).toBeVisible();
    // Nothing is under way in a replay, and the answer is not there before its step.
    await expect(within(answer()).queryByRole("status")).not.toBeInTheDocument();
    await expect(within(answer()).queryByRole("table")).not.toBeInTheDocument();

    await userEvent.click(within(replay).getByRole("button", { name: "Next step" }));
    await expect(within(answer()).getByRole("table")).toBeVisible();
    await expect(within(replay).getByRole("button", { name: "Next step" })).toBeDisabled();

    await userEvent.click(within(replay).getByRole("button", { name: "Back to the chat" }));
    await expect(canvas.getByRole("textbox", { name: "Message the agent" })).toBeVisible();
    await expect(within(answer()).getByRole("button", { name: "2 steps" })).toBeVisible();
  },
};

/** The chat in a panel beside a canvas, as the workflow's editor has it, which the user maximizes over the canvas. */
function BesideTheCanvas(args: { steps: (sentAt: number) => ChatStep[]; size: ChatSize }) {
  const panel = useFloatingPanel({
    id: "story-agent",
    dock: "right",
    size: { width: 400 },
    fullHeight: true,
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
