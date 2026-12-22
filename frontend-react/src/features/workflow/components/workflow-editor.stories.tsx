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
import { useQueryClient } from "@tanstack/react-query";
import { expect, userEvent, waitFor, within } from "storybook/test";
import { versionNodeQuery } from "@/components/resource/version-node";
import { ResourceGraphCanvas } from "@/features/resource-graph/components/resource-graph-canvas";
import { ResourceGraphList } from "@/features/resource-graph/components/resource-graph-list";
import type { WorkflowContent } from "@/lib/workflow/model";
import { useLocalEditing } from "@/testing/editing";
import { backendRequests, drawnCanvas, recordRequests, smallText } from "@/testing/stories";
import { arranged, operation, operatorMetadata, read, readFile, version, workflowContent } from "@/testing/workflow";
import { WorkflowEditor } from "./workflow-editor";

/** The workflow editor on a workflow of this page alone (`useLocalEditing`): it enters no room, and asks nothing. */
function LocalEditor({ content }: { content: WorkflowContent }) {
  const editing = useLocalEditing({ content, metadata: operatorMetadata });
  return (
    <WorkflowEditor
      workflow={{ id: 1, name: "Heavy penguins", description: "", content, readonly: false, publicCopy: false }}
      metadata={operatorMetadata}
      editing={editing}
      user={{ id: 1, name: "texera" }}
      resources={{
        graph: shown => <ResourceGraphCanvas {...shown} />,
        list: shown => <ResourceGraphList {...shown} />,
      }}
    />
  );
}

/** The first version of the admin's penguins, dataset 3, by its ids on the workflow. */
const penguinsVersion = version("penguins", 3, 1);

/** A file of penguins, its first five, and all of them sorted: scan -> limit, scan -> sort. */
const penguins = arranged(
  workflowContent(
    [operation("CSVFileScan", "scan"), operation("Limit", "limit", { limit: 5 }), operation("Sort", "sort")],
    [readFile("penguins", "scan", "penguins.csv"), read("scan", "limit"), read("scan", "sort")],
    [penguinsVersion]
  )
);

/** Puts what the catalog says the version of the penguins is in the story's cache, so nothing asks the backend. */
function withCatalog(): Decorator {
  return Story => {
    const queryClient = useQueryClient();
    queryClient.setQueryData(versionNodeQuery(penguinsVersion, "user").queryKey, {
      kind: "dataset",
      owner: "texera",
      name: "penguins",
      version: "v1",
    });
    return <Story />;
  };
}

const meta = {
  component: LocalEditor,
  args: { content: penguins },
  decorators: [
    Story => (
      <div className="flex h-200 w-300 rounded-lg border">
        <Story />
      </div>
    ),
    withCatalog(),
  ],
  beforeEach: () => {
    // Each story starts with the editor's panels and the viewer's choices as the browser has never seen them, and
    // with nothing asked yet.
    localStorage.clear();
    return recordRequests();
  },
  // The editor works on its own document here: it asks the backend nothing, and draws no text under 12px.
  afterEach: async () => {
    await expect(backendRequests()).toEqual([]);
    await expect(smallText()).toEqual([]);
  },
} satisfies Meta<typeof LocalEditor>;

export default meta;

type Story = StoryObj<typeof meta>;

/**
 * The editor opens on the workflow's canvas, the graph of what it reads and makes, with what is on it listed in the
 * workspace panel: the version the scan reads once, and each operation once.
 */
export const TheWorkflowAndWhatIsOnIt: Story = {
  play: async ({ canvasElement }) => {
    const page = within(canvasElement);
    const graph = await drawnCanvas(canvasElement);
    await expect(within(graph).getAllByTitle("/dataset/texera/penguins/v1")).toHaveLength(1);
    for (const name of ["CSV File Scan", "Limit", "Sort"]) {
      await expect(within(graph).getByRole("button", { name })).toBeVisible();
    }
    const contents = page.getByRole("region", { name: "On this workflow" });
    await expect(within(contents).getByTitle("/dataset/texera/penguins/v1")).toBeVisible();
    await expect(within(contents).getByText("Limit")).toBeVisible();
  },
};

/**
 * An operation's settings are changed in its card, which opens under its mark on the canvas. Every change is in the
 * workflow as it is made: the card says it again when it is opened anew.
 */
export const EditingInTheCard: Story = {
  play: async ({ canvasElement }) => {
    const graph = await drawnCanvas(canvasElement);
    const mark = within(graph).getByRole("button", { name: "Limit" });
    await userEvent.click(mark);
    const card = await within(canvasElement).findByRole("region", { name: "Limit" });
    await expect(card).toHaveFocus();

    const limit = within(card).getByLabelText("Limit *");
    await expect(limit).toHaveValue(5);
    await userEvent.clear(limit);
    await userEvent.type(limit, "2");
    await userEvent.click(within(card).getByRole("button", { name: "Close Limit" }));
    await waitFor(() => expect(within(canvasElement).queryByRole("region", { name: "Limit" })).not.toBeInTheDocument());
    await expect(mark).toHaveFocus();

    await userEvent.click(mark);
    const again = await within(canvasElement).findByRole("region", { name: "Limit" });
    await expect(within(again).getByLabelText("Limit *")).toHaveValue(2);
  },
};
