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
import { useMemo, useState } from "react";
import { chatModelsQuery, createChat, ownChatsKey } from "./api";
import type { ChatInfo, ResourceReference } from "./protocol";
import { type Turn, turnsOf } from "./turns";
import { useLiveChat } from "./use-live-chat";

/** A chat of the user's own, as the start page has it open. */
export interface OwnChat {
  /** The chat as the service last told it: none before the first message. */
  chat: ChatInfo | undefined;
  /** The models the deployment offers, and the one a new chat's agent thinks with. */
  models: string[];
  model: string | undefined;
  chooseModel: (model: string) => void;
  turns: Turn[];
  /** Whether the agent is answering. */
  working: boolean;
  /** Whether what is said reaches the service: there is no chat yet, or its socket is open. */
  connected: boolean;
  /** Says something in the chat, with what was picked to go with it. The first message starts the chat. */
  say: (content: string, references: ResourceReference[]) => void;
  stop: () => void;
  /** Why what was asked last was not done. */
  problem: string | undefined;
}

/**
 * The chat of the user's own that the start page has open: the one of this id, or, with none, the one their next
 * message starts, which `onStarted` is told of, for the page to name it in its address from then on. Such a chat has
 * no workflow until its agent starts one.
 */
export function useOwnChat(chatId: string | undefined, onStarted: (chatId: string) => void): OwnChat {
  const queryClient = useQueryClient();
  const { data: models = [] } = useQuery(chatModelsQuery());
  const [chosenModel, chooseModel] = useState<string>();
  const model = chosenModel ?? models.at(0);
  const { snapshot, client, sayFirst } = useLiveChat(chatId);

  const start = useMutation<ChatInfo, Error, { content: string; references: ResourceReference[] }>({
    mutationFn: async () => {
      const thinksWith = chosenModel ?? (await queryClient.fetchQuery(chatModelsQuery())).at(0);
      if (thinksWith === undefined) throw new Error("This deployment offers the agent no model.");
      return createChat(thinksWith);
    },
    onSuccess: (chat, { content, references }) => {
      sayFirst(chat.id, content, references);
      void queryClient.invalidateQueries({ queryKey: ownChatsKey });
      onStarted(chat.id);
    },
  });

  const turns = useMemo(() => turnsOf(snapshot.steps), [snapshot.steps]);
  const chat = chatId === undefined ? undefined : snapshot.chat;
  return {
    chat,
    models,
    model,
    chooseModel,
    turns,
    working: start.isPending || chat?.state === "GENERATING" || chat?.state === "STOPPING",
    connected: client === undefined || snapshot.connected,
    say: (content, references) => {
      if (client) client.say(content, references);
      else start.mutate({ content, references });
    },
    stop: () => client?.stop(),
    problem: start.error?.message ?? snapshot.problem,
  };
}
