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
import { expect, fn, waitFor, within } from "storybook/test";
import type { ExternalResource } from "@/components/resource/api";
import { backendRequests, recordRequests, smallText, withoutProjects } from "@/testing/stories";
import { externalFileQuery, externalFilesQuery, type ExternalFileText, externalResourceQuery } from "../api";
import { ExternalResourcePage } from "./external-resource-page";

const commit = "9f3b2c1d8e7a6b5c4d3e2f1a0b9c8d7e6f5a4b3c";
const utils: ExternalResource = {
  kind: "external-resource",
  id: 21,
  name: "brainglobe-utils",
  description: "Shared general purpose tools for the BrainGlobe project",
  owner: "Bob Builder",
  isPublic: false,
  createdAt: Date.UTC(2026, 11, 1, 9),
  access: "owner",
  createdIn: { kind: "conversation", id: 57, name: "Turn brainglobe-utils into a workflow" },
  provider: "github",
  url: "https://github.com/brainglobe/brainglobe-utils",
  revision: commit,
  ref: "main",
  fileCount: 5,
};

const analysis = [
  "import numpy as np",
  "",
  "",
  "def count_points_per_brain_region(points, structures):",
  '    """Counts the cells in each brain region."""',
  "    return points.groupby(structures).size()",
  "",
  "",
  "def calculate_densities(counts, volumes):",
  '    """The cells per cubic millimetre of each region."""',
  "    return counts / volumes",
  "",
].join("\n");

/** The files of the repository at its commit, by their paths, with what is read of each. */
const files: { path: string; size: number; read: ExternalFileText }[] = [
  {
    path: "README.md",
    size: 96,
    read: {
      text: "# brainglobe-utils\n\nShared general purpose tools for the **BrainGlobe** project.\n\n- Cell counting\n",
    },
  },
  { path: "brainglobe_utils/brainmapper/analysis.py", size: 412, read: { text: analysis } },
  { path: "brainglobe_utils/general/system.py", size: 10, read: { text: "import os\n" } },
  { path: "docs/logo.png", size: 4096, read: { withheld: "It is not text." } },
  { path: "pyproject.toml", size: 40, read: { text: '[project]\nname = "brainglobe-utils"\n' } },
];

/** Puts the repository, its files and their text in the story's cache, so the page calls no server. */
function withRepository(): Decorator {
  return Story => {
    const queryClient = useQueryClient();
    withoutProjects(queryClient);
    queryClient.setQueryData(externalResourceQuery(utils.id).queryKey, utils);
    queryClient.setQueryData(externalFilesQuery(utils.id).queryKey, {
      files: files.map(({ path, size }) => ({ path, size })),
      truncated: false,
    });
    for (const { path, read } of files) queryClient.setQueryData(externalFileQuery(utils.id, path).queryKey, read);
    return <Story />;
  };
}

const meta = {
  component: ExternalResourcePage,
  args: { resourceId: utils.id, onFile: fn(), onDeleted: fn() },
  decorators: [withRepository()],
  beforeEach: () => recordRequests(),
  // The page is drawn from what the cache holds: it asks the backend nothing, and draws no text under 12px.
  afterEach: async () => {
    await expect(backendRequests()).toEqual([]);
    await expect(smallText()).toEqual([]);
  },
} satisfies Meta<typeof ExternalResourcePage>;

export default meta;

type Story = StoryObj<typeof meta>;

/**
 * An external resource as it opens: where it is kept, at which commit, its files, and its README formatted under
 * them. No file is chosen yet.
 */
export const OnItsReadme: Story = {
  play: async ({ canvas }) => {
    const origin = canvas.getByRole("region", { name: "Where it is from" });
    await expect(within(origin).getByRole("link", { name: "github.com/brainglobe/brainglobe-utils" })).toHaveAttribute(
      "href",
      `https://github.com/brainglobe/brainglobe-utils/tree/${commit}`
    );
    await expect(within(origin).getByText("9f3b2c1")).toBeVisible();
    const readme = await canvas.findByRole("article", { name: "Text of README.md" });
    await expect(within(readme).getByRole("heading", { level: 1 })).toBeVisible();
    await expect(canvas.getByText("Choose a file to read it")).toBeVisible();
  },
};

/** A file of it that the address names, as the chip of an operator made from it opens it: its code, highlighted. */
export const ShowingAFile: Story = {
  args: { file: "brainglobe_utils/brainmapper/analysis.py" },
  play: async ({ canvas }) => {
    const shown = canvas.getByRole("region", { name: "Preview of analysis.py" });
    const code = await within(shown).findByRole("textbox", { name: "Text of analysis.py" });
    await waitFor(() => expect(code).toHaveTextContent("def calculate_densities(counts, volumes):"));
    await expect(canvas.getByRole("button", { name: "analysis.py" })).toHaveAttribute("aria-current", "true");
    // The tree and the file stand side by side, each whole in the section.
    const [tree, file] = [canvas.getByRole("list", { name: "Files" }), shown].map(each => each.getBoundingClientRect());
    await expect(tree.right).toBeLessThanOrEqual(file.left);
  },
};

/** A file whose text the catalog does not give, which says why. */
export const AFileThatIsNotText: Story = {
  args: { file: "docs/logo.png" },
  play: async ({ canvas }) => {
    const shown = canvas.getByRole("region", { name: "Preview of logo.png" });
    await expect(await within(shown).findByText("Its text is not shown")).toBeVisible();
    await expect(shown).toHaveTextContent("It is not text.");
  },
};
