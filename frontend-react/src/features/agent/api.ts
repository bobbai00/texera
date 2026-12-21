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

// The calls the app makes about the chats with the agent. A chat is a conversation of the catalog, a resource like
// any other: it is started, listed and deleted there (components/resource/catalog.ts), and renamed and shared as every
// resource is (components/resource/api.ts). The Agent Service keeps a chat's socket and nothing else (chat-client.ts).
// The models an agent can be given are listed by the Access Control Service, from the deployment's model gateway.

import { type InfiniteData, infiniteQueryOptions, type QueryClient, queryOptions } from "@tanstack/react-query";
import { fromCatalogResource, resourceListKey } from "@/components/resource/api";
import {
  type Conversation,
  createConversation,
  deleteConversation,
  listConversations,
} from "@/components/resource/catalog";
import { api } from "@/lib/api-client";
import { accessLevelOf, type Resource, type ResourceDeletion } from "@/lib/resource";
import type { ChatInfo } from "./protocol";

/** A chat with the agent, as the catalog keeps it: a resource, with what a chat adds to one. */
export interface Chat extends Resource {
  kind: "conversation";
  /** The model its agent thinks with. */
  modelType: string;
  /** The workflow it is about, once it has one: the one its agent started, or the one it was started in. */
  workflowId?: number;
  /** The session it was started in, for a chat started on a session's page: its workflow is the session's draft. */
  sessionId?: number;
  /** When someone last wrote in it, or, while nobody has, when it was started. In epoch milliseconds. */
  lastActiveAt: number;
}

/** A part of a list of chats, and where the next part starts, if there is one. */
export interface ListedChats {
  chats: Chat[];
  next?: string;
}

function fromConversation(conversation: Conversation): Chat {
  const { modelType, workflow, lastMessageTime } = conversation;
  const resource = fromCatalogResource({ ...conversation, kind: "conversation" });
  return {
    ...resource,
    kind: "conversation",
    modelType,
    ...(workflow && { workflowId: workflow.rid }),
    ...(workflow?.kind === "session" && { sessionId: workflow.rid }),
    lastActiveAt: lastMessageTime === undefined ? resource.createdAt : Date.parse(lastMessageTime),
  };
}

/** The key every list of chats starts with: the lists of the kind, which whatever changes a chat reads again. */
export const chatListsKey = resourceListKey("conversation");

/** A list of chats is read this many at a time. */
const pageSize = 20;

/** Which chats a list holds: all the user may read, those in one project, or those about one workflow. */
export interface ChatListFilter {
  /** The id of the workflow the chats are about. */
  workflowId?: number;
  /** The id of the project the chats are in: the user's working project. */
  project?: number;
}

/**
 * The chats the user may read, their own and those others shared with them, the one written in last first, a part
 * at a time: all of them, only those in one project, or only those about one workflow.
 */
export function chatListQuery({ workflowId, project }: ChatListFilter = {}) {
  return infiniteQueryOptions({
    queryKey: [
      ...chatListsKey,
      { ...(workflowId !== undefined && { workflowId }), ...(project !== undefined && { project }) },
    ],
    queryFn: async ({ pageParam: cursor, signal }): Promise<ListedChats> => {
      const { data } = await listConversations({
        query: {
          ...(workflowId !== undefined && { workflow: workflowId }),
          ...(project !== undefined && { project }),
          limit: pageSize,
          cursor,
        },
        signal,
        throwOnError: true,
      });
      return {
        chats: data.items.map(fromConversation),
        ...(data.nextCursor !== undefined && { next: data.nextCursor }),
      };
    },
    initialPageParam: undefined as string | undefined,
    // No further than a part that brings nothing, whatever the catalog says of more.
    getNextPageParam: (last: ListedChats) => (last.chats.length > 0 ? last.next : undefined),
  });
}

/** Every chat of the parts of a list that were read, first to last. */
export function chatsIn(listed: InfiniteData<ListedChats> | undefined): Chat[] {
  return listed?.pages.flatMap(page => page.chats) ?? [];
}

/**
 * Starts a chat with an agent that thinks with this model: a chat about a workflow, or, with none, one whose agent
 * starts a workflow when asked to build one. It is the user's own until they share it. In a project, the chat is in
 * it, and so is whatever its agent makes.
 */
export async function createChat(
  modelType: string,
  { workflowId, project }: { workflowId?: number; project?: number } = {}
): Promise<Chat> {
  const { data } = await createConversation({
    body: { modelType, ...(workflowId !== undefined && { workflow: workflowId }) },
    headers: project === undefined ? {} : { "Texera-Project": project },
    throwOnError: true,
  });
  return fromConversation(data);
}

/** Deleting a chat, for everyone, which only its owner may. */
export const chatDeletion: ResourceDeletion = {
  run: async id => {
    await deleteConversation({ path: { rid: id }, throwOnError: true });
  },
  consequence:
    "Its messages are deleted too. What it made, such as a workflow, stays, but is no longer shared through this chat.",
};

/**
 * Tells every list of chats what a chat is called now, or what the user may do with it now, where the lists hold
 * something else. They hold the catalog's word, which is a moment behind when a chat's socket tells of a change, or
 * when the user has just typed a name.
 *
 * @returns whether any list held something else
 */
export function tellChatLists(
  queryClient: QueryClient,
  chatId: number,
  now: Partial<Pick<Chat, "name" | "access">>
): boolean {
  let told = false;
  /** What of the chat is told, each with what it is now. */
  const news = (Object.entries(now) as [keyof typeof now, string | undefined][]).filter(
    ([, value]) => value !== undefined
  );
  queryClient.setQueriesData<InfiniteData<ListedChats>>({ queryKey: chatListsKey }, listed => {
    // A list is told only where it holds something else: it keeps what it has, and whoever reads it is not woken.
    const stale = (chat: Chat) => chat.id === chatId && news.some(([what, value]) => chat[what] !== value);
    if (!chatsIn(listed).some(stale)) return listed;
    told = true;
    return (
      listed && {
        ...listed,
        pages: listed.pages.map(page => ({
          ...page,
          chats: page.chats.map(chat => (stale(chat) ? { ...chat, ...Object.fromEntries(news) } : chat)),
        })),
      }
    );
  });
  return told;
}

/**
 * The chat a socket tells, as the resource it is. The lists of chats hold the catalog's own word on a chat, which is
 * what the app goes by: this stands in for it while no list has the chat.
 */
export function chatResource(chat: ChatInfo): Resource {
  return {
    kind: "conversation",
    id: chat.id,
    name: chat.title,
    description: "",
    owner: chat.createdBy.name,
    createdAt: chat.createdAt,
    access: accessLevelOf(chat.accessLevel),
  };
}

/** The models this deployment offers an agent, by their ids, in the order the deployment lists them. */
export function chatModelsQuery() {
  return queryOptions({
    queryKey: ["chat-models"],
    queryFn: async () => (await api<{ data: { id: string }[] }>("/models")).data.map(model => model.id),
    staleTime: 5 * 60_000,
  });
}
