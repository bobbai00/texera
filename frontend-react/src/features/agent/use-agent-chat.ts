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

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { chatListQuery, chatModelsQuery, chatsKey, createChat } from "./api";
import { ChatClient, type ChatSnapshot } from "./chat-client";
import type { ChatInfo, ResourceReference } from "./protocol";
import { type Turn, turnsOf } from "./turns";

/** A workflow's chat with the agent, as the page has it open. */
export interface AgentChat {
  /** The workflow's chats, oldest first: everyone's who may open the workflow. */
  chats: ChatInfo[];
  /** The chat that is open, as the service last told it. None before the first message of a new one. */
  chat: ChatInfo | undefined;
  /** Opens another of the workflow's chats, or, with no id, a new one, which the first message starts. */
  open: (chatId?: string) => void;
  /** The models the deployment offers, and the one a new chat's agent thinks with. */
  models: string[];
  model: string | undefined;
  chooseModel: (model: string) => void;
  /** The chat, turn by turn. */
  turns: Turn[];
  /** Whether the agent is answering someone. */
  working: boolean;
  /** Whether what is said reaches the service: there is no chat yet, or its socket is open. */
  connected: boolean;
  /** Says something in the chat, with what was picked to go with it. The first message of a new chat starts it. */
  say: (content: string, references: ResourceReference[]) => void;
  stop: () => void;
  /** Why what was asked last was not done. */
  problem: string | undefined;
}

const noChat: ChatSnapshot = { connected: false, steps: [] };
const never = () => () => {};

/** How often the workflow's chats are listed again, to find one that someone else started. */
const listEveryMs = 15_000;

/**
 * The chat of a workflow that the page has open: the newest of its chats, unless the user opened another or asked for
 * a new one. The chat's socket stays open while the page is.
 *
 * @param warehouseId the warehouse the page chose for the user's executions, which the agent's go into too
 * @param onUnit told the computing unit the agent executes on, once it has chosen one, for the page to follow
 */
export function useAgentChat(
  workflowId: number,
  warehouseId: number | undefined,
  onUnit?: (computingUnitId: number) => void
): AgentChat {
  const queryClient = useQueryClient();
  const { data: chats = [] } = useQuery({ ...chatListQuery(workflowId), refetchInterval: listEveryMs });
  const { data: models = [] } = useQuery(chatModelsQuery());
  const [chosenModel, chooseModel] = useState<string>();
  const model = chosenModel ?? models.at(0);
  /** The chat the user opened: one by its id, or a new one, with no id yet. Until they say, the newest there is. */
  const [opened, setOpened] = useState<{ chatId: string | undefined }>();
  const chatId =
    opened && opened.chatId === undefined
      ? undefined
      : (chats.find(chat => chat.id === opened?.chatId)?.id ?? chats.at(-1)?.id);

  /** The message that started a chat, to say in it once its socket is there. */
  const first = useRef<{ chatId: string; content: string; references: ResourceReference[]; warehouseId?: number }>(
    undefined
  );
  const client = useMemo(
    () => (chatId === undefined ? undefined : new ChatClient(workflowId, chatId)),
    [workflowId, chatId]
  );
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

  /**
   * Finds where a message that has no chat yet belongs, and says it there. Someone quick may write before the page
   * has heard of the workflow's chats or of the models: both are waited for, so that their message goes into the
   * chat a teammate started, if there is one and they asked for no new one, and a new chat has a model.
   */
  const start = useMutation<ChatInfo, Error, { content: string; references: ResourceReference[] }>({
    mutationFn: async () => {
      const newest = opened ? undefined : (await queryClient.fetchQuery(chatListQuery(workflowId))).at(-1);
      if (newest) return newest;
      const thinksWith = chosenModel ?? (await queryClient.fetchQuery(chatModelsQuery())).at(0);
      if (thinksWith === undefined) throw new Error("This deployment offers the agent no model.");
      return createChat(workflowId, thinksWith);
    },
    onSuccess: (chat, { content, references }) => {
      first.current = { chatId: chat.id, content, references, warehouseId };
      queryClient.setQueryData<ChatInfo[]>(chatsKey(workflowId), (listed = []) =>
        listed.some(each => each.id === chat.id) ? listed : [...listed, chat]
      );
      setOpened({ chatId: chat.id });
    },
  });

  // The page executes where the agent does, so that the execution the agent starts is the one on the canvas.
  const unit = snapshot.chat?.computingUnitId;
  useEffect(() => {
    if (unit !== undefined) onUnit?.(unit);
  }, [unit, onUnit]);

  const turns = useMemo(() => turnsOf(snapshot.steps), [snapshot.steps]);
  const chat = snapshot.chat ?? chats.find(each => each.id === chatId);
  return {
    // The chat that is open is listed as its socket last told it: its title comes with its first message.
    chats: chats.map(each => (each.id === chat?.id ? chat : each)),
    chat,
    open: id => setOpened({ chatId: id }),
    models,
    model,
    chooseModel,
    turns,
    working: start.isPending || chat?.state === "GENERATING" || chat?.state === "STOPPING",
    connected: client === undefined || snapshot.connected,
    say: (content, references) => {
      if (client) client.say(content, references, warehouseId);
      else start.mutate({ content, references });
    },
    stop: () => client?.stop(),
    problem: start.error?.message ?? snapshot.problem,
  };
}
