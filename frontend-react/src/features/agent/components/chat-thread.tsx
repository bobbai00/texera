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
import { formatDuration, formatTimeOfDay } from "@/lib/format";
import {
  type OperatorReference,
  type Reference,
  referenceKey,
  type ResourceReference,
  sameResource,
} from "../protocol";
import { type Activity, chosenOf, type Question, type Turn } from "../turns";
import type { ChatSize } from "./chat-size";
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
  /** Where the chat is drawn, which says how roomy it is: in a panel beside the canvas unless it says otherwise. */
  size?: ChatSize;
}

/** How the parts of a chat are drawn where it is: their size of text, and the room around and between them. */
interface ThreadLook {
  /** The list of turns: the room around it, and from one turn to the next. */
  turns: string;
  /** The room between a message and the answer to it. */
  turn: string;
  /** A person's message: its size of text, and the room between who said it and what they said. */
  message: string;
  /** The room between what a person said and what went with it. */
  said: string;
  /** The agent's answer: its size of text, and the room under the agent's name. */
  answer: string;
  /** The room between the parts of an answer: what the agent did, what it found, what it said, and what it is at. */
  answered: string;
  /** What is said about what is said, a step smaller than it: a time, what the agent did. Never under 12px. */
  small: string;
  /** The mark of each thing the agent did, as tall as a letter of its line, and set level with it. */
  mark: string;
  /** The agent's words, formatted. */
  prose: string;
  /** A question the agent asks, and each of its choices. */
  question: string;
  choice: string;
}

const looks: Record<ChatSize, ThreadLook> = {
  // On a page of its own, the chat is read as the page is: in the page's size of text, with room to match.
  page: {
    turns: "space-y-6 px-3 py-5",
    turn: "space-y-4",
    message: "space-y-1.5 text-base",
    said: "space-y-2",
    answer: "space-y-2.5 text-base",
    answered: "space-y-3",
    small: "text-sm",
    mark: "mt-0.75 size-3.5",
    prose: "prose-base",
    question: "space-y-3 p-4",
    choice: "text-sm",
  },
  // Beside the canvas there is less room, and everything is a step smaller.
  panel: {
    turns: "space-y-5 p-3",
    turn: "space-y-3",
    message: "space-y-1 text-sm",
    said: "space-y-1.5",
    answer: "space-y-2 text-sm",
    answered: "space-y-2.5",
    small: "text-xs",
    mark: "mt-0.5 size-3",
    prose: "prose-sm",
    question: "space-y-2 p-3",
    choice: "",
  },
};

/**
 * A chat, turn by turn: each person's message, with the operator it is about, then what the agent did, the datasets
 * and models it found, as cards to pick from, the external resources it added, its answer, and the question it ended
 * on, if it ended on one. While the agent works on an answer, a line under it says what it is at. The chat follows the
 * newest turn as it grows, unless the reader has scrolled up to read something earlier.
 */
export function ChatThread({
  turns,
  agentName,
  userId,
  picked,
  onPick,
  onAnswer,
  onShowOperator,
  size = "panel",
}: ChatThreadProps) {
  const look = looks[size];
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
      <ol className={look.turns}>
        {turns.map((turn, index) => {
          const last = index === turns.length - 1;
          return (
            <li
              key={turn.id}
              className={look.turn}>
              {turn.message && (
                <Message
                  name={turn.message.author?.uid === userId ? "You" : (turn.message.author?.name ?? "Someone")}
                  avatar={turn.message.author?.name ?? "?"}
                  time={turn.message.timestamp}
                  references={turn.message.references}
                  onShowOperator={onShowOperator}
                  look={look}>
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
                look={look}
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
  look,
  children,
}: {
  name: string;
  avatar: string;
  time: number;
  references?: Reference[];
  onShowOperator?: (operator: OperatorReference) => void;
  look: ThreadLook;
  children: ReactNode;
}) {
  return (
    <section
      aria-label={`${name} said`}
      className={look.message}>
      <header className="flex items-center gap-2">
        <UserAvatar name={avatar} />
        <span className="truncate font-medium">{name}</span>
        <time className={cn(look.small, "text-muted-foreground")}>{formatTimeOfDay(time)}</time>
      </header>
      <div className={cn("pl-8", look.said)}>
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
  look,
}: {
  turn: Turn;
  agentName: string;
  picked: ResourceReference[];
  onPick?: (resource: ResourceReference, picked: boolean) => void;
  chosen?: string;
  onAnswer?: (choice: string) => void;
  look: ThreadLook;
}) {
  const working = !turn.done;
  // Nothing of the answer is here yet for a message the agent has only just been given.
  if (turn.activities.length === 0 && !turn.answer && !turn.question && !working) return null;
  return (
    <section
      aria-label={`${agentName} answered`}
      aria-busy={working}
      className={look.answer}>
      <header className="flex items-center gap-2">
        {/* The agent's mark pulses while it works, unless the reader asked for less motion. */}
        <span
          aria-hidden
          className={cn(
            "flex size-6 items-center justify-center rounded-full bg-primary text-primary-foreground",
            working && "motion-safe:animate-pulse"
          )}>
          <SparklesIcon className="size-3.5" />
        </span>
        <span className="font-medium">{agentName}</span>
      </header>
      <div className={cn("pl-8", look.answered)}>
        <Activities
          activities={turn.activities}
          working={working}
          look={look}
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
        {turn.answer && (
          <AnswerText
            text={turn.answer}
            look={look}
          />
        )}
        {turn.question && (
          <QuestionCard
            question={turn.question}
            chosen={chosen}
            onAnswer={turn.done ? onAnswer : undefined}
            look={look}
          />
        )}
        {working && (
          <WorkingLine
            activity={turn.activities.findLast(activity => activity.state === "running")}
            since={turn.message?.timestamp}
          />
        )}
      </div>
    </section>
  );
}

/** The agent's words, formatted as they are meant to be read. A table wider than the chat scrolls on its own. */
function AnswerText({ text, look }: { text: string; look: ThreadLook }) {
  return (
    // Code in the words reads as code, without the backticks the typography puts around it.
    <div
      className={cn(
        "prose max-w-none wrap-break-word prose-code:before:content-none prose-code:after:content-none",
        look.prose
      )}>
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
function Activities({ activities, working, look }: { activities: Activity[]; working: boolean; look: ThreadLook }) {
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
          className={cn("flex items-center gap-1 text-muted-foreground hover:text-foreground", look.small)}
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
          className={cn("space-y-0.5 text-muted-foreground", look.small)}>
          {shown.map(activity => (
            <li
              key={activity.id}
              title={activity.problem}
              className="flex items-start gap-1.5">
              <ActivityMark
                state={activity.state}
                className={look.mark}
              />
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

function ActivityMark({ state, className }: { state: Activity["state"]; className: string }) {
  const mark = cn("shrink-0", className);
  if (state === "running") {
    return (
      <LoaderCircleIcon
        aria-label="Under way"
        className={cn(mark, "motion-safe:animate-spin")}
      />
    );
  }
  if (state === "failed") {
    return (
      <CircleAlertIcon
        aria-label="Failed"
        className={cn(mark, "text-destructive")}
      />
    );
  }
  return (
    <CheckIcon
      aria-label="Done"
      className={mark}
    />
  );
}

/**
 * What the agent is at while it works on an answer, under the rest of it: a turning mark, the step under way, or
 * "Thinking" while no step is, as between two of them, with a light running across the words, and how long ago the
 * message it answers was sent, which goes on by the second. Assistive technology is told the step each time it
 * changes, and not the time: that is there to be read, not called out every second.
 */
function WorkingLine({ activity, since }: { activity?: Activity; since?: number }) {
  const step = activity ? `${activity.label}${activity.detail ? `: ${activity.detail}` : ""}` : "Thinking";
  return (
    <div className="flex items-center gap-2">
      <LoaderCircleIcon
        aria-hidden
        className="size-4 shrink-0 text-primary motion-safe:animate-spin"
      />
      <p
        role="status"
        title={step}
        className="min-w-0 truncate text-shimmer font-medium motion-safe:animate-shimmer">
        {step}
      </p>
      {since !== undefined && <Elapsed since={since} />}
    </div>
  );
}

/** How long it has been since a moment, in whole seconds, as "8 s" or "1 min 5 s", going on by the second. */
function Elapsed({ since }: { since: number }) {
  const seconds = useSecondsSince(since);
  return (
    <span className="shrink-0 text-muted-foreground tabular-nums">
      <span aria-hidden>· </span>
      <time dateTime={`PT${seconds}S`}>{seconds === 0 ? "0 s" : formatDuration(seconds * 1000)}</time>
    </span>
  );
}

/**
 * The whole seconds since a moment, in epoch milliseconds, counted again as each one is up. A moment that the clock
 * here has not reached yet, as one told by a server whose clock is ahead, is no time ago.
 */
function useSecondsSince(since: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const next = () => {
      // The count is taken again as the next second since the moment is up, so it turns over when it should.
      timer = setTimeout(
        () => {
          setNow(Date.now());
          next();
        },
        1000 - (Math.max(Date.now() - since, 0) % 1000)
      );
    };
    next();
    return () => clearTimeout(timer);
  }, [since]);
  return Math.floor(Math.max(now - since, 0) / 1000);
}

/**
 * The question an answer ended on, with its choices. Picking one says it in the chat, as the person's next message.
 * A question that was answered, or that is no longer the last thing said, shows what was picked and takes no more.
 */
function QuestionCard({
  question,
  chosen,
  onAnswer,
  look,
}: {
  question: Question;
  chosen?: string;
  onAnswer?: (choice: string) => void;
  look: ThreadLook;
}) {
  return (
    <div
      role="group"
      aria-label="The agent asks"
      className={cn("rounded-lg border bg-muted/40", look.question)}>
      <p className="font-medium">{question.question}</p>
      <ul className="space-y-1.5">
        {question.options.map(option => (
          <li key={option.label}>
            <Button
              variant={chosen === option.label ? "default" : "outline"}
              size="sm"
              aria-pressed={chosen === option.label}
              disabled={!onAnswer}
              className={cn("h-auto w-full flex-col items-start gap-0 py-1.5 text-left whitespace-normal", look.choice)}
              onClick={() => onAnswer?.(option.label)}>
              <span>{option.label}</span>
              {option.description && (
                <span className={cn("font-normal opacity-80", look.small)}>{option.description}</span>
              )}
            </Button>
          </li>
        ))}
      </ul>
    </div>
  );
}
