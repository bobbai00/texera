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
import { expect, userEvent, within } from "storybook/test";
import { lineageIds, lineageReadingKept, repositoryLineage } from "@/testing/lineage";
import { smallText } from "@/testing/stories";
import { LineageGraph } from "./lineage-graph";

const meta = {
  component: LineageGraph,
  args: { lineage: repositoryLineage() },
  // As the lineage page gives it the room under its header.
  decorators: [
    Story => (
      <div
        className="flex flex-col p-4"
        style={{ height: 680 }}>
        <Story />
      </div>
    ),
  ],
  afterEach: async () => {
    await expect(smallText()).toEqual([]);
  },
} satisfies Meta<typeof LineageGraph>;

export default meta;
type Story = StoryObj<typeof meta>;

/** A workflow made from a repository's code, with two versions, three executions and what they kept. */
export const OfAWorkflow: Story = {
  args: { className: "flex-1" },
};

/** On a dataset's page: what came of the dataset alone, and not what else the workflow reads. */
export const OfADataset: Story = {
  args: { lineage: repositoryLineage(lineageIds.regions), className: "flex-1" },
};

/** A workflow whose newest version also reads a version of a result another workflow keeps, as one of its sources. */
export const ReadingAKeptResult: Story = {
  args: { lineage: lineageReadingKept(), className: "flex-1" },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByLabelText("Kept result Spots per region")).toHaveTextContent("Kept result · v2");
  },
};

/** A result opened: where it came from, beside the graph, as the feature that reads executions' records gives it. */
export const ResultOpened: Story = {
  args: {
    className: "flex-1",
    history: result => <p className="text-sm">The records of {result.operatorName}, run by run.</p>,
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole("button", { name: "Result of Cells per mm3 by region" }));
    const panel = canvas.getByRole("complementary", { name: "Where Cells per mm3 by region came from" });
    await expect(panel).toHaveTextContent("The records of Cells per mm3 by region, run by run.");
  },
};

/** Zoomed out: the resources alone, and what the newest execution kept. */
export const Resources: Story = {
  args: { className: "flex-1" },
  play: async ({ canvasElement }) => {
    await userEvent.click(within(canvasElement).getByRole("radio", { name: "Resources" }));
    await expect(within(canvasElement).queryByLabelText(/^Execution /)).toBeNull();
  },
};
