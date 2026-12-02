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

import { useEffect } from "react";
import { isOwn } from "@/lib/resource";
import type { ResourceReference } from "../protocol";
import { useOwnChat } from "../use-own-chat";
import { chatTransitionName } from "./agent-panel";
import { ChatBody } from "./chat-body";
import { ModelChoice } from "./model-choice";
import { ShareChat } from "./share-chat";
import { StartDeck } from "./start-deck";

export interface StartChatProps {
  /** The chat that is open, by its id: none for a new one, which the first message starts. */
  chatId?: number;
  /** The signed-in user. */
  userId: number;
  userName: string;
  /** Told the chat that the first message started, for the page to name it in its address. */
  onStarted: (chatId: number) => void;
  /** Told the workflow that the chat's agent started, for the page to move to it, the chat with it. */
  onWorkflow: (chatId: number, workflowId: number) => void;
  /**
   * Makes of a file something the agent and a workflow can read, from the feature that keeps data: a dataset of the
   * user's. With it the chat takes a file, which then goes with the next message.
   */
  attach?: (file: File) => Promise<ResourceReference>;
}

/** Good morning, afternoon or evening, as the hour has it. */
function greetingAt(hour: number): string {
  return hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";
}

/**
 * Where people land: a chat with the agent. Before the first message the user's datasets, models, workflows and
 * recent chats roll on four cards over the box. The agent finds data and models and shows them as cards, which the
 * user picks for their next message. Once it starts a workflow, the page moves to that workflow, and the chat with it.
 * A chat that is open says its name, whose it is when it is someone else's, and is shared from its header: the
 * navigation beside the page lists the chats and starts a new one. The chat has the page to itself, so it is read in a
 * wide column, in the page's size of text.
 */
export function StartChat({ chatId, userId, userName, onStarted, onWorkflow, attach }: StartChatProps) {
  const chat = useOwnChat(chatId, onStarted);
  const workflowId = chat.chat?.workflowId;
  useEffect(() => {
    if (chatId !== undefined && workflowId !== undefined) onWorkflow(chatId, workflowId);
  }, [chatId, workflowId, onWorkflow]);

  const firstName = userName.split(/[\s.@]/)[0] || "there";
  return (
    <section
      aria-label="Agent"
      style={{ viewTransitionName: chatTransitionName }}
      className="mx-auto flex h-full w-full max-w-5xl flex-col bg-background px-4 pb-4">
      {chatId !== undefined && (
        <header className="flex h-12 shrink-0 items-center gap-2 border-b">
          <h1 className="min-w-0 truncate font-medium">{chat.resource?.name ?? "Chat"}</h1>
          {chat.resource && !isOwn(chat.resource) && (
            <span className="shrink-0 text-sm text-muted-foreground">by {chat.resource.owner}</span>
          )}
          <span className="flex-1" />
          {chat.working && (
            <span
              role="status"
              className="text-sm text-muted-foreground">
              Working
            </span>
          )}
          {chat.resource && <ShareChat chat={chat.resource} />}
        </header>
      )}
      <div className="min-h-0 flex-1">
        <ChatBody
          key={chatId ?? "new"}
          chat={chat}
          userId={userId}
          attach={attach}
          gathered
          size="page"
          empty={
            <div className="flex flex-col items-center gap-6">
              <h1 className="text-2xl font-semibold tracking-tight">
                {greetingAt(new Date().getHours())}, {firstName}
              </h1>
              {chatId === undefined && <StartDeck />}
              <ModelChoice
                models={chat.models}
                model={chat.model}
                onChoose={chat.chooseModel}
              />
            </div>
          }
        />
      </div>
    </section>
  );
}
