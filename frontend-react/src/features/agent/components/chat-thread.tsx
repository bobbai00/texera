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
import { CheckIcon, ChevronRightIcon, CircleAlertIcon, LoaderCircleIcon, SparklesIcon } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { Button } from "@/components/ui/button";
import { UserAvatar } from "@/components/user-avatar";
import { formatTimeOfDay } from "@/lib/format";
import {
  type OperatorReference,
  type Reference,
  referenceKey,
  type ResourceReference,
  sameResource,
} from "../protocol";
import { type Activity, chosenOf, type Question, type Turn } from "../turns";
import { AddedResourceCard, OperatorChip, ResourceCard, ResourceChip } from "./resource-card";

export interface ChatThreadProps {
  turns: Turn[];
  /** The name the agent goes by. */
  agentName: string;
  /** The signed-in user, whose own messages say "You". */
  userId: number;
  /** The datasets and models picked to go with the next message. */
  picked: ResourceReference[];
  /** Picks a card to go with the next message, or lets go of it. Without it, as for someone who only reads, none is. */
  onPick?: (resource: ResourceReference, picked: boolean) => void;
  /** Answers the question the agent's last answer ended on. Without it, as while the agent works, none is taken. */
  onAnswer?: (choice: string) => void;
  /** Selects an operator a message is about on the canvas. Without it, as where there is no canvas, none is. */
  onShowOperator?: (operator: OperatorReference) => void;
}

/**
 * A chat, turn by turn: each person's message, with the operator it is about, then what the agent did, the datasets
 * and models it found, as cards to pick from, the external resources it added, its answer, and the question it ended
 * on, if it ended on one. It follows the newest turn as it grows, unless the reader has scrolled up to read something
 * earlier.
 */
export function ChatThread({ turns, agentName, userId, picked, onPick, onAnswer, onShowOperator }: ChatThreadProps) {
  const end = useRef<HTMLDivElement>(null);
  /** Whether the reader is at the end of the chat, where what comes next is brought into view. */
  const following = useRef(true);
  // Everything that makes the chat longer, the question an answer ends on too: it is what the reader has to see.
  const grown = turns.reduce(
    (sum, turn) =>
      sum +
      turn.activities.length +
      turn.answer.length +
      turn.cards.length +
      turn.added.length +
      (turn.question ? 1 : 0) +
      (turn.done ? 1 : 0),
    0
  );
  const count = useRef(turns.length);
  useEffect(() => {
    // A new message is brought into view wherever the reader was: it is what the chat is at now.
    if (turns.length > count.current) following.current = true;
    count.current = turns.length;
    if (following.current) end.current?.scrollIntoView({ block: "end" });
  }, [turns.length, grown]);

  return (
    <div
      role="log"
      aria-label="Chat with the agent"
      className="min-h-0 flex-1 overflow-y-auto"
      onScroll={({ currentTarget: log }) => {
        following.current = log.scrollHeight - log.scrollTop - log.clientHeight < 48;
      }}>
      <ol className="space-y-5 p-3">
        {turns.map((turn, index) => {
          const last = index === turns.length - 1;
          return (
            <li
              key={turn.id}
              className="space-y-3">
              {turn.message && (
                <Message
                  name={turn.message.author?.uid === userId ? "You" : (turn.message.author?.name ?? "Someone")}
                  avatar={turn.message.author?.name ?? "?"}
                  time={turn.message.timestamp}
                  references={turn.message.references}
                  onShowOperator={onShowOperator}>
                  <p className="whitespace-pre-wrap">{turn.message.content}</p>
                </Message>
              )}
              <Answer
                turn={turn}
                agentName={agentName}
                picked={picked}
                onPick={onPick}
                chosen={turn.question && chosenOf(turn.question, turns[index + 1])}
                onAnswer={last ? onAnswer : undefined}
              />
            </li>
          );
        })}
      </ol>
      <div ref={end} />
    </div>
  );
}

function Message({
  name,
  avatar,
  time,
  references,
  onShowOperator,
  children,
}: {
  name: string;
  avatar: string;
  time: number;
  references?: Reference[];
  onShowOperator?: (operator: OperatorReference) => void;
  children: ReactNode;
}) {
  return (
    <section
      aria-label={`${name} said`}
      className="space-y-1 text-sm">
      <header className="flex items-center gap-2">
        <UserAvatar name={avatar} />
        <span className="truncate font-medium">{name}</span>
        <time className="text-xs text-muted-foreground">{formatTimeOfDay(time)}</time>
      </header>
      <div className="space-y-1.5 pl-8">
        {children}
        {references && references.length > 0 && (
          <ul
            aria-label="Picked to go with this message"
            className="flex flex-wrap gap-1">
            {references.map(reference => (
              <li
                key={referenceKey(reference)}
                className="max-w-full">
                {reference.kind === "operator" ? (
                  <OperatorChip
                    operator={reference}
                    onShow={onShowOperator && (() => onShowOperator(reference))}
                  />
                ) : (
                  <ResourceChip resource={reference} />
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}

function Answer({
  turn,
  agentName,
  picked,
  onPick,
  chosen,
  onAnswer,
}: {
  turn: Turn;
  agentName: string;
  picked: ResourceReference[];
  onPick?: (resource: ResourceReference, picked: boolean) => void;
  chosen?: string;
  onAnswer?: (choice: string) => void;
}) {
  const working = !turn.done;
  // Nothing of the answer is here yet for a message the agent has only just been given.
  if (turn.activities.length === 0 && !turn.answer && !turn.question && !working) return null;
  return (
    <section
      aria-label={`${agentName} answered`}
      aria-busy={working}
      className="space-y-2 text-sm">
      <header className="flex items-center gap-2">
        <span
          aria-hidden
          className="flex size-6 items-center justify-center rounded-full bg-primary text-primary-foreground">
          <SparklesIcon className="size-3.5" />
        </span>
        <span className="font-medium">{agentName}</span>
        {working && (
          <span
            role="status"
            className="text-xs text-muted-foreground">
            working…
          </span>
        )}
      </header>
      <div className="space-y-2.5 pl-8">
        <Activities
          activities={turn.activities}
          working={working}
        />
        {working && turn.thoughts.at(-1) && <p className="text-muted-foreground">{turn.thoughts.at(-1)}</p>}
        {turn.cards.length > 0 && (
          <ul
            aria-label="What the agent found"
            className="space-y-1.5">
            {turn.cards.map(card => (
              <li key={`${card.kind}/${card.id}`}>
                <ResourceCard
                  resource={card}
                  picked={picked.some(each => sameResource(each, card))}
                  onPick={onPick && (on => onPick(card, on))}
                />
              </li>
            ))}
          </ul>
        )}
        {turn.added.length > 0 && (
          <ul
            aria-label="What the agent added"
            className="space-y-1.5">
            {turn.added.map(resource => (
              <li key={resource.id}>
                <AddedResourceCard resource={resource} />
              </li>
            ))}
          </ul>
        )}
        {turn.answer && <AnswerText text={turn.answer} />}
        {turn.question && (
          <QuestionCard
            question={turn.question}
            chosen={chosen}
            onAnswer={turn.done ? onAnswer : undefined}
          />
        )}
      </div>
    </section>
  );
}

/** The agent's words, formatted as they are meant to be read. A table wider than the chat scrolls on its own. */
function AnswerText({ text }: { text: string }) {
  return (
    <div className="prose prose-sm max-w-none wrap-break-word">
      <Markdown
        remarkPlugins={[remarkGfm]}
        components={{
          a: ({ href, children }) => (
            <a
              href={href}
              target="_blank"
              rel="noreferrer">
              {children}
            </a>
          ),
          table: ({ children }) => (
            <div className="overflow-x-auto">
              <table>{children}</table>
            </div>
          ),
        }}>
        {text}
      </Markdown>
    </div>
  );
}

/**
 * What the agent did, a line each. While it works, every line shows, the one under way turning. Once the answer is
 * over they fold into one line that says how many there were, and open again when it is pressed.
 */
function Activities({ activities, working }: { activities: Activity[]; working: boolean }) {
  const [open, setOpen] = useState(false);
  if (activities.length === 0) return null;
  const failed = activities.filter(activity => activity.state === "failed").length;
  const shown = working || open ? activities : [];
  return (
    <div className="space-y-1">
      {!working && (
        <button
          type="button"
          aria-expanded={open}
          className="flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
          onClick={() => setOpen(!open)}>
          <ChevronRightIcon
            aria-hidden
            className={cn("size-3 transition-transform", open && "rotate-90")}
          />
          {activities.length === 1 ? "1 step" : `${activities.length} steps`}
          {failed > 0 && `, ${failed} failed`}
        </button>
      )}
      {shown.length > 0 && (
        <ol
          aria-label="What the agent did"
          className="space-y-0.5 text-xs text-muted-foreground">
          {shown.map(activity => (
            <li
              key={activity.id}
              title={activity.problem}
              className="flex items-start gap-1.5">
              <ActivityMark state={activity.state} />
              <span className="min-w-0">
                <span className={cn(activity.state === "failed" && "text-destructive")}>{activity.label}</span>
                {activity.detail && <span className="text-muted-foreground/80">: {activity.detail}</span>}
              </span>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

function ActivityMark({ state }: { state: Activity["state"] }) {
  const className = "mt-0.5 size-3 shrink-0";
  if (state === "running") {
    return (
      <LoaderCircleIcon
        aria-label="Under way"
        className={cn(className, "animate-spin")}
      />
    );
  }
  if (state === "failed") {
    return (
      <CircleAlertIcon
        aria-label="Failed"
        className={cn(className, "text-destructive")}
      />
    );
  }
  return (
    <CheckIcon
      aria-label="Done"
      className={className}
    />
  );
}

/**
 * The question an answer ended on, with its choices. Picking one says it in the chat, as the person's next message.
 * A question that was answered, or that is no longer the last thing said, shows what was picked and takes no more.
 */
function QuestionCard({
  question,
  chosen,
  onAnswer,
}: {
  question: Question;
  chosen?: string;
  onAnswer?: (choice: string) => void;
}) {
  return (
    <div
      role="group"
      aria-label="The agent asks"
      className="space-y-2 rounded-lg border bg-muted/40 p-3">
      <p className="font-medium">{question.question}</p>
      <ul className="space-y-1.5">
        {question.options.map(option => (
          <li key={option.label}>
            <Button
              variant={chosen === option.label ? "default" : "outline"}
              size="sm"
              aria-pressed={chosen === option.label}
              disabled={!onAnswer}
              className="h-auto w-full flex-col items-start gap-0 py-1.5 text-left whitespace-normal"
              onClick={() => onAnswer?.(option.label)}>
              <span>{option.label}</span>
              {option.description && <span className="text-xs font-normal opacity-80">{option.description}</span>}
            </Button>
          </li>
        ))}
      </ul>
    </div>
  );
}
