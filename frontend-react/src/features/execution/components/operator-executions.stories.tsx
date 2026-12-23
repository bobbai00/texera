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

// What executions recorded of an operation, as its card on the canvas lists them, and the history of a result, as its
// card says it, from what the catalog answers (testing/operator-executions.ts).

import type { Meta, StoryObj } from "@storybook/react-vite";
import { useQueryClient } from "@tanstack/react-query";
import { expect, userEvent, within } from "storybook/test";
import { chartHistory, countExecutions, operatorNames, recordIds } from "@/testing/operator-executions";
import { smallText } from "@/testing/stories";
import { operatorExecutionsQuery, operatorHistoryQuery } from "../operator-executions";
import { OperatorExecutions } from "./operator-executions";
import { ResultHistory } from "./result-history";

const { workflow, executions } = recordIds;

const meta = {
  component: OperatorExecutions,
  args: { workflowId: workflow, operatorId: "count", shown: executions.charted, operatorNames },
  // As wide as an operation's card, with what the catalog answers of the count and of the chart's history.
  decorators: [
    Story => {
      const queryClient = useQueryClient();
      queryClient.setQueryData(
        operatorExecutionsQuery(workflow, "count", executions.charted).queryKey,
        countExecutions
      );
      queryClient.setQueryData(operatorHistoryQuery(workflow, executions.charted, "chart").queryKey, chartHistory);
      return (
        <div className="w-96 rounded-xl border p-3">
          <Story />
        </div>
      );
    },
  ],
  afterEach: async () => {
    await expect(smallText()).toEqual([]);
  },
} satisfies Meta<typeof OperatorExecutions>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The count's executions, newest first: one reused it, one the agent asked for and Alice approved, one failed. */
export const Listed: Story = {
  play: async ({ canvas }) => {
    const items = within(canvas.getByRole("list", { name: "Executions" })).getAllByRole("listitem");
    await expect(items).toHaveLength(3);
    await expect(within(items[1]).getByText(/Texera Agent, for Alice$/)).toBeVisible();
    await expect(within(items[1]).getByText("Approved by Alice")).toBeVisible();
  },
};

/** The execution the agent asked for, opened: the chat message, the approval, where it ran, what it read and made. */
export const Opened: Story = {
  play: async ({ canvas }) => {
    await userEvent.click(canvas.getByRole("button", { name: /Execution #101/ }));
    await expect(canvas.getByText("Count the penguins on each island.")).toBeVisible();
    await expect(canvas.getByText("3 rows · kept as v1")).toBeVisible();
    await expect(canvas.getByRole("button", { name: "All executions" })).toBeVisible();
  },
};

/** The failed execution, opened: the error the operation failed with, and the environment it ran in. */
export const Failed: Story = {
  play: async ({ canvas }) => {
    await userEvent.click(canvas.getByRole("button", { name: /Execution #100/ }));
    await expect(canvas.getByText("NameError: name 'table_' is not defined")).toBeVisible();
  },
};

/**
 * The chart's history, as its result's card says it: the chart in execution 102, then the counts it read, which 102
 * reused from 101, then what 101 scanned, back to the version of the penguins it began from.
 */
export const History: Story = {
  render: () => (
    <ResultHistory
      workflowId={workflow}
      executionId={executions.charted}
      operatorId="chart"
      operatorNames={operatorNames}
    />
  ),
  play: async ({ canvas }) => {
    const items = within(canvas.getByRole("list", { name: "History" })).getAllByRole("listitem");
    await expect(items).toHaveLength(3);
    await expect(items[2]).toHaveTextContent("Read penguins v2 · biscoe.csv");
    await userEvent.click(within(items[1]).getByRole("button"));
    await expect(canvas.getByText("Count the penguins on each island.")).toBeVisible();
  },
};
