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

// The calls the app makes about the chats with the agent (the Agent Service's chat-routes.ts), and the models an
// agent can be given, which the Access Control Service lists from the deployment's model gateway.

import { queryOptions } from "@tanstack/react-query";
import { api } from "@/lib/api-client";
import type { ChatInfo } from "./protocol";

/** The key every query about a workflow's chats starts with. */
export const chatsKey = (workflowId: number) => ["workflow-chats", workflowId] as const;

/** The key of the chats the user started. */
export const ownChatsKey = ["own-chats"] as const;

/** A workflow's chats, oldest first. They are everyone's who may open the workflow. */
export function chatListQuery(workflowId: number) {
  return queryOptions({
    queryKey: chatsKey(workflowId),
    queryFn: async () => (await api<{ chats: ChatInfo[] }>("/agents/chats", { query: { workflowId } })).chats,
  });
}

/** The chats the user started, newest first: on the start page, and in the editor of a workflow. */
export function ownChatsQuery() {
  return queryOptions({
    queryKey: ownChatsKey,
    queryFn: async () => (await api<{ chats: ChatInfo[] }>("/agents/chats")).chats.toReversed(),
  });
}

/**
 * Starts a chat with an agent that thinks with this model: a chat of a workflow, or, with none, a chat of the user's
 * own, whose agent starts a workflow when asked to build one.
 */
export function createChat(modelType: string, workflowId?: number): Promise<ChatInfo> {
  return api<ChatInfo>("/agents/chats", {
    method: "POST",
    json: { modelType, ...(workflowId !== undefined && { workflowId }) },
  });
}

/** Ends a chat, for everyone. Only whoever started it may. */
export function deleteChat(chatId: string): Promise<void> {
  return api(`/agents/chats/${chatId}`, { method: "DELETE", responseType: "void" });
}

/** The models this deployment offers an agent, by their ids, in the order the deployment lists them. */
export function chatModelsQuery() {
  return queryOptions({
    queryKey: ["chat-models"],
    queryFn: async () => (await api<{ data: { id: string }[] }>("/models")).data.map(model => model.id),
    staleTime: 5 * 60_000,
  });
}
