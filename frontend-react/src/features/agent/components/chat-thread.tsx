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
import {
  ArrowDownIcon,
  CheckIcon,
  ChevronRightIcon,
  CircleAlertIcon,
  HistoryIcon,
  LoaderCircleIcon,
  SparklesIcon,
} from "lucide-react";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { PageLink } from "@/components/layout/page-link";
import { resourcePage } from "@/components/resource/kinds";
import { Button } from "@/components/ui/button";
import { useFollowEnd } from "@/components/use-follow-end";
import { UserAvatar } from "@/components/user-avatar";
import { formatDuration, formatTimeOfDay } from "@/lib/format";
import {
  type Approval,
  linkedResource,
  type OperatorReference,
  type Reference,
  referenceKey,
  type ResourceReference,
  sameResource,
} from "../protocol";
import { type Activity, answerParts, chosenOf, type LinkedResource, type Question, type Turn } from "../turns";
import type { ChatSize } from "./chat-size";
import { AddedResourceCard, OperatorChip, ResourceCard, ResourceChip } from "./resource-card";

export interface ChatThreadProps {
  turns: Turn[];
  /** What the chat's tools said of each resource, by its link: what a card is drawn from where an answer links to one. */
  resources: Map<string, LinkedResource>;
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
  /** What the agent waits on a person for before it goes on with the answer under way, in manual mode. */
  asking?: Approval;
  /** Takes the person's pick of it, by its place among the options. Without it, as for someone who only reads, none is. */
  onDecide?: (option: number) => void;
  /** Selects an operator a message is about on the canvas. Without it, as where there is no canvas, none is. */
  onShowOperator?: (operator: OperatorReference) => void;
  /**
   * The step a replay of the chat stands at, by its id, while the chat is replayed: the turns are then the chat up to
   * that step, what the step did is open, and nothing is under way.
   */
  replayed?: string;
  /** Starts a replay of the chat at a turn, by its id. Without it, as while the agent works, no answer offers one. */
  onReplay?: (turnId: string) => void;
  /** Where the chat is drawn, which says how roomy it is: in a panel beside the canvas unless it says otherwise. */
  size?: ChatSize;
}

/** How the parts of a chat are drawn where it is: their size of text, and the room around and between them. */
interface ThreadLook {
  /** The room the list keeps for its scrollbar, so that nothing moves when the bar comes. */
  list: string;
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
    // At both edges: the column stays in the page's middle, in line with the box under it.
    list: "[scrollbar-gutter:stable_both-edges]",
    turns: "mx-auto w-full max-w-3xl space-y-6 px-4 py-6",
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
    list: "[scrollbar-gutter:stable]",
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
 * A chat, turn by turn: each person's message, with the operator it is about, then what the agent did, a line each
 * that opens to what the tool answered, its answer, with a card wherever it links to a resource, and the question it
 * ended on, if it ended on one. While the agent works on an answer, a line under it says what it is at, or a card
 * what it waits on the person for before it makes or changes something. Only the chat scrolls, and it stays on its end
 * as it grows while the reader is there (useFollowEnd): once they scroll up, it stays where they read, and a round
 * button over its end takes them back to the latest.
 */
export function ChatThread({
  turns,
  resources,
  agentName,
  userId,
  picked,
  onPick,
  onAnswer,
  asking,
  onDecide,
  onShowOperator,
  replayed,
  onReplay,
  size = "panel",
}: ChatThreadProps) {
  const look = looks[size];
  const { list, content, behind, toEnd } = useFollowEnd();
  // A new message is brought into view wherever the reader was: it is what the chat is at now.
  const count = useRef(turns.length);
  useEffect(() => {
    if (turns.length > count.current) toEnd();
    count.current = turns.length;
  }, [turns.length, toEnd]);

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <div
        ref={list}
        role="log"
        aria-label="Chat with the agent"
        // What is placed out of the flow inside the list, as a label only a screen reader gets, is placed in the
        // list and scrolls with it: placed by a box around the list, it would make that box longer than it is.
        className={cn("relative min-h-0 flex-1 overflow-y-auto", look.list)}>
        <ol
          ref={content}
          className={look.turns}>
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
                  resources={resources}
                  agentName={agentName}
                  picked={picked}
                  onPick={onPick}
                  chosen={turn.question && chosenOf(turn.question, turns[index + 1])}
                  onAnswer={last ? onAnswer : undefined}
                  // The agent waits in the answer it is at, which is the last.
                  asking={last ? asking : undefined}
                  onDecide={onDecide}
                  // A replay stands in the last answer it shows.
                  replayed={last ? replayed : undefined}
                  onReplay={onReplay}
                  look={look}
                />
              </li>
            );
          })}
        </ol>
      </div>
      {behind && (
        <Button
          type="button"
          variant="outline"
          size="icon"
          aria-label="Latest"
          title="Go to the latest"
          className="absolute bottom-3 left-1/2 -translate-x-1/2 rounded-full bg-background shadow-md"
          onClick={toEnd}>
          <ArrowDownIcon />
        </Button>
      )}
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
  resources,
  agentName,
  picked,
  onPick,
  chosen,
  onAnswer,
  asking,
  onDecide,
  replayed,
  onReplay,
  look,
}: {
  turn: Turn;
  resources: Map<string, LinkedResource>;
  agentName: string;
  picked: ResourceReference[];
  onPick?: (resource: ResourceReference, picked: boolean) => void;
  chosen?: string;
  onAnswer?: (choice: string) => void;
  asking?: Approval;
  onDecide?: (option: number) => void;
  replayed?: string;
  onReplay?: (turnId: string) => void;
  look: ThreadLook;
}) {
  // The agent is at work on an answer that is not over, unless the chat is replayed: then nothing is under way.
  const unfinished = !turn.done;
  const working = unfinished && replayed === undefined;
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
          // Every step shows while the answer is not over, and of the answer a replay stands in.
          listed={unfinished || replayed !== undefined}
          replayed={replayed}
          onReplay={onReplay && turn.done ? () => onReplay(turn.id) : undefined}
          look={look}
        />
        {unfinished && turn.thoughts.at(-1) && <p className="text-muted-foreground">{turn.thoughts.at(-1)}</p>}
        {turn.answer && (
          <AnswerText
            text={turn.answer}
            resources={resources}
            picked={picked}
            onPick={onPick}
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
        {working && asking && (
          <ApprovalCard
            asking={asking}
            onDecide={onDecide}
            look={look}
          />
        )}
        {/* While the agent waits on the person, it is at nothing. */}
        {working && !asking && (
          <WorkingLine
            activity={turn.activities.findLast(activity => activity.state === "running")}
            since={turn.message?.timestamp}
          />
        )}
      </div>
    </section>
  );
}

/**
 * The agent's words, formatted as they are meant to be read, with a card wherever a line of them is a link to a
 * resource the chat knows and nothing more (answerParts): a dataset or a model, which its button picks to go with the
 * next message, or an external resource. A link among the words opens the resource's page. A table wider than the
 * chat scrolls on its own.
 */
function AnswerText({
  text,
  resources,
  picked,
  onPick,
  look,
}: {
  text: string;
  resources: Map<string, LinkedResource>;
  picked: ResourceReference[];
  onPick?: (resource: ResourceReference, picked: boolean) => void;
  look: ThreadLook;
}) {
  const parts = useMemo(() => answerParts(text, link => resources.has(link)), [text, resources]);
  return (
    <>
      {parts.map((part, index) =>
        part.type === "cards" ? (
          <ul
            // The parts of an answer that is over keep their order.
            key={index}
            aria-label="What the agent recommends"
            className="space-y-1.5">
            {part.links.map(link => {
              const resource = resources.get(link)!;
              return (
                <li key={link}>
                  {resource.kind === "external-resource" ? (
                    <AddedResourceCard resource={resource} />
                  ) : (
                    <ResourceCard
                      resource={resource}
                      picked={picked.some(each => sameResource(each, resource))}
                      onPick={onPick && (on => onPick(resource, on))}
                    />
                  )}
                </li>
              );
            })}
          </ul>
        ) : (
          <Words
            key={index}
            text={part.text}
            look={look}
          />
        )
      )}
    </>
  );
}

/** Words of the agent's, formatted. A link to a resource opens its page here; any other opens beside the app. */
function Words({ text, look }: { text: string; look: ThreadLook }) {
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
          a: ({ href, children }) => {
            const resource = href === undefined ? undefined : linkedResource(href);
            const page = resource && resourcePage(resource);
            return page ? (
              <PageLink page={page}>{children}</PageLink>
            ) : (
              <a
                href={href}
                target="_blank"
                rel="noreferrer">
                {children}
              </a>
            );
          },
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
 * What the agent did, a line each. While the answer is not over, every line shows, the one under way turning. Once it
 * is over they fold into one line that says how many there were, and open again when it is pressed, beside what
 * replays the chat from this answer. A line opens to what its tool was given and what it answered; in a replay, the
 * lines of the step it stands at are open and stand out.
 */
function Activities({
  activities,
  listed,
  replayed,
  onReplay,
  look,
}: {
  activities: Activity[];
  /** Whether every line shows without being asked for, as while the answer is not over. */
  listed: boolean;
  replayed?: string;
  onReplay?: () => void;
  look: ThreadLook;
}) {
  const [open, setOpen] = useState(false);
  /** The lines that were opened to what their tools answered, by their ids. */
  const [read, setRead] = useState<ReadonlySet<string>>(new Set());
  if (activities.length === 0) return null;
  const failed = activities.filter(activity => activity.state === "failed").length;
  const shown = listed || open ? activities : [];
  return (
    <div className="space-y-1">
      {!listed && (
        <div className="flex items-center gap-3 text-muted-foreground">
          <button
            type="button"
            aria-expanded={open}
            className={cn("flex items-center gap-1 hover:text-foreground", look.small)}
            onClick={() => setOpen(!open)}>
            <ChevronRightIcon
              aria-hidden
              className={cn("size-3 transition-transform", open && "rotate-90")}
            />
            {activities.length === 1 ? "1 step" : `${activities.length} steps`}
            {failed > 0 && `, ${failed} failed`}
          </button>
          {onReplay && (
            <button
              type="button"
              title="See again what the agent did, step by step"
              className={cn("flex items-center gap-1 hover:text-foreground", look.small)}
              onClick={onReplay}>
              <HistoryIcon
                aria-hidden
                className="size-3"
              />
              Replay
            </button>
          )}
        </div>
      )}
      {shown.length > 0 && (
        <ol
          aria-label="What the agent did"
          className={cn("space-y-0.5 text-muted-foreground", look.small)}>
          {shown.map(activity => {
            const current = replayed !== undefined && activity.step === replayed;
            const opens = activity.given !== undefined || activity.answered !== undefined;
            const opened = opens && (current || read.has(activity.id));
            const line = (
              <>
                <ActivityMark
                  state={activity.state}
                  className={look.mark}
                />
                <span className="min-w-0">
                  <span className={cn(activity.state === "failed" && "text-destructive")}>{activity.label}</span>
                  {activity.detail && <span className="opacity-80">: {activity.detail}</span>}
                </span>
              </>
            );
            return (
              <li
                key={activity.id}
                aria-current={current ? "step" : undefined}
                className={cn(current && "font-medium text-foreground")}>
                {!opens ? (
                  <span
                    title={activity.problem}
                    className="flex items-start gap-1.5">
                    {line}
                  </span>
                ) : (
                  <button
                    type="button"
                    aria-expanded={opened}
                    title={activity.problem ?? "See what it was given and what it answered"}
                    className="flex w-full items-start gap-1.5 text-left hover:text-foreground"
                    onClick={() =>
                      setRead(before => {
                        const now = new Set(before);
                        if (!now.delete(activity.id)) now.add(activity.id);
                        return now;
                      })
                    }>
                    {line}
                  </button>
                )}
                {opened && (
                  <dl className="mt-1 mb-1.5 ml-4.5 space-y-1.5 font-normal">
                    {activity.given !== undefined && (
                      <ToolText
                        term="Given"
                        text={activity.given}
                      />
                    )}
                    {activity.answered !== undefined && (
                      <ToolText
                        term="Answered"
                        text={activity.answered}
                      />
                    )}
                  </dl>
                )}
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}

/** What a tool was given or answered, under what it is, as an opened line shows it. */
function ToolText({ term, text }: { term: string; text: string }) {
  return (
    <div>
      <dt className="mb-0.5">{term}</dt>
      <dd>
        <pre className="max-h-56 overflow-auto rounded-md border bg-muted/40 p-2 font-mono text-xs whitespace-pre-wrap text-muted-foreground">
          {text}
        </pre>
      </dd>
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

/**
 * What the agent waits on the person for before it makes or changes something, in manual mode: what it is about to do,
 * a line each, and the choices. The first choice is what the agent would do itself, and is drawn as the one to take.
 * Choices that say more of themselves, as the units to execute on, stand one under the other; plain ones side by side.
 */
function ApprovalCard({
  asking,
  onDecide,
  look,
}: {
  asking: Approval;
  onDecide?: (option: number) => void;
  look: ThreadLook;
}) {
  const described = asking.options.some(option => option.description);
  return (
    <div
      role="group"
      aria-label="The agent asks before it goes on"
      className={cn("rounded-lg border border-primary/40 bg-muted/40", look.question)}>
      <p className="font-medium">{asking.question}</p>
      {asking.details && asking.details.length > 0 && (
        <ul className="list-disc space-y-0.5 pl-5 text-muted-foreground">
          {asking.details.map((line, index) => (
            <li key={index}>{line}</li>
          ))}
        </ul>
      )}
      <ul className={described ? "space-y-1.5" : "flex flex-wrap gap-2"}>
        {asking.options.map((option, index) => (
          <li key={option.label}>
            <Button
              variant={index === 0 ? "default" : "outline"}
              size="sm"
              disabled={!onDecide}
              className={cn(
                described && "h-auto w-full flex-col items-start gap-0 py-1.5 text-left whitespace-normal",
                look.choice
              )}
              onClick={() => onDecide?.(index)}>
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
