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

import { useInfiniteQuery } from "@tanstack/react-query";
import type { LucideIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { PageLink, type PageTarget } from "@/components/layout/page-link";
import { resourceListQuery, type SearchableKind } from "@/components/resource/api";
import { resourceKinds, resourcePage } from "@/components/resource/kinds";
import { useWorkingProject } from "@/components/resource/working-project";
import { formatTime } from "@/lib/format";
import { isOwn } from "@/lib/resource";
import { cn } from "cn";
import { chatListQuery } from "../api";
import { chatPage } from "../chat-page";

/** How often a card shows its next resource, and how far apart the cards do it, so that they do not all at once. */
const rollEveryMs = 3600;
const staggerMs = 900;

/** One thing a card shows: its name, a line about it, and where it opens. */
interface Face {
  key: string;
  name: string;
  about: string;
  page?: PageTarget;
}

/**
 * The start page's four cards, over the chat box: the user's datasets, models, workflows and recent chats in the
 * project they work in, each rolling through what it holds. A card stands still while the pointer is on it, or where the user asks for less
 * motion, and its title opens the whole list.
 */
export function StartDeck() {
  return (
    <div className="grid w-full grid-cols-1 gap-4 sm:grid-cols-2">
      <ResourceCard
        kind="dataset"
        after={rollEveryMs}
      />
      <ResourceCard
        kind="model"
        after={rollEveryMs + staggerMs}
      />
      <ResourceCard
        kind="workflow"
        after={rollEveryMs + 2 * staggerMs}
      />
      <ChatsCard after={rollEveryMs + 3 * staggerMs} />
    </div>
  );
}

function ResourceCard({ kind, after }: { kind: SearchableKind; after: number }) {
  const working = useWorkingProject();
  const { data } = useInfiniteQuery(resourceListQuery({ kind, project: working?.id }));
  const first = data?.pages[0];
  const info = resourceKinds[kind];
  const faces = (first?.resources ?? []).map((resource): Face => ({
    key: String(resource.id),
    name: resource.name,
    about: resource.description,
    page: resourcePage(resource),
  }));
  return (
    <DeckCard
      title={info.plural}
      icon={info.icon}
      list={info.listPage}
      faces={faces}
      count={first && `${first.resources.length}${first.more ? "+" : ""}`}
      after={after}
    />
  );
}

/** The chats the navigation lists too: the user's own and those shared with them, the one written in last first. */
function ChatsCard({ after }: { after: number }) {
  const working = useWorkingProject();
  const { data } = useInfiniteQuery(chatListQuery({ project: working?.id }));
  const first = data?.pages[0];
  const faces = (first?.chats ?? []).map((chat): Face => ({
    key: String(chat.id),
    name: chat.name,
    // A chat of someone else's says whose it is.
    about: `${isOwn(chat) ? "" : `by ${chat.owner} · `}${formatTime(chat.lastActiveAt)}`,
    page: chatPage(chat),
  }));
  return (
    <DeckCard
      title="Recent chats"
      icon={resourceKinds.conversation.icon}
      faces={faces}
      count={first && `${first.chats.length}${first.next === undefined ? "" : "+"}`}
      after={after}
    />
  );
}

/** How many times a card has rolled. It stands still while held, or where the user asks for less motion. */
function useRoll(size: number, after: number, held: boolean): number {
  const [step, setStep] = useState(0);
  useEffect(() => {
    if (size < 2 || held || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    let every: ReturnType<typeof setInterval> | undefined;
    const first = setTimeout(() => {
      setStep(current => current + 1);
      every = setInterval(() => setStep(current => current + 1), rollEveryMs);
    }, after);
    return () => {
      clearTimeout(first);
      clearInterval(every);
    };
  }, [size, after, held]);
  return step;
}

function DeckCard({
  title,
  icon: Icon,
  list,
  faces,
  count,
  after,
}: {
  title: string;
  icon: LucideIcon;
  /** The page that lists them all, where there is one. */
  list?: PageTarget;
  faces: Face[];
  /** How many there are, once known. */
  count?: string;
  after: number;
}) {
  const [held, setHeld] = useState(false);
  const step = useRoll(faces.length, after, held);
  const shown = faces.length > 0 ? faces[step % faces.length] : undefined;
  const before = faces.length > 1 && step > 0 ? faces[(step - 1) % faces.length] : undefined;
  const heading = (
    <>
      <Icon
        aria-hidden
        className="size-4 text-muted-foreground"
      />
      <span className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">{title}</span>
      {count !== undefined && <span className="ml-auto text-xs text-muted-foreground tabular-nums">{count}</span>}
    </>
  );
  return (
    <section
      aria-label={title}
      className="flex h-28 flex-col overflow-hidden rounded-2xl border bg-card shadow-xs transition-shadow hover:shadow-md"
      onPointerEnter={() => setHeld(true)}
      onPointerLeave={() => setHeld(false)}>
      {list ? (
        <PageLink
          page={list}
          className="flex shrink-0 items-center gap-2 px-4 pt-3 hover:underline">
          {heading}
        </PageLink>
      ) : (
        <div className="flex shrink-0 items-center gap-2 px-4 pt-3">{heading}</div>
      )}
      <div className="relative min-h-0 flex-1 overflow-hidden">
        {before && (
          <FaceView
            key={`out:${step}`}
            face={before}
            className="animate-roll-out"
            away
          />
        )}
        {shown ? (
          <FaceView
            key={`in:${step}`}
            face={shown}
            className={step > 0 ? "animate-roll-in" : undefined}
          />
        ) : (
          <p className="absolute inset-x-4 top-2 text-sm text-muted-foreground">None yet</p>
        )}
      </div>
    </section>
  );
}

function FaceView({ face, className, away }: { face: Face; className?: string; away?: boolean }) {
  const words = (
    <>
      <span className="block truncate text-sm font-semibold">{face.name}</span>
      {face.about && <span className="block truncate text-xs text-muted-foreground">{face.about}</span>}
    </>
  );
  const place = cn("absolute inset-0 px-4 pt-2 pb-3 text-left motion-reduce:animate-none", className);
  if (!face.page || away) {
    return (
      <div
        className={place}
        inert={away}
        aria-hidden={away}>
        {words}
      </div>
    );
  }
  return (
    <PageLink
      page={face.page}
      className={cn(place, "hover:bg-accent/40")}>
      {words}
    </PageLink>
  );
}
