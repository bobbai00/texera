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
import { expect, fn, screen, userEvent, waitFor, within } from "storybook/test";
import { resourceLookupQuery, type VersionedResource, versionListQuery } from "@/components/resource/api";
import { fileTreeQuery } from "@/components/resource/version-files";
import { OperatorMenu } from "@/features/workflow/components/operator-menu";
import type { VersionNode } from "@/lib/resource-graph/graph";
import { backendRequests, recordRequests, smallText } from "@/testing/stories";
import { operatorMetadata } from "@/testing/workflow";
import { AddOperation } from "./add-operation";

const created = Date.UTC(2026, 10, 12, 12);

/** A version of Alice's survey on the workflow, as its graph draws it. */
const survey: VersionNode = {
  kind: "dataset",
  id: "dataset:/alice@example.com/nhanes-2017/v1",
  path: { kind: "dataset", owner: "alice@example.com", name: "nhanes-2017", version: "v1" },
};

/** The survey, as the user reads it. */
const nhanes: VersionedResource = {
  kind: "dataset",
  id: 7,
  name: "nhanes-2017",
  description: "",
  owner: "alice@example.com",
  createdAt: created,
  access: "owner",
};

/** The survey's version and its files, as the cache holds them: the exam, and the glucose readings in a folder. */
function withSurvey(): Decorator {
  return Story => {
    const queryClient = useQueryClient();
    const parentDir = "/dataset/alice@example.com/nhanes-2017/v1";
    queryClient.setQueryData(resourceLookupQuery(survey.path, "user").queryKey, nhanes);
    queryClient.setQueryData(versionListQuery({ kind: "dataset", id: 7 }).queryKey, [
      { id: 71, name: "v1", createdAt: created },
    ]);
    queryClient.setQueryData(fileTreeQuery({ kind: "dataset", id: 7 }, 71).queryKey, [
      { type: "file", name: "exam.csv", parentDir, size: 48_211 },
      {
        type: "directory",
        name: "labs",
        parentDir,
        children: [{ type: "file", name: "glucose.csv", parentDir: `${parentDir}/labs`, size: 20_480 }],
      },
    ]);
    return <Story />;
  };
}

const meta = {
  component: AddOperation,
  args: {
    from: { version: survey },
    menu: (unavailable, onAdd) => (
      <OperatorMenu
        metadata={operatorMetadata}
        unavailable={unavailable}
        onAdd={onAdd}
      />
    ),
    onAdd: fn(),
    onClose: fn(),
  },
  decorators: [withSurvey()],
  beforeEach: () => recordRequests(),
  // The dialog draws what the cache holds: it asks the backend nothing, and draws no text under 12px.
  afterEach: async () => {
    await expect(backendRequests()).toEqual([]);
    await expect(smallText()).toEqual([]);
  },
} satisfies Meta<typeof AddOperation>;

export default meta;

type Story = StoryObj<typeof meta>;

/**
 * From a version: its first file is chosen to begin with, and another with a click. A type that reads no file is
 * greyed, and says why; one that does is added, reading the file chosen.
 */
export const FromAVersion: Story = {
  play: async ({ args }) => {
    const dialog = await screen.findByRole("dialog", { name: "Add an operation" });
    // The dialog fades in.
    await waitFor(() => expect(within(dialog).getByText("It reads nhanes-2017 v1.")).toBeVisible());
    // The tree shows a folder's files before the files beside it, and the first file it shows is chosen.
    const files = within(dialog).getByRole("list", { name: "Files" });
    await expect(within(files).getByRole("button", { name: "glucose.csv" })).toHaveAttribute("aria-current", "true");
    await userEvent.click(within(files).getByRole("button", { name: "exam.csv" }));
    await expect(within(files).getByRole("button", { name: "exam.csv" })).toHaveAttribute("aria-current", "true");

    await expect(within(dialog).getByRole("button", { name: "Filter" })).toHaveAttribute("aria-disabled", "true");
    await expect(within(dialog).getByRole("button", { name: "Filter" })).toHaveAttribute("title", "It reads no file.");
    await userEvent.click(within(dialog).getByRole("button", { name: "CSV File Scan" }));
    await expect(args.onAdd).toHaveBeenCalledWith("CSVFileScan", "/dataset/alice@example.com/nhanes-2017/v1/exam.csv");
  },
};

/** From a result: a type that reads no input cannot read it; any other reads it. */
export const FromAResult: Story = {
  args: { from: { result: "Adults only" } },
  play: async ({ args }) => {
    const dialog = await screen.findByRole("dialog", { name: "Add an operation" });
    // The dialog fades in.
    await waitFor(() => expect(within(dialog).getByText("It reads the result of Adults only.")).toBeVisible());
    await expect(within(dialog).queryByRole("list", { name: "Files" })).not.toBeInTheDocument();
    await expect(within(dialog).getByRole("button", { name: "CSV File Scan" })).toHaveAttribute(
      "title",
      "It reads no input."
    );
    await userEvent.click(within(dialog).getByRole("button", { name: "Limit" }));
    await expect(args.onAdd).toHaveBeenCalledWith("Limit");
  },
};
