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

import { cn } from "cn";
import { ArrowUpIcon, LoaderCircleIcon, PaperclipIcon, SquareIcon } from "lucide-react";
import { type FormEvent, type KeyboardEvent, type Ref, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { type AgentMode, type Reference, referenceKey } from "../protocol";
import type { ChatSize } from "./chat-size";
import { ModeChoice } from "./mode-choice";
import { ModelChoice } from "./model-choice";
import { OperatorChip, ResourceChip } from "./resource-card";

export interface ChatComposerProps {
  /** What goes with the message: the operator it is about, and the datasets and models picked for it. */
  picked: Reference[];
  onUnpick: (reference: Reference) => void;
  /** Says the message in the chat. */
  onSay: (content: string) => void;
  /** Whether the agent is answering: a message waits, and the answer can be stopped. */
  working: boolean;
  /** Whose message the agent is answering, to say so, when it is someone else's. */
  answering?: string;
  onStop: () => void;
  /**
   * Whether the agent waits for the person before it makes, shares or executes something, and what changes that: also
   * while it answers.
   */
  mode: AgentMode;
  onMode: (mode: AgentMode) => void;
  /** The models the deployment offers, the one the chat's agent thinks with, and what chooses it for a new chat. */
  models: string[];
  model: string | undefined;
  onChooseModel?: (model: string) => void;
  /** Why nothing can be said now, such as a connection that is away. */
  blocked?: string;
  /**
   * Why this person says nothing here at all, as someone who may only read the chat: the box takes no words, and the
   * answer under way is not theirs to stop.
   */
  closed?: string;
  /** Brings a file to the chat: it then stands among what is picked. Without it, no file is offered to bring. */
  onAttach?: (file: File) => void;
  /** The name of the file that is being brought, while it is. */
  attaching?: string;
  /** The box the message is written in, for what puts the keyboard there. */
  boxRef?: Ref<HTMLTextAreaElement>;
  /** Where the chat is drawn, which says how roomy the box is: in a panel beside the canvas unless it says otherwise. */
  size?: ChatSize;
}

/** How the box is drawn where the chat is: the room around it, its size of text, and that of what it says of itself. */
const looks: Record<ChatSize, { form: string; box: string; small: string }> = {
  // On a page of its own, what is written is in the page's size of text, as the chat is.
  page: { form: "space-y-2 px-4 pt-2 pb-4", box: "md:text-base", small: "text-sm" },
  panel: { form: "space-y-2 p-3", box: "", small: "text-xs" },
};

/**
 * Where a message to the agent is written: one box, with the words above and, along its lower edge, what goes with
 * them. To the left a file to bring and the mode the agent works in, which the person may change while it answers; to
 * the right the model, and the button that sends, or, while the agent answers, stops it. A message is sent with Enter,
 * a new line with Shift and Enter. What is picked from the agent's cards, a file that is brought, and the operator the
 * message is about stand above the words and go with them. For someone who may only read the chat, the box is closed,
 * and says so under it.
 */
export function ChatComposer({
  picked,
  onUnpick,
  onSay,
  working,
  answering,
  onStop,
  mode,
  onMode,
  models,
  model,
  onChooseModel,
  blocked,
  closed,
  onAttach,
  attaching,
  boxRef,
  size = "panel",
}: ChatComposerProps) {
  const look = looks[size];
  const roomy = size === "page";
  const [text, setText] = useState("");
  const file = useRef<HTMLInputElement>(null);
  const content = text.trim();
  // A message waits for the file that is to go with it.
  const canSay = content !== "" && !working && blocked === undefined && closed === undefined && attaching === undefined;

  function submit(event?: FormEvent) {
    event?.preventDefault();
    if (!canSay) return;
    onSay(content);
    setText("");
  }
  function handleKeyDown(event: KeyboardEvent) {
    // Enter sends, as in a chat; while a word is being composed, as in Chinese or Japanese, Enter is the composer's.
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      submit();
    }
  }

  return (
    <form
      className={cn("shrink-0", look.form)}
      onSubmit={submit}>
      <div
        className={cn(
          "rounded-2xl border bg-background shadow-sm transition-shadow",
          "focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/30",
          closed !== undefined && "bg-muted/50"
        )}>
        {picked.length > 0 && (
          <ul
            aria-label="Picked to go with your message"
            className="flex flex-wrap gap-1 px-3 pt-3">
            {picked.map(reference => (
              <li
                key={referenceKey(reference)}
                className="max-w-full">
                {reference.kind === "operator" ? (
                  <OperatorChip
                    operator={reference}
                    onRemove={() => onUnpick(reference)}
                  />
                ) : (
                  <ResourceChip
                    resource={reference}
                    onRemove={() => onUnpick(reference)}
                  />
                )}
              </li>
            ))}
          </ul>
        )}
        {attaching !== undefined && (
          <p
            role="status"
            className={cn("flex items-center gap-1.5 px-3.5 pt-3 text-muted-foreground", look.small)}>
            <LoaderCircleIcon
              aria-hidden
              className="size-3 animate-spin"
            />
            Bringing {attaching}…
          </p>
        )}
        <Textarea
          ref={boxRef}
          aria-label="Message the agent"
          placeholder={working ? "The agent is working…" : "Ask the agent, or tell it what to build…"}
          rows={2}
          value={text}
          disabled={closed !== undefined}
          // The box around it is the field: the words have no border of their own.
          className={cn(
            "max-h-48 min-h-0 resize-none rounded-none border-0 bg-transparent px-3.5 pt-3 pb-2 shadow-none",
            "focus-visible:border-0 focus-visible:ring-0 disabled:bg-transparent",
            "dark:bg-transparent dark:disabled:bg-transparent",
            look.box
          )}
          onChange={event => setText(event.target.value)}
          onKeyDown={handleKeyDown}
        />
        <div className="flex items-center gap-1 px-2 pb-2">
          {onAttach && (
            <>
              <input
                ref={file}
                type="file"
                aria-label="File to attach"
                className="sr-only"
                tabIndex={-1}
                onChange={event => {
                  const chosen = event.target.files?.[0];
                  if (chosen) onAttach(chosen);
                  // The same file can be chosen again, as after it was taken out of the message.
                  event.target.value = "";
                }}
              />
              <Button
                type="button"
                variant="ghost"
                size={roomy ? "icon" : "icon-sm"}
                aria-label="Attach a file"
                title="Attach a file: it becomes a dataset of yours that the agent can read"
                className="rounded-full text-muted-foreground"
                disabled={attaching !== undefined || closed !== undefined}
                onClick={() => file.current?.click()}>
                <PaperclipIcon />
              </Button>
            </>
          )}
          {closed === undefined && (
            <ModeChoice
              mode={mode}
              onMode={onMode}
              roomy={roomy}
            />
          )}
          <span className="flex-1" />
          <ModelChoice
            models={models}
            model={model}
            onChoose={closed === undefined ? onChooseModel : undefined}
            roomy={roomy}
          />
          {working ? (
            <Button
              type="button"
              variant="outline"
              size={roomy ? "icon" : "icon-sm"}
              aria-label="Stop the agent"
              title="Stop the agent"
              className="rounded-full"
              disabled={closed !== undefined}
              onClick={onStop}>
              <SquareIcon />
            </Button>
          ) : (
            <Button
              type="submit"
              size={roomy ? "icon" : "icon-sm"}
              aria-label="Send"
              title="Send"
              className="rounded-full"
              disabled={!canSay}>
              <ArrowUpIcon />
            </Button>
          )}
        </div>
      </div>
      {(closed ?? blocked ?? (working && answering)) && (
        <p
          role="status"
          className={cn("px-2 text-muted-foreground", look.small)}>
          {closed ?? blocked ?? `The agent is answering ${answering}.`}
        </p>
      )}
    </form>
  );
}
