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
import { expect, fn, within } from "storybook/test";
import type { ResourceFile } from "@/components/files/files";
import type { FilePreview } from "@/components/files/preview";
import { backendRequests, recordRequests, smallText, withoutProjects } from "@/testing/stories";
import { type Model, versionedResourceQuery, versionListQuery } from "./api";
import { filePreviewQuery, fileTreeQuery } from "./version-files";
import { VersionedResourcePage } from "./versioned-resource-page";

const created = Date.UTC(2026, 10, 30, 9);
const finder: Model = {
  kind: "model",
  id: 3,
  name: "Neuron-finder",
  description: "Whether a bright spot is a neuron, from its size, shape and colour.",
  owner: "bob@example.com",
  isPublic: false,
  createdAt: created,
  access: "owner",
  framework: "sklearn",
  format: "joblib",
};
const version = "/model/bob@example.com/Neuron-finder/v1 - fitted";
const files: ResourceFile[] = [
  { type: "file", name: "README.md", parentDir: version, size: 812 },
  { type: "file", name: "predict.py", parentDir: version, size: 1290 },
  { type: "file", name: "model.joblib", parentDir: version, size: 2_482_133 },
];
const readme: FilePreview = {
  kind: "markdown",
  text: "# Neuron-finder\n\nFinds **95%** of the neurons on a brain it never saw.",
  whole: true,
};

/** Puts the model, its version, the version's files and its README in the story's cache, so it calls no server. */
function withModel(): Decorator {
  return Story => {
    const queryClient = useQueryClient();
    withoutProjects(queryClient);
    const ref = { kind: "model", id: finder.id } as const;
    queryClient.setQueryData(versionedResourceQuery(ref).queryKey, finder);
    queryClient.setQueryData(versionListQuery(ref).queryKey, [
      { id: 31, vno: 1, name: "v1 - fitted", createdAt: created },
    ]);
    queryClient.setQueryData(fileTreeQuery(ref, 31).queryKey, files);
    queryClient.setQueryData(filePreviewQuery(ref, files[0]).queryKey, readme);
    return <Story />;
  };
}

const meta = {
  component: VersionedResourcePage,
  args: { kind: "model", id: finder.id, versionId: 31, deletion: { run: fn() }, onShow: fn(), onDeleted: fn() },
  decorators: [withModel()],
  beforeEach: () => recordRequests(),
  // The page is drawn from what the cache holds: it asks the backend nothing, and draws no text under 12px.
  afterEach: async () => {
    await expect(backendRequests()).toEqual([]);
    await expect(smallText()).toEqual([]);
  },
} satisfies Meta<typeof VersionedResourcePage>;

export default meta;

type Story = StoryObj<typeof meta>;

/**
 * A model's page, which is a dataset's page too: what it was made with and how it is saved after its owner and its
 * date, its version, its files, and its README.
 */
export const AModel: Story = {
  play: async ({ canvas }) => {
    await expect(canvas.getByText(/^Owner:/)).toHaveTextContent(
      "Owner: bob@example.com · Created Nov 30, 2026 · Framework: sklearn · Format: joblib"
    );
    await expect(canvas.getByRole("combobox", { name: "Version" })).toHaveTextContent("v1 - fitted");
    const readme = await canvas.findByRole("article", { name: "Text of README.md" });
    await expect(within(readme).getByRole("heading", { level: 1 })).toHaveTextContent("Neuron-finder");
    await expect(canvas.getByRole("button", { name: "New version" })).toBeVisible();
  },
};
