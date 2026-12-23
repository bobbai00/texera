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

// An execution that an agent asks for and a person has to approve, as the canvas says it at its top and as the chat it
// was asked for in shows it.

import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, within } from "storybook/test";
import { smallText } from "@/testing/stories";
import type { AgentExecutions, WaitingExecution } from "../use-agent-executions";
import { ExecutionApproval, ExecutionApprovalNotice } from "./execution-approval";

const waiting: WaitingExecution = {
  id: 102,
  versionId: 7,
  unitId: 4,
  name: "Untitled Execution",
  by: "Alice",
  userId: 2,
  agent: "Claude Code",
  chatId: 57,
  target: "chart:output-0",
  status: "Waiting",
  startedAt: Date.UTC(2026, 11, 22, 10),
  updatedAt: Date.UTC(2026, 11, 22, 10),
  bookmarked: false,
  answerable: true,
};
const agentsWith = (more: Partial<AgentExecutions> = {}): AgentExecutions => ({
  waiting: [waiting],
  decide: fn(),
  closeRefusal: fn(),
  ...more,
});

const meta = {
  component: ExecutionApprovalNotice,
  args: { agents: agentsWith(), operatorNames: { chart: "Plot penguins by island" }, unitNames: { 4: "alice-unit" } },
  decorators: [
    Story => (
      <div className="flex w-160 flex-col items-center gap-2 p-3">
        <Story />
      </div>
    ),
  ],
  afterEach: async () => {
    await expect(smallText()).toEqual([]);
  },
} satisfies Meta<typeof ExecutionApprovalNotice>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Over the canvas: which agent asks, for whom, up to which result and on which unit. */
export const Asked: Story = {
  play: async ({ canvas, args }) => {
    const card = canvas.getByRole("group", { name: "An execution waits for approval" });
    await expect(card).toHaveTextContent("For Alice, up to the result of Plot penguins by island, on alice-unit.");
    await userEvent.click(within(card).getByRole("button", { name: "Approve" }));
    await expect(args.agents.decide).toHaveBeenCalledWith({ executionId: 102, approved: true });
  },
};

/** Two agents ask, and one of the two is being approved: the other waits for that. */
export const Approving: Story = {
  args: {
    agents: agentsWith({
      waiting: [waiting, { ...waiting, id: 103, agent: "Texera Agent", target: undefined }],
      deciding: { executionId: 102, approved: true },
    }),
  },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("button", { name: "Approving…" })).toBeDisabled();
    await expect(canvas.getByRole("button", { name: "Approve" })).toBeDisabled();
  },
};

/** An execution is under way on its unit, so it can only be declined; and the last answer came too late. */
export const NotNow: Story = {
  args: {
    agents: agentsWith({
      waiting: [
        {
          ...waiting,
          problem: "An execution is under way on its computing unit. This one can be approved once that has ended.",
        },
      ],
      refused: "Execution 101 does not wait for approval.",
    }),
  },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("button", { name: "Approve" })).toBeDisabled();
    await expect(canvas.getByRole("button", { name: "Decline" })).toBeEnabled();
    await expect(canvas.getByRole("alert")).toHaveTextContent("Execution 101 does not wait for approval.");
  },
};

/** For someone who may only view the workflow, and in a chat on a page of its own, at the size of its text. */
export const ToRead: Story = {
  render: ({ agents, ...names }) => (
    <ExecutionApproval
      execution={{ ...waiting, answerable: false }}
      agents={agents}
      roomy
      className="bg-muted/40"
      {...names}
    />
  ),
  play: async ({ canvas }) => {
    await expect(canvas.getByText("It is up to Alice, or to someone who may change the workflow.")).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Approve" })).toBeDisabled();
  },
};
