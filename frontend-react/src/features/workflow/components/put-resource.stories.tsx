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
import { type InfiniteData, useQueryClient } from "@tanstack/react-query";
import { expect, fn, screen, userEvent, waitFor, within } from "storybook/test";
import {
  type ExternalResource,
  type ListedResources,
  type Model,
  resourceListQuery,
  versionListQuery,
} from "@/components/resource/api";
import { type WorkflowResult, workflowResultsQuery } from "@/components/resource/kept-results";
import type { Resource } from "@/lib/resource";
import { backendRequests, recordRequests, smallText } from "@/testing/stories";
import { PutResource } from "./put-resource";

const created = Date.UTC(2026, 10, 12, 12);
const day = 24 * 60 * 60 * 1000;

/** Alice's datasets: a survey, and one shared with her by Bob. */
const nhanes: Resource = {
  kind: "dataset",
  id: 7,
  name: "nhanes-2017",
  description: "",
  owner: "alice@example.com",
  ownerName: "Alice",
  createdAt: created,
  access: "owner",
};
const pima: Resource = {
  kind: "dataset",
  id: 49,
  name: "pima-diabetes",
  description: "",
  owner: "bob@example.com",
  ownerName: "Bob",
  createdAt: created,
  access: "view",
};
const finder: Model = {
  kind: "model",
  id: 19,
  name: "risk-finder",
  description: "",
  owner: "alice@example.com",
  ownerName: "Alice",
  createdAt: created,
  access: "owner",
};
const utils: ExternalResource = {
  kind: "external-resource",
  id: 60,
  name: "brainglobe-utils",
  description: "",
  owner: "Alice",
  createdAt: created,
  access: "owner",
  provider: "github",
  url: "https://github.com/brainglobe/brainglobe-utils",
  revision: "4c1f0a9e2b7d6c5a8f3e1d0b9a7c6e5f4d3b2a10",
  fileCount: 12,
};

/** A workflow of Bob's, shared with Alice, which keeps a count of the survey's rows by region. */
const byRegion: Resource = {
  kind: "workflow",
  id: 34,
  name: "Rows by region",
  description: "",
  owner: "Bob",
  createdAt: created,
  access: "view",
};
const counted: WorkflowResult = {
  id: 81,
  node: "count:output-0",
  name: "Count by region",
  versions: [
    { vno: 2, rowCount: 4, visualization: false, creatorName: "Alice", createdAt: created + 2 * day },
    { vno: 1, rowCount: 3, visualization: false, creatorName: "Bob", createdAt: created + day, executionId: 5 },
  ],
};

/** What the dialog finds: the user's resources of each kind, the versions of the survey and what a workflow keeps. */
function withResources(): Decorator {
  return Story => {
    const queryClient = useQueryClient();
    const list = <T extends Resource>(resources: T[]): InfiniteData<ListedResources<T>> => ({
      pages: [{ resources, more: false }],
      pageParams: [0],
    });
    queryClient.setQueryData(resourceListQuery({ kind: "dataset", keywords: "" }).queryKey, list([nhanes, pima]));
    queryClient.setQueryData(resourceListQuery({ kind: "model", keywords: "" }).queryKey, list([finder]));
    queryClient.setQueryData(resourceListQuery({ kind: "external-resource", keywords: "" }).queryKey, list([utils]));
    queryClient.setQueryData(resourceListQuery({ kind: "workflow", keywords: "" }).queryKey, list([byRegion]));
    queryClient.setQueryData(workflowResultsQuery(byRegion.id).queryKey, [counted]);
    queryClient.setQueryData(versionListQuery({ kind: "dataset", id: nhanes.id }).queryKey, [
      { id: 72, vno: 2, name: "v2", createdAt: created + 2 * day },
      { id: 71, vno: 1, name: "v1", createdAt: created + day },
    ]);
    return <Story />;
  };
}

const meta = {
  component: PutResource,
  args: { onPut: fn() },
  decorators: [withResources()],
  beforeEach: () => recordRequests(),
  // The dialog lists what the cache holds: it asks the backend nothing, and draws no text under 12px.
  afterEach: async () => {
    await expect(backendRequests()).toEqual([]);
    await expect(smallText()).toEqual([]);
  },
} satisfies Meta<typeof PutResource>;

export default meta;

type Story = StoryObj<typeof meta>;

/** A dataset opens its versions, newest first; choosing one puts it on the workflow by its ids, and closes the dialog. */
export const AVersion: Story = {
  play: async ({ canvas, args }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Put a resource on this workflow" }));
    const dialog = await screen.findByRole("dialog", { name: "Put a resource on this workflow" });
    const datasets = within(dialog).getByRole("list", { name: "Datasets" });
    await expect(
      within(datasets)
        .getAllByRole("button")
        .map(each => each.textContent)
    ).toEqual(["nhanes-2017Alice", "pima-diabetesBob"]);

    await userEvent.click(within(datasets).getByRole("button", { name: /nhanes-2017/ }));
    const versions = within(dialog).getByRole("list", { name: "Versions" });
    await expect(
      within(versions)
        .getAllByRole("button")
        .map(each => each.textContent)
    ).toEqual(["v2Nov 14, 2026", "v1Nov 13, 2026"]);
    await userEvent.click(within(versions).getByRole("button", { name: /^v1/ }));
    await expect(args.onPut).toHaveBeenCalledWith({ kind: "version", rid: nhanes.id, vno: 1 });
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  },
};

/** An external resource is put on the workflow at the commit it is pinned at. */
export const AnExternalResource: Story = {
  play: async ({ canvas, args }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Put a resource on this workflow" }));
    const dialog = await screen.findByRole("dialog", { name: "Put a resource on this workflow" });
    await userEvent.click(within(dialog).getByRole("tab", { name: "External resources" }));
    const listed = await within(dialog).findByRole("list", { name: "External resources" });
    await expect(listed).toHaveTextContent("brainglobe-utils4c1f0a9");

    await userEvent.click(within(listed).getByRole("button", { name: /brainglobe-utils/ }));
    await expect(args.onPut).toHaveBeenCalledWith({
      kind: "external-resource",
      rid: 60,
      name: "brainglobe-utils",
      revision: utils.revision,
    });
  },
};

/**
 * A workflow opens the results it keeps, each with its versions, newest first: choosing one puts that version of the
 * result on the workflow by its ids.
 */
export const AVersionOfAKeptResult: Story = {
  play: async ({ canvas, args }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Put a resource on this workflow" }));
    const dialog = await screen.findByRole("dialog", { name: "Put a resource on this workflow" });
    await userEvent.click(within(dialog).getByRole("tab", { name: "Results" }));
    const workflows = await within(dialog).findByRole("list", { name: "Workflows" });
    await userEvent.click(within(workflows).getByRole("button", { name: /Rows by region/ }));

    const versions = within(dialog).getByRole("list", { name: "Versions of Count by region" });
    await expect(
      within(versions)
        .getAllByRole("button")
        .map(each => each.textContent)
    ).toEqual(["v24 rows · AliceNov 14, 2026", "v13 rows · BobNov 13, 2026"]);
    await userEvent.click(within(versions).getByRole("button", { name: /^v1/ }));
    await expect(args.onPut).toHaveBeenCalledWith({ kind: "result-version", rid: 81, vno: 1 });
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  },
};
