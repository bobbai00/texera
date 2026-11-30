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

import { MessageSquarePlusIcon, SparklesIcon } from "lucide-react";
import { useEffect } from "react";
import { FloatingPanel } from "@/components/floating/floating-panel";
import { useFloatingPanel } from "@/components/floating/use-floating-panel";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import type { ResourceReference } from "../protocol";
import { useAgentChat } from "../use-agent-chat";
import { ChatBody } from "./chat-body";
import { ModelChoice } from "./model-choice";

/**
 * What the chat is called where it moves from one page to another, as from the start page into a workflow's editor:
 * the browser moves it from where it was to where it lands.
 */
export const chatTransitionName = "agent-chat";

export interface AgentPanelProps {
  workflowId: number;
  /** The signed-in user. */
  userId: number;
  /** The chat to open first, by its id, as the one the user started on the start page. */
  chatId?: string;
  /** The warehouse the page chose for the user's executions, where the deployment has them. */
  warehouseId?: number;
  /** Told the computing unit the agent executes on, once it has chosen one, for the page to execute there too. */
  onUnit?: (computingUnitId: number) => void;
  /**
   * Makes of a file something the agent and a workflow can read, from the feature that keeps data: a dataset of the
   * user's. With it the chat takes a file, which then goes with the next message. Without it, it takes none.
   */
  attach?: (file: File) => Promise<ResourceReference>;
}

/**
 * The workflow's chat with the agent, beside the canvas. The agent finds the user's datasets and models, builds the
 * workflow on the canvas, where everyone who has it open watches each operator arrive, executes it, and answers.
 * The chat is the workflow's: everyone who may open the workflow reads it and writes in it, and the agent answers
 * each message in the name of whoever wrote it.
 */
export function AgentPanel({ workflowId, userId, chatId, warehouseId, onUnit, attach }: AgentPanelProps) {
  const panel = useFloatingPanel({ id: "workflow-agent", dock: "right", size: { width: 400, height: 640 } });
  const chat = useAgentChat(workflowId, warehouseId, onUnit, chatId);
  const starting = chat.chat === undefined;

  // A chat that the page was opened with is the one the user is in: its panel shows, however they left it last.
  const { setMinimized } = panel;
  useEffect(() => {
    if (chatId !== undefined) setMinimized(false);
  }, [chatId, setMinimized]);

  return (
    <FloatingPanel
      panel={panel}
      title="Agent"
      icon={SparklesIcon}
      transitionName={chatTransitionName}
      status={chat.working ? <span role="status">Working</span> : undefined}
      actions={
        <>
          {chat.chats.length > 1 && chat.chat && (
            <ChatChoice
              chats={chat.chats}
              chatId={chat.chat.id}
              onOpen={chat.open}
            />
          )}
          {!starting && (
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="New chat"
              title="Start a new chat"
              onClick={() => chat.open()}>
              <MessageSquarePlusIcon />
            </Button>
          )}
        </>
      }>
      <ChatBody
        key={chat.chat?.id ?? "new"}
        chat={chat}
        userId={userId}
        attach={attach}
        empty={
          <div className="flex min-h-72 flex-col justify-center gap-3 p-4 text-sm">
            <p className="font-medium">Ask the agent about this workflow</p>
            <p className="text-muted-foreground">
              It finds your datasets and models, builds the workflow here on the canvas, executes it, and tells you what
              it found. Everyone who has this workflow open sees this chat and can write in it.
            </p>
            {starting && (
              <ModelChoice
                models={chat.models}
                model={chat.model}
                onChoose={chat.chooseModel}
              />
            )}
          </div>
        }
      />
    </FloatingPanel>
  );
}

function ChatChoice({
  chats,
  chatId,
  onOpen,
}: {
  chats: { id: string; title: string }[];
  chatId: string;
  onOpen: (chatId: string) => void;
}) {
  return (
    <Select
      value={chatId}
      onValueChange={onOpen}>
      <SelectTrigger
        size="sm"
        aria-label="Chat"
        className="mr-1 max-w-40">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {chats.map(each => (
          <SelectItem
            key={each.id}
            value={each.id}>
            {each.title}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
