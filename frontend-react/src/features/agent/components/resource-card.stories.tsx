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

import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, within } from "storybook/test";
import { smallText } from "@/testing/stories";
import { AddedResourceCard, OperatorChip, ResourceChip } from "./resource-card";

const meta = {
  component: AddedResourceCard,
  args: {
    resource: {
      kind: "external-resource",
      id: 21,
      name: "brainglobe-utils",
      description: "Shared general purpose tools for the BrainGlobe project, such as counting cells by brain region.",
      url: "https://github.com/brainglobe/brainglobe-utils",
      revision: "9f3b2c1d8e7a6b5c4d3e2f1a0b9c8d7e6f5a4b3c",
    },
  },
  // As wide as the chat beside the canvas.
  decorators: [
    Story => (
      <div className="w-96">
        <Story />
      </div>
    ),
  ],
  afterEach: async () => {
    await expect(smallText()).toEqual([]);
  },
} satisfies Meta<typeof AddedResourceCard>;

export default meta;

type Story = StoryObj<typeof meta>;

/** A repository the agent added, under its answer: what it is, where it is kept, at which commit, and its page. */
export const AddedByTheAgent: Story = {
  play: async ({ canvas }) => {
    const card = canvas.getByRole("article", { name: "External resource brainglobe-utils" });
    await expect(within(card).getByRole("link", { name: "brainglobe-utils" }).getAttribute("href")).toMatch(
      /\/external-resources\/21$/
    );
    await expect(card).toHaveTextContent("github.com/brainglobe/brainglobe-utils · 9f3b2c1");
    // Nothing of it reaches past the card.
    const edge = card.getBoundingClientRect();
    for (const line of within(card).getAllByText(/./)) {
      await expect(line.getBoundingClientRect().right).toBeLessThanOrEqual(edge.right);
    }
  },
};

const onShow = fn();
const onRemove = fn();

/**
 * What goes with a message, as chips: in the box, each with its button that takes it out, and on a message that was
 * sent, where the operator it is about selects it on the canvas.
 */
export const WithAMessage: Story = {
  render: () => (
    <div className="space-y-3">
      <ul
        aria-label="Picked to go with your message"
        className="flex flex-wrap gap-1">
        <li className="max-w-full">
          <OperatorChip
            operator={{
              kind: "operator",
              workflowId: 8,
              operatorId: "op6",
              name: "Calculate densities",
              operatorType: "PythonUDFV2",
            }}
            onRemove={onRemove}
          />
        </li>
        <li className="max-w-full">
          <ResourceChip
            resource={{ kind: "dataset", id: 4, name: "Mouse-brain-spots", ownerEmail: "bob@example.com" }}
            onRemove={fn()}
          />
        </li>
      </ul>
      <ul
        aria-label="Picked to go with this message"
        className="flex flex-wrap gap-1">
        <li className="max-w-full">
          <OperatorChip
            operator={{
              kind: "operator",
              workflowId: 8,
              operatorId: "op6",
              name: "Calculate densities of every region of the brain, both sides together",
              operatorType: "PythonUDFV2",
            }}
            onShow={onShow}
          />
        </li>
      </ul>
    </div>
  ),
  play: async ({ canvas }) => {
    const box = canvas.getByRole("list", { name: "Picked to go with your message" });
    await expect(within(box).getByText("About: Calculate densities")).toBeVisible();
    await userEvent.click(within(box).getByRole("button", { name: "Take Calculate densities out of your message" }));
    await expect(onRemove).toHaveBeenCalledOnce();

    const sent = canvas.getByRole("list", { name: "Picked to go with this message" });
    const about = within(sent).getByRole("button", { name: /^About: Calculate densities/ });
    await userEvent.click(about);
    await expect(onShow).toHaveBeenCalledOnce();
    // A long name is cut short inside the chat, not past it.
    await expect(about.getBoundingClientRect().right).toBeLessThanOrEqual(sent.getBoundingClientRect().right);
  },
};
