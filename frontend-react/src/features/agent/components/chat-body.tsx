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
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { ErrorAlert } from "@/components/feedback/error-alert";
import { can, type Resource } from "@/lib/resource";
import { cn } from "cn";
import { useAgentMode } from "../mode";
import {
  agentName,
  type ChatInfo,
  type ChatStep,
  type OperatorReference,
  type Reference,
  type ResourceReference,
  sameResource,
} from "../protocol";
import { playedAt, type ReplayPoint, replayPoint } from "../replay";
import { resourcesOf, turnsOf } from "../turns";
import { ChatComposer } from "./chat-composer";
import type { ChatSize } from "./chat-size";
import { ChatThread } from "./chat-thread";
import { ReplayBar } from "./replay-bar";

/** What a chat body shows and does, from the hook that keeps the chat open. */
export interface ChatBodyChat {
  chat: ChatInfo | undefined;
  /** The chat as the resource it is, which says what the user may do in it: none before the chat is known. */
  resource: Resource | undefined;
  /** The chat's steps, first to last: each person's message, and each step of the agent's answers. */
  steps: ChatStep[];
  working: boolean;
  connected: boolean;
  /** Whether the service refused the chat's socket, as for a chat that is not there for this person. */
  refused: boolean;
  say: (content: string, references: Reference[]) => void;
  stop: () => void;
  /** Takes the user's pick of what the agent waits on them for, by its place among the options. */
  decide: (id: string, option: number) => void;
  /** The models the deployment offers, the one the chat's agent thinks with, and what chooses it for a new chat. */
  models: string[];
  model: string | undefined;
  chooseModel?: (model: string) => void;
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
   * Where the chat is drawn, which says how roomy it is: on a page of its own, as the start page's chat, or in a panel
   * beside the canvas, as it is unless it says otherwise.
   */
  size?: ChatSize;
  /**
   * Makes of a file something the agent and a workflow can read, from the feature that keeps data: a dataset of the
   * user's. With it the chat takes a file, which then goes with the next message. Without it, it takes none.
   */
  attach?: (file: File) => Promise<ResourceReference>;
  /**
   * The operator of the workflow that the next message is about, as one the person asked the agent about from the
   * canvas: it stands in the box until it is sent or taken out, which `onAbout` is told. Each new one puts the keyboard
   * in the box.
   */
  about?: OperatorReference;
  onAbout?: (about: OperatorReference | undefined) => void;
  /**
   * What the answer under way waits on a person for outside the chat, as an execution that is to be approved, from the
   * feature that knows of it: it stands at the end of the answer.
   */
  waiting?: ReactNode;
  /** Selects an operator that a message is about on the canvas, where the page has one. */
  onShowOperator?: (operator: OperatorReference) => void;
  /**
   * Told where a replay of the chat stands, and that it is over: for a page that shows the chat's workflow to show it
   * as it was there.
   */
  onReplay?: (point: ReplayPoint | undefined) => void;
}

/**
 * A chat with the agent: its messages and the agent's answers, with a card wherever an answer links to a dataset, a
 * model or an external resource, and the box to write in. A card's button, or a file brought to the chat, puts a
 * dataset or a model with the next message, and the canvas's menu the operator the message is about. Someone the chat
 * is shared with only to read watches it: the box is closed to them, and nothing is theirs to pick or to answer.
 *
 * In the box the person chooses whether the agent waits for them before it makes, shares or executes something, and the
 * model a new chat thinks with. Where it waits, a card at the end of the answer under way says what it is about to do,
 * and takes their pick.
 *
 * Only the messages scroll: the box stays in view under them, however long the chat grows. On a page of its own the
 * messages scroll across the page's whole width, and are read, as the box is, in a column in its middle.
 *
 * An answer that is over can be replayed: the chat then shows as it stood at one step, and what steers the replay
 * stands where the box is, until the replay is left.
 */
export function ChatBody({
  chat,
  userId,
  empty,
  gathered = false,
  size = "panel",
  attach,
  about,
  onAbout,
  waiting,
  onShowOperator,
  onReplay,
}: ChatBodyProps) {
  /** The datasets and models picked from the agent's cards to go with the next message. */
  const [picked, setPicked] = useState<ResourceReference[]>([]);
  const [mode, setMode] = useAgentMode();
  const { steps, working } = chat;
  /** How many of the chat's steps a replay of it has played: none while the chat is not replayed. */
  const [played, setPlayed] = useState<number>();
  const replay = useMemo(() => (played === undefined ? undefined : replayPoint(steps, played)), [steps, played]);
  // In a replay the chat is the steps played, and nothing in it is under way.
  const turns = useMemo(
    () => (replay ? turnsOf(steps.slice(0, replay.played), true) : turnsOf(steps)),
    [steps, replay]
  );
  // A card is drawn from what any step of the chat said of its resource, whichever answer links to it.
  const resources = useMemo(() => resourcesOf(steps), [steps]);
  useEffect(() => {
    onReplay?.(replay);
    // A chat that leaves the page takes its replay with it.
    return () => onReplay?.(undefined);
  }, [onReplay, replay]);
  const box = useRef<HTMLTextAreaElement>(null);
  // An operator someone asks about is theirs to write about next.
  useEffect(() => {
    if (about) box.current?.focus();
  }, [about]);

  function say(content: string) {
    chat.say(content, [...(about ? [about] : []), ...picked]);
    setPicked([]);
    if (about) onAbout?.(undefined);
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
  const starting = steps.length === 0;
  /** Whether the person may only read the chat, as the catalog says: writing in it, and stopping its agent, take more. */
  const reading = chat.resource !== undefined && !can(chat.resource, "edit");
  // The box is closed to someone who may only read, and on a chat the service refused: why that is, it has said.
  const closed = reading
    ? "You can read this chat but not write in it."
    : chat.refused
      ? "Nothing can be said in this chat."
      : undefined;
  /** What the agent waits on a person for. A replay shows what was: nothing is waited for in it. */
  const asking = replay ? undefined : chat.chat?.asking;
  /** On a page of its own the chat is read in a column in the page's middle. */
  const column = size === "page" ? "mx-auto w-full max-w-3xl" : undefined;

  return (
    <div className={cn("flex h-full min-h-0 flex-col", gathered && starting && "justify-center gap-6")}>
      {starting ? (
        // In a window too short for it, what an empty chat shows scrolls from its top: the box stays in view.
        <div className={cn("flex min-h-0 flex-col justify-center-safe overflow-y-auto", !gathered && "flex-1", column)}>
          {empty}
        </div>
      ) : (
        <ChatThread
          turns={turns}
          resources={resources}
          agentName={agentName}
          userId={userId}
          picked={picked}
          // A replay shows what was: nothing in it is picked or answered.
          onPick={reading || replay ? undefined : pick}
          onAnswer={working || !chat.connected || reading || replay ? undefined : say}
          asking={asking}
          onDecide={asking && chat.connected && !reading ? option => chat.decide(asking.id, option) : undefined}
          waiting={waiting}
          onShowOperator={onShowOperator}
          replayed={replay?.step}
          // An answer under way is followed as it comes, not replayed.
          onReplay={working ? undefined : turnId => setPlayed(playedAt(steps, turnId))}
          size={size}
        />
      )}
      {problem && (
        <div className={cn("shrink-0 px-3 pb-2", column)}>
          <ErrorAlert error={problem} />
        </div>
      )}
      <div className={cn("shrink-0", column)}>
        {replay ? (
          <ReplayBar
            played={replay.played}
            steps={steps.length}
            onPlayed={setPlayed}
            onExit={() => setPlayed(undefined)}
            size={size}
          />
        ) : (
          <ChatComposer
            picked={about ? [about, ...picked] : picked}
            onUnpick={reference => (reference.kind === "operator" ? onAbout?.(undefined) : pick(reference, false))}
            boxRef={box}
            onSay={say}
            working={working}
            answering={chat.chat?.turnOf && chat.chat.turnOf.uid !== userId ? chat.chat.turnOf.name : undefined}
            onStop={chat.stop}
            mode={mode}
            onMode={setMode}
            models={chat.models}
            model={chat.model}
            onChooseModel={chat.chooseModel}
            blocked={chat.connected ? undefined : "Connecting to the agent…"}
            closed={closed}
            onAttach={attach && (file => attaching.mutate(file))}
            attaching={attaching.isPending ? attaching.variables.name : undefined}
            size={size}
          />
        )}
      </div>
    </div>
  );
}
