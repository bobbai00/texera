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

import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { resourceListKey } from "@/components/resource/api";
import { accessLevelOf } from "@/lib/resource";
import { chatListsKey, tellChatLists } from "./api";
import { ChatClient, type ChatSnapshot } from "./chat-client";
import type { ChatInfo, ResourceReference } from "./protocol";

/** A chat that the page has open, live, as its socket tells it. */
export interface LiveChat {
  /** The chat as the service last told it, with every step: nothing while no chat is open. */
  snapshot: ChatSnapshot;
  /** The open chat's socket, to say something in it. None while no chat is open. */
  client: ChatClient | undefined;
  /**
   * Says a message in the chat of this id as soon as its socket is there: the first message of a chat that was just
   * started, which the page says once it opens the chat.
   */
  sayFirst: (chatId: number, content: string, references: ResourceReference[]) => void;
}

const noChat: ChatSnapshot = { connected: false, refused: false, steps: [] };
const never = () => () => {};

/**
 * The chat of this id, live: its socket stays open while the page has the chat open, and comes back when the
 * connection was away. What the socket tells of the chat that the lists of chats and of workflows hold too reaches
 * them from here: the name its first message gives it, what the user may do with it, and the workflow its agent
 * starts.
 *
 * @param warehouseId the warehouse the page chose for the user's executions, which the agent's go into too
 */
export function useLiveChat(chatId: number | undefined, warehouseId?: number): LiveChat {
  const queryClient = useQueryClient();
  /** The message that started a chat, to say in it once its socket is there. */
  const first = useRef<{ chatId: number; content: string; references: ResourceReference[]; warehouseId?: number }>(
    undefined
  );
  const client = useMemo(() => (chatId === undefined ? undefined : new ChatClient(chatId)), [chatId]);
  useEffect(() => {
    if (!client) return;
    client.connect();
    const started = first.current;
    if (started && started.chatId === chatId) {
      first.current = undefined;
      client.say(started.content, started.references, started.warehouseId);
    }
    return () => client.close();
  }, [client, chatId]);
  const snapshot = useSyncExternalStore(client?.subscribe ?? never, client?.snapshot ?? (() => noChat));

  // What a socket tells of a chat that the catalog keeps reaches the lists of chats from here, which hold the
  // catalog's word on it: its name, as after its first message names it, and what the user may do with it. The
  // service tells these as the catalog had them when it last asked, which is when the socket opens and at each
  // message: so the lists are set right by what a socket is told first, and by what it is told differently later,
  // and are then read again. What it only repeats may be older than what the lists hold, as after the chat was
  // renamed here, and is left at that. The workflow a chat's agent starts is new to the lists of workflows as well.
  const told = snapshot.chat;
  const before = useRef<Pick<ChatInfo, "id" | "title" | "workflowId" | "accessLevel">>(undefined);
  useEffect(() => {
    if (!told) return;
    const { id, title, workflowId, accessLevel } = told;
    const last = before.current?.id === id ? before.current : undefined;
    before.current = { id, title, workflowId, accessLevel };
    const news = last !== undefined && (last.title !== title || last.accessLevel !== accessLevel);
    const corrected =
      (last === undefined || news) &&
      tellChatLists(queryClient, id, { name: title, access: accessLevelOf(accessLevel) });
    const moved = last !== undefined && last.workflowId !== workflowId;
    if (news || corrected || moved) void queryClient.invalidateQueries({ queryKey: chatListsKey });
    if (moved) void queryClient.invalidateQueries({ queryKey: resourceListKey("workflow") });
  }, [told, queryClient]);

  return {
    snapshot,
    client,
    sayFirst: (id, content, references) => {
      first.current = { chatId: id, content, references, warehouseId };
    },
  };
}
