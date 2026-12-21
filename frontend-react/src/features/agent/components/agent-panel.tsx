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
import type { OperatorReference, ResourceReference } from "../protocol";
import type { ReplayPoint } from "../replay";
import { useAgentChat } from "../use-agent-chat";
import { ChatBody } from "./chat-body";
import { ShareChat } from "./share-chat";

/**
 * What the chat is called where it moves from one page to another, as from the start page into a workflow's editor:
 * the browser moves it from where it was to where it lands.
 */
export const chatTransitionName = "agent-chat";

export interface AgentPanelProps {
  workflowId: number;
  /**
   * What the workflow is to the person: a workflow of its own, or a session's draft, which the chat then calls the
   * session, whose graph it works on. By default, a workflow.
   */
  kind?: "workflow" | "session";
  /** The signed-in user. */
  userId: number;
  /** The chat to open first, by its id, as the one the user started on the start page. */
  chatId?: number;
  /** The warehouse the page chose for the user's executions, where the deployment has them. */
  warehouseId?: number;
  /** Told the computing unit the agent executes on, once it has chosen one, for the page to execute there too. */
  onUnit?: (computingUnitId: number) => void;
  /**
   * Makes of a file something the agent and a workflow can read, from the feature that keeps data: a dataset of the
   * user's. With it the chat takes a file, which then goes with the next message. Without it, it takes none.
   */
  attach?: (file: File) => Promise<ResourceReference>;
  /**
   * The operator of the workflow that the next message is about, as one the user asked the agent about from the
   * canvas, which the page keeps: it stands in the chat's box until it is sent or taken out, which `onAbout` is told.
   * Each new one shows the panel and puts the keyboard in the box.
   */
  about?: OperatorReference;
  onAbout?: (about: OperatorReference | undefined) => void;
  /** Selects an operator of the workflow on the canvas, as one a message is about, by its id. */
  onShowOperator?: (operatorId: string) => void;
  /**
   * Told where a replay of the chat stands, and that it is over, for the page to show the workflow as it was there.
   */
  onReplay?: (point: ReplayPoint | undefined) => void;
}

/**
 * A chat with the agent about the workflow, beside the canvas. The agent finds the user's datasets and models, builds
 * the workflow on the canvas, where everyone who has it open watches each operator arrive, executes it, and answers.
 * A chat is its starter's own until they share it, from here or from the list of chats: the people it is shared with
 * read it, or write in it too, and the agent answers each message in the name of whoever wrote it. The panel opens
 * the chat about the workflow that was written in last, of those the user may read. It is maximized over the canvas,
 * to read the chat at length, and restored beside it. An answer that is over is replayed from the chat, step by step,
 * and the page is told each step, to show the workflow as it was then.
 */
export function AgentPanel({
  workflowId,
  kind = "workflow",
  userId,
  chatId,
  warehouseId,
  onUnit,
  attach,
  about,
  onAbout,
  onShowOperator,
  onReplay,
}: AgentPanelProps) {
  const panel = useFloatingPanel({
    id: "workflow-agent",
    dock: "right",
    size: { width: 400, height: 640 },
    maximizable: true,
  });
  const chat = useAgentChat(workflowId, warehouseId, onUnit, chatId);
  const starting = chat.chatId === undefined;

  // A chat that the page was opened with is the one the user is in, and an operator they ask about is theirs to write
  // about: the panel shows, however they left it last.
  const { setMinimized } = panel;
  useEffect(() => {
    if (chatId !== undefined || about !== undefined) setMinimized(false);
  }, [chatId, about, setMinimized]);

  return (
    <FloatingPanel
      panel={panel}
      title="Agent"
      icon={SparklesIcon}
      transitionName={chatTransitionName}
      status={chat.working ? <span role="status">Working</span> : undefined}
      actions={
        <>
          {chat.chats.length > 1 && chat.chatId !== undefined && (
            <ChatChoice
              chats={chat.chats}
              chatId={chat.chatId}
              onOpen={chat.open}
            />
          )}
          {chat.resource && (
            <ShareChat
              chat={chat.resource}
              compact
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
      {/* Maximized, the chat reads as on its own page: in a column in the middle, at the page's size. */}
      <div className="flex h-full min-h-0 w-full flex-col">
        <ChatBody
          key={chat.chatId ?? "new"}
          chat={chat}
          userId={userId}
          attach={attach}
          about={about}
          onAbout={onAbout}
          onReplay={onReplay}
          size={panel.maximized ? "page" : "panel"}
          // Only an operator of this workflow is on this canvas, which a maximized chat covers: it is restored first,
          // for the operator to be seen.
          onShowOperator={
            onShowOperator &&
            (operator => {
              if (operator.workflowId !== workflowId) return;
              panel.setMaximized(false);
              onShowOperator(operator.operatorId);
            })
          }
          empty={
            <div className="flex min-h-72 flex-col justify-center gap-3 p-4 text-sm">
              <p className="font-medium">Ask the agent about this {kind}</p>
              <p className="text-muted-foreground">
                {kind === "session"
                  ? "It finds your datasets and models, adds operations on them here on the graph, executes them,"
                  : "It finds your datasets and models, builds the workflow here on the canvas, executes it,"}{" "}
                and tells you what it found. The chat is yours alone until you share it.
              </p>
            </div>
          }
        />
      </div>
    </FloatingPanel>
  );
}

function ChatChoice({
  chats,
  chatId,
  onOpen,
}: {
  chats: { id: number; title: string }[];
  chatId: number;
  onOpen: (chatId: number) => void;
}) {
  return (
    <Select
      value={String(chatId)}
      onValueChange={id => onOpen(Number(id))}>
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
            value={String(each.id)}>
            {each.title}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
