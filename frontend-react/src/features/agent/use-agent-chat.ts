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

import { type InfiniteData, useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { useWorkingProject } from "@/components/resource/working-project";
import { can, type Resource } from "@/lib/resource";
import {
  type Chat,
  chatListQuery,
  chatListsKey,
  chatModelsQuery,
  chatResource,
  chatsIn,
  createChat,
  type ListedChats,
} from "./api";
import type { ChatInfo, ChatStep, Reference } from "./protocol";
import { useLiveChat } from "./use-live-chat";

/** A workflow's chat with the agent, as the page has it open. */
export interface AgentChat {
  /**
   * The chats about the workflow that the user may read, their own and those shared with them, the one written in
   * last first: each by its id and its name.
   */
  chats: { id: number; title: string }[];
  /** The chat that is open, by its id. None before the first message of a new one. */
  chatId: number | undefined;
  /** The chat that is open, as its socket last told it: none until the service has told it. */
  chat: ChatInfo | undefined;
  /**
   * The chat that is open, as the resource it is: its name, its owner and what the user may do with it. The catalog
   * says these, so they are as the list of the workflow's chats holds them, which a change of who the chat is shared
   * with reaches first; while the list has no such chat, they are as the socket told them when it opened.
   */
  resource: Resource | undefined;
  /** Opens another of the workflow's chats, or, with no id, a new one, which the first message starts. */
  open: (chatId?: number) => void;
  /** The models the deployment offers. */
  models: string[];
  /** The model the chat's agent thinks with: the open chat's own, or the one a new chat is started with. */
  model: string | undefined;
  /** Chooses the model a new chat is started with. None for a chat that is there: its model is its own. */
  chooseModel: ((model: string) => void) | undefined;
  /** Every step of the chat, as its socket told them: the people's messages and the steps of the agent's answers. */
  steps: ChatStep[];
  /** Whether the agent is answering someone. */
  working: boolean;
  /** Whether what is said reaches the service: there is no chat yet, or its socket is open. */
  connected: boolean;
  /** Whether the service refused the chat's socket, as for a chat that is not there for this person any more. */
  refused: boolean;
  /** Says something in the chat, with what was picked to go with it. The first message of a new chat starts it. */
  say: (content: string, references: Reference[]) => void;
  stop: () => void;
  /** Takes the user's pick of what the agent waits on them for (the chat's `asking`), by its place among the options. */
  decide: (id: string, option: number) => void;
  /** Why what was asked last was not done. */
  problem: string | undefined;
}

/** How often the workflow's chats are listed again, to find one that someone else shared or started. */
const listEveryMs = 15_000;

/**
 * The chat about a workflow that the page has open: the one the page was opened with, as when the person comes from
 * the chat they started on the start page, or else the one written in last of those the user may read, unless they
 * opened another or asked for a new one. The chat's socket stays open while the page is.
 *
 * @param warehouseId the warehouse the page chose for the user's executions, which the agent's go into too
 * @param onUnit told the computing unit the agent executes on, once it has chosen one, for the page to follow
 * @param openWith the chat to open first, by its id
 */
export function useAgentChat(
  workflowId: number,
  warehouseId: number | undefined,
  onUnit?: (computingUnitId: number) => void,
  openWith?: number
): AgentChat {
  const queryClient = useQueryClient();
  // A chat started here goes into the project the user works in, as whatever they make on a page does.
  const working = useWorkingProject();
  const { data: listed } = useInfiniteQuery({ ...chatListQuery({ workflowId }), refetchInterval: listEveryMs });
  const chats = useMemo(() => chatsIn(listed), [listed]);
  const { data: models = [] } = useQuery(chatModelsQuery());
  const [chosenModel, chooseModel] = useState<string>();
  const model = chosenModel ?? models.at(0);
  /**
   * The chat the user opened: one by its id, or a new one, with no id yet. Until they say, the one the page was opened
   * with, or else the one written in last. The one the page was opened with is opened before the list has it: it may
   * be the chat that just became the workflow's.
   */
  const [opened, setOpened] = useState<{ chatId: number | undefined } | undefined>(
    openWith === undefined ? undefined : { chatId: openWith }
  );
  const chatId =
    opened && opened.chatId === undefined
      ? undefined
      : opened?.chatId === openWith && openWith !== undefined
        ? openWith
        : (chats.find(chat => chat.id === opened?.chatId)?.id ?? chats.at(0)?.id);
  const { snapshot, client, sayFirst } = useLiveChat(chatId, warehouseId);
  // A chat the page was opened with that is about another workflow, as an old address names it, is not this page's:
  // the page opens the workflow's own instead, as soon as the chat says whose it is.
  const foreign = snapshot.chat !== undefined && snapshot.chat.workflowId !== workflowId;
  if (foreign && chatId === openWith && opened?.chatId === openWith) setOpened(undefined);

  /**
   * Finds where a message that has no chat yet belongs, and says it there. Someone quick may write before the page
   * has heard of the workflow's chats or of the models: both are waited for, so that their message goes into the
   * chat a teammate shared with them to write in, if there is one and they asked for no new one, and a new chat has
   * a model.
   */
  const start = useMutation<Chat, Error, { content: string; references: Reference[] }>({
    mutationFn: async () => {
      const known = opened ? [] : chatsIn(await queryClient.fetchInfiniteQuery(chatListQuery({ workflowId })));
      const newest = known.find(chat => can(chat, "edit"));
      if (newest) return newest;
      const thinksWith = chosenModel ?? (await queryClient.fetchQuery(chatModelsQuery())).at(0);
      if (thinksWith === undefined) throw new Error("This deployment offers the agent no model.");
      return createChat(thinksWith, { workflowId, project: working?.id });
    },
    onSuccess: (chat, { content, references }) => {
      sayFirst(chat.id, content, references);
      // The list has the chat at once, for the page to open it, and every list of chats is read again.
      queryClient.setQueryData<InfiniteData<ListedChats>>(chatListQuery({ workflowId }).queryKey, lists => {
        if (chatsIn(lists).some(each => each.id === chat.id)) return lists;
        const [newest = { chats: [] }, ...older] = lists?.pages ?? [];
        return {
          pages: [{ ...newest, chats: [chat, ...newest.chats] }, ...older],
          pageParams: lists?.pageParams ?? [undefined],
        };
      });
      void queryClient.invalidateQueries({ queryKey: chatListsKey });
      setOpened({ chatId: chat.id });
    },
  });

  // The page executes where the agent does, so that the execution the agent starts is the one on the canvas.
  const unit = snapshot.chat?.computingUnitId;
  useEffect(() => {
    if (unit !== undefined) onUnit?.(unit);
  }, [unit, onUnit]);

  const chat = chatId === undefined ? undefined : snapshot.chat;
  const resource = chats.find(each => each.id === chatId) ?? (chat && chatResource(chat));
  const choices = chats.map(({ id, name }) => ({ id, title: name }));
  return {
    // A chat that became the workflow's since the list was read is listed too, as its socket tells it.
    chats:
      chat && !choices.some(each => each.id === chat.id) ? [{ id: chat.id, title: chat.title }, ...choices] : choices,
    chatId,
    chat,
    resource,
    open: id => setOpened({ chatId: id }),
    models,
    model: chatId === undefined ? model : chat?.modelType,
    chooseModel: chatId === undefined ? chooseModel : undefined,
    steps: snapshot.steps,
    working: start.isPending || chat?.state === "GENERATING" || chat?.state === "STOPPING",
    connected: client === undefined || snapshot.connected,
    refused: snapshot.refused,
    say: (content, references) => {
      if (client) client.say(content, references, warehouseId);
      else start.mutate({ content, references });
    },
    stop: () => client?.stop(),
    decide: (id, option) => client?.decide(id, option),
    problem: start.error?.message ?? snapshot.problem,
  };
}
