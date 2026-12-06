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
import { DatabaseIcon, MessageSquarePlusIcon, WorkflowIcon } from "lucide-react";
import { expect, within } from "storybook/test";
import { Shell } from "@/components/layout/shell";
import { backendRequests, recordRequests, smallText, withoutProjects } from "@/testing/stories";
import { type Chat, chatListQuery, type ListedChats } from "../api";
import { ChatList } from "./chat-list";

const nov30 = Date.UTC(2026, 10, 30, 9);
const hour = 60 * 60 * 1000;

/** Thirty chats, the newest first: every third is someone else's, and every fourth has a workflow. */
const chats: Chat[] = Array.from({ length: 30 }, (_, index) => ({
  kind: "conversation",
  id: 100 + index,
  name:
    index === 0
      ? "Which models and data are related to brain imaging?"
      : `Chat number ${index + 1}, about something or other`,
  description: "",
  owner: index % 3 === 1 ? "Bob Builder" : "Alice Liddell",
  createdAt: nov30 - index * hour,
  lastActiveAt: nov30 - index * hour,
  access: index % 3 === 1 ? "edit" : "owner",
  modelType: "claude-haiku-5.5",
  ...(index % 4 === 3 && { workflowId: 500 + index }),
}));

/** Puts the user's chats, which the list loads, in the story's cache, so the story calls no server. */
function withChats(listed: Chat[]): Decorator {
  return Story => {
    const queryClient = useQueryClient();
    withoutProjects(queryClient);
    queryClient.setQueryData<InfiniteData<ListedChats>>(chatListQuery().queryKey, {
      pages: [{ chats: listed }],
      pageParams: [undefined],
    });
    return <Story />;
  };
}

// The list is drawn where it stands in the app: in the navigation, under "New chat", beside a page.
const meta = {
  component: Shell,
  args: {
    user: { name: "Alice Liddell", email: "alice@example.com" },
    navigation: [
      {
        label: "Your work",
        items: [
          { label: "Workflows", icon: WorkflowIcon, page: { to: "/workflows" } },
          { label: "Datasets", icon: DatabaseIcon, page: { to: "/datasets" } },
        ],
      },
      {
        label: "Chats",
        items: [{ label: "New chat", icon: MessageSquarePlusIcon, page: { to: "/", activeOptions: { exact: true } } }],
        more: <ChatList />,
      },
    ],
    children: <p>The page goes here.</p>,
  },
  parameters: { layout: "fullscreen" },
  decorators: [withChats(chats)],
  beforeEach: recordRequests,
} satisfies Meta<typeof Shell>;

export default meta;

type Story = StoryObj<typeof meta>;

/**
 * Beside the page, the chats are a column under "New chat". However many there are, the page is no longer for them:
 * the navigation scrolls inside itself.
 */
export const InTheNavigation: Story = {
  globals: { viewport: { value: "desktop" } },
  play: async ({ canvas }) => {
    const list = canvas.getByRole("list", { name: "Chats" });
    const links = within(list).getAllByRole("link");
    await expect(links.map(link => link.textContent).slice(0, 3)).toEqual([
      "New chat",
      "Which models and data are related to brain imaging?",
      // A chat of someone else's says whose it is, under its name.
      "Chat number 2, about something or other by Bob Builder",
    ]);
    const navigation = canvas.getByRole("navigation", { name: "Main" });
    await expect(document.documentElement.scrollHeight).toBeLessThanOrEqual(window.innerHeight);
    await expect(navigation.scrollHeight).toBeGreaterThan(navigation.clientHeight);
    // No name runs out of the column: a long one is cut, and the menu of its chat stays beside it.
    await expect(navigation.scrollWidth).toBeLessThanOrEqual(navigation.clientWidth);
    for (const row of within(list).getAllByRole("listitem")) {
      await expect(row.getBoundingClientRect().right).toBeLessThanOrEqual(navigation.getBoundingClientRect().right);
    }
    await expect(within(list).getAllByRole("button", { name: /^More actions for / })).toHaveLength(chats.length);
    await expect(smallText()).toEqual([]);
    await expect(backendRequests()).toEqual([]);
  },
};

/**
 * On a phone the navigation is a row above the page, which the chats run on in: each in one line, with whose it is
 * beside its name. The row scrolls sideways, and the page keeps the whole width of the screen.
 */
export const OnAPhone: Story = {
  globals: { viewport: { value: "mobile2" } },
  play: async ({ canvas }) => {
    const navigation = canvas.getByRole("navigation", { name: "Main" });
    const list = canvas.getByRole("list", { name: "Chats" });
    await expect(canvas.getByRole("main").offsetWidth).toBe(document.documentElement.clientWidth);
    await expect(document.documentElement.scrollWidth).toBe(document.documentElement.clientWidth);
    await expect(navigation.scrollWidth).toBeGreaterThan(navigation.clientWidth);
    // Every chat stands in the row, no taller than the links before it.
    const newChat = within(list).getByRole("link", { name: "New chat" }).getBoundingClientRect();
    for (const row of within(list).getAllByRole("listitem")) {
      const { top, height } = row.getBoundingClientRect();
      if (height === 0) continue;
      await expect(Math.abs(top - newChat.top)).toBeLessThanOrEqual(4);
      await expect(height).toBeLessThanOrEqual(newChat.height + 8);
    }
    await expect(smallText()).toEqual([]);
    await expect(backendRequests()).toEqual([]);
  },
};
