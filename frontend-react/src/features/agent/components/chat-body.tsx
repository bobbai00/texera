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
import { type ReactNode, useState } from "react";
import { ErrorAlert } from "@/components/feedback/error-alert";
import { can, type Resource } from "@/lib/resource";
import { cn } from "cn";
import { agentName, type ChatInfo, type ResourceReference, sameResource } from "../protocol";
import type { Turn } from "../turns";
import { ChatComposer } from "./chat-composer";
import { ChatThread } from "./chat-thread";

/** What a chat body shows and does, from the hook that keeps the chat open. */
export interface ChatBodyChat {
  chat: ChatInfo | undefined;
  /** The chat as the resource it is, which says what the user may do in it: none before the chat is known. */
  resource: Resource | undefined;
  turns: Turn[];
  working: boolean;
  connected: boolean;
  /** Whether the service refused the chat's socket, as for a chat that is not there for this person. */
  refused: boolean;
  say: (content: string, references: ResourceReference[]) => void;
  stop: () => void;
  problem: string | undefined;
}

export interface ChatBodyProps {
  chat: ChatBodyChat;
  /** The signed-in user. */
  userId: number;
  /** What shows before the first message, above the box. */
  empty: ReactNode;
  /**
   * Whether what shows before the first message and the box stand together in the middle, as on the start page, or
   * the box stays at the bottom, as in a panel.
   */
  gathered?: boolean;
  /**
   * Makes of a file something the agent and a workflow can read, from the feature that keeps data: a dataset of the
   * user's. With it the chat takes a file, which then goes with the next message. Without it, it takes none.
   */
  attach?: (file: File) => Promise<ResourceReference>;
}

/**
 * A chat with the agent: its messages and the agent's answers, with the datasets and models it found as cards, and the
 * box to write in. A card's button, or a file brought to the chat, puts a dataset or a model with the next message.
 * Someone the chat is shared with only to read watches it: the box is closed to them, and nothing is theirs to pick
 * or to answer.
 */
export function ChatBody({ chat, userId, empty, gathered = false, attach }: ChatBodyProps) {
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
  /** A file brought to the chat is picked to go with the next message, once it is something the agent can read. */
  const attaching = useMutation({
    mutationFn: (file: File) => {
      if (!attach) throw new Error("This chat takes no files.");
      return attach(file);
    },
    onSuccess: reference => pick(reference, true),
  });
  const problem = chat.problem ?? attaching.error;
  const starting = turns.length === 0;
  /** Whether the person may only read the chat, as the catalog says: writing in it, and stopping its agent, take more. */
  const reading = chat.resource !== undefined && !can(chat.resource, "edit");
  // The box is closed to someone who may only read, and on a chat the service refused: why that is, it has said.
  const closed = reading
    ? "You can read this chat but not write in it."
    : chat.refused
      ? "Nothing can be said in this chat."
      : undefined;

  return (
    <div className={cn("flex h-full min-h-0 flex-col", gathered && starting && "justify-center gap-6")}>
      {starting ? (
        <div className={cn("flex min-h-0 flex-col justify-center", !gathered && "flex-1")}>{empty}</div>
      ) : (
        <ChatThread
          turns={turns}
          agentName={agentName}
          userId={userId}
          picked={picked}
          onPick={reading ? undefined : pick}
          onAnswer={working || !chat.connected || reading ? undefined : say}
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
        closed={closed}
        onAttach={attach && (file => attaching.mutate(file))}
        attaching={attaching.isPending ? attaching.variables.name : undefined}
      />
    </div>
  );
}
