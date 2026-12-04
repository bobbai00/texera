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
import { expect, fn, screen, within } from "storybook/test";
import { Button } from "@/components/ui/button";
import type { ResourceRef } from "@/lib/resource";
import { accessQuery, type ResourceAccess } from "./api";
import { ShareDialog } from "./share-dialog";

const iris = { kind: "dataset", id: 12, name: "iris", access: "owner" } as const;
const chat = { kind: "conversation", id: 57, name: "How many neurons are there?", access: "owner" } as const;

/** Puts who may reach a resource, which the dialog loads, in the story's cache, so the story calls no server. */
function withAccess(resource: ResourceRef, access: Partial<ResourceAccess>): Decorator {
  return Story => {
    const queryClient = useQueryClient();
    queryClient.setQueryData(accessQuery(resource).queryKey, {
      owner: "texera",
      ownerName: "texera",
      isPublic: false,
      people: [],
      ...access,
    });
    return <Story />;
  };
}

/** The rows of "People with access" as the story shows them, each as its text. */
async function peopleWithAccess() {
  const list = await screen.findByRole("list", { name: "People with access" });
  return within(list)
    .getAllByRole("listitem")
    .map(row => row.textContent);
}

const meta = {
  component: ShareDialog,
  args: {
    resource: iris,
    children: <Button variant="outline">Share</Button>,
    open: true,
    onOpenChange: fn(),
  },
} satisfies Meta<typeof ShareDialog>;

export default meta;

type Story = StoryObj<typeof meta>;

export const SharedWithTwoPeople: Story = {
  decorators: [
    withAccess(iris, {
      people: [
        { uid: 4, email: "ada@example.com", name: "ada", access: "view" },
        { uid: 5, email: "grace@example.com", name: "grace", access: "edit" },
      ],
    }),
  ],
  play: async () => {
    await expect(await peopleWithAccess()).toEqual([
      "texera Owner",
      "ada@example.com Can view",
      "grace@example.com Can edit",
    ]);
  },
};

export const SharedWithNoOne: Story = {
  decorators: [withAccess(iris, {})],
  play: async () => {
    await expect(await peopleWithAccess()).toEqual(["texera Owner"]);
  },
};

/** A chat's dialog says what the chat made, which goes to whoever the chat is shared with. A chat is never public. */
export const AChatThatMadeAWorkflow: Story = {
  args: { resource: chat },
  decorators: [
    withAccess(chat, {
      people: [{ uid: 4, email: "alice@example.com", name: "Alice Liddell", access: "edit" }],
      follows: [{ kind: "workflow", id: 61, name: "Neuron count" }],
    }),
  ],
  play: async () => {
    const dialog = await screen.findByRole("dialog");
    await expect(dialog).toHaveTextContent("Also shared: the workflow Neuron count.");
    await expect(within(dialog).queryByRole("checkbox", { name: "Public" })).not.toBeInTheDocument();
  },
};

/** The dialog of something a chat made names the chat whose people have it too. */
export const MadeInAChat: Story = {
  args: { resource: { kind: "workflow", id: 61, name: "Neuron count", access: "owner" } },
  decorators: [
    withAccess({ kind: "workflow", id: 61 }, { through: { kind: "conversation", id: chat.id, name: chat.name } }),
  ],
  play: async () => {
    await expect(await screen.findByRole("dialog")).toHaveTextContent(
      "This workflow is also shared with everyone the chat How many neurons are there? is shared with."
    );
  },
};
