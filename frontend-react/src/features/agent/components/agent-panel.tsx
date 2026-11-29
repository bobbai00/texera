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

import { useMutation } from "@tanstack/react-query";
import { MessageSquarePlusIcon, SparklesIcon } from "lucide-react";
import { useState } from "react";
import { ErrorAlert } from "@/components/feedback/error-alert";
import { FloatingPanel } from "@/components/floating/floating-panel";
import { useFloatingPanel } from "@/components/floating/use-floating-panel";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { agentName, type ResourceReference, sameResource } from "../protocol";
import { useAgentChat } from "../use-agent-chat";
import { ChatComposer } from "./chat-composer";
import { ChatThread } from "./chat-thread";

export interface AgentPanelProps {
  workflowId: number;
  /** The signed-in user. */
  userId: number;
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
export function AgentPanel({ workflowId, userId, warehouseId, onUnit, attach }: AgentPanelProps) {
  const panel = useFloatingPanel({ id: "workflow-agent", dock: "right", size: { width: 400, height: 640 } });
  const chat = useAgentChat(workflowId, warehouseId, onUnit);
  /** The datasets and models picked from the agent's cards to go with the next message. */
  const [picked, setPicked] = useState<ResourceReference[]>([]);
  const { turns, working } = chat;

  function say(content: string) {
    chat.say(content, picked);
    setPicked([]);
  }
  function pick(resource: ResourceReference, on: boolean) {
    setPicked(current => [...current.filter(each => !sameResource(each, resource)), ...(on ? [resource] : [])]);
  }
  function open(chatId?: string) {
    chat.open(chatId);
    setPicked([]);
  }
  /** A file brought to the chat is picked to go with the next message, once it is something the agent can read. */
  const attaching = useMutation({
    mutationFn: (file: File) => {
      if (!attach) throw new Error("This chat takes no files.");
      return attach(file);
    },
    onSuccess: reference => pick(reference, true),
  });
  const problem = chat.problem ?? attaching.error;

  const starting = chat.chat === undefined;
  return (
    <FloatingPanel
      panel={panel}
      title="Agent"
      icon={SparklesIcon}
      status={working ? <span role="status">Working</span> : undefined}
      actions={
        <>
          {chat.chats.length > 1 && chat.chat && (
            <Select
              value={chat.chat.id}
              onValueChange={open}>
              <SelectTrigger
                size="sm"
                aria-label="Chat"
                className="mr-1 max-w-40">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {chat.chats.map(each => (
                  <SelectItem
                    key={each.id}
                    value={each.id}>
                    {each.title}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
          {!starting && (
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="New chat"
              title="Start a new chat"
              onClick={() => open()}>
              <MessageSquarePlusIcon />
            </Button>
          )}
        </>
      }>
      <div className="flex h-full min-h-72 flex-col">
        {turns.length === 0 ? (
          <div className="flex min-h-0 flex-1 flex-col justify-center gap-3 p-4 text-sm">
            <p className="font-medium">Ask the agent about this workflow</p>
            <p className="text-muted-foreground">
              It finds your datasets and models, builds the workflow here on the canvas, executes it, and tells you what
              it found. Everyone who has this workflow open sees this chat and can write in it.
            </p>
            {starting && chat.models.length > 1 && (
              <label className="flex items-center gap-2 text-muted-foreground">
                Model
                <Select
                  value={chat.model}
                  onValueChange={chat.chooseModel}>
                  <SelectTrigger
                    size="sm"
                    aria-label="Model">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {chat.models.map(model => (
                      <SelectItem
                        key={model}
                        value={model}>
                        {model}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </label>
            )}
          </div>
        ) : (
          <ChatThread
            turns={turns}
            agentName={agentName}
            userId={userId}
            picked={picked}
            onPick={pick}
            onAnswer={working || !chat.connected ? undefined : say}
          />
        )}
        {problem && (
          <div className="shrink-0 px-3 pb-2">
            <ErrorAlert error={problem} />
          </div>
        )}
        <ChatComposer
          picked={picked}
          onUnpick={resource => pick(resource, false)}
          onSay={say}
          working={working}
          answering={chat.chat?.turnOf && chat.chat.turnOf.uid !== userId ? chat.chat.turnOf.name : undefined}
          onStop={chat.stop}
          blocked={chat.connected ? undefined : "Connecting to the agent…"}
          onAttach={attach && (file => attaching.mutate(file))}
          attaching={attaching.isPending ? attaching.variables.name : undefined}
        />
      </div>
    </FloatingPanel>
  );
}
