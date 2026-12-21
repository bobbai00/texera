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
import { ChartColumnIcon, CircleXIcon, HistoryIcon, LoaderCircleIcon, type LucideIcon, Rows3Icon } from "lucide-react";
import type { KeyboardEventHandler, Ref } from "react";
import type { ResultState, ResultStatus } from "@/lib/resource-graph/states";
import { resultWords, stateWords } from "../result-words";

/** How a tile looks in any state: as wide and as tall as the layout counts one (`graphSizes.result`). */
const tileLook =
  "relative flex h-11 w-44 items-center gap-2 rounded-lg border bg-card px-1.5 text-left shadow-xs outline-none focus-visible:ring-2 focus-visible:ring-ring";

/**
 * How each state is drawn: its outline, and the square its picture is on. Only a result that is planned is dashed;
 * one being made has the color of work under way, one that failed the color of what went wrong, one kept is solid in
 * the app's own color, and one made and not kept is crossed by thin lines, as what was there and is no more.
 */
const looks: Record<ResultState, { outline: string; square: string }> = {
  planned: {
    outline: "border-dashed border-muted-foreground/60 bg-card/60 text-muted-foreground shadow-none",
    square: "bg-muted text-muted-foreground",
  },
  running: { outline: "border-warning ring-3 ring-warning/20", square: "bg-warning/15 text-warning" },
  kept: { outline: "border-primary", square: "bg-primary/10 text-primary" },
  "not-kept": { outline: "bg-hatched", square: "bg-muted text-muted-foreground" },
  failed: { outline: "border-destructive", square: "bg-destructive/10 text-destructive" },
};

/** The picture of a result: what it is, or, while it is being made or once it failed, that. */
function pictureOf({ state, visualization, earlier }: ResultStatus): { icon: LucideIcon; turns?: boolean } {
  if (state === "running") return { icon: LoaderCircleIcon, turns: true };
  if (state === "failed") return { icon: CircleXIcon };
  if (state === "kept" && earlier) return { icon: HistoryIcon };
  return { icon: visualization ? ChartColumnIcon : Rows3Icon };
}

export interface ResultTileProps {
  status: ResultStatus;
  /** The name of the operation that makes it, which it is the result of. */
  name: string;
  /**
   * Which of its operation's outputs it is, for an operation that makes several: said over the tile, in the room the
   * layout leaves there for a name (`graphSizes.name`).
   */
  port?: string;
  /** What an earlier execution that kept it says of it, for a result kept by one. */
  earlier?: string;
  /** Whether its card is open under it. */
  open?: boolean;
  /** Opens its card, or closes it: without it, the tile is only looked at, as a result that is not kept is. */
  onToggle?: () => void;
  onKeyDown?: KeyboardEventHandler;
  /** More classes for its outline, as the canvas marks one that is selected, or how a version shown changed it. */
  className?: string;
  ref?: Ref<HTMLButtonElement>;
}

/**
 * A result on a graph of resources: a tile that says how many rows it has and how many columns, or that it is a
 * visualization, and whose outline says where it stands in the execution shown (`looks`). One of several outputs says
 * which over it. A kept result opens its rows in a card under it.
 */
export function ResultTile({
  status,
  name,
  port,
  earlier,
  open = false,
  onToggle,
  onKeyDown,
  className,
  ref,
}: ResultTileProps) {
  const { headline, detail } = resultWords(status);
  const { icon: Icon, turns } = pictureOf(status);
  const look = looks[status.state];
  const whose = `${name}${port ? `, ${port}` : ""}`;
  const called = `Result of ${whose}`;
  const said = (
    <>
      {/* Over the tile's outline, which it would otherwise start inside of. */}
      {port && (
        <span
          aria-hidden
          data-name
          className="absolute inset-x-0 bottom-full mb-px flex h-6 items-center text-xs font-medium text-muted-foreground">
          <span className="truncate">{port}</span>
        </span>
      )}
      <span className={cn("flex size-8 shrink-0 items-center justify-center rounded-md", look.square)}>
        <Icon
          aria-hidden
          className={cn("size-4", turns && "motion-safe:animate-spin")}
        />
      </span>
      <span className="sr-only">
        {called}, {stateWords[status.state]}:
      </span>{" "}
      <span className="flex min-w-0 flex-col">
        <span className="truncate text-sm leading-5 font-medium tabular-nums">{headline}</span>
        {detail && <span className="truncate text-xs text-muted-foreground tabular-nums">{detail}</span>}
      </span>
    </>
  );
  const outline = cn(tileLook, look.outline, open && "bg-accent ring-3 ring-primary/25", className);
  if (!onToggle) {
    return (
      <div
        title={`${called}: ${stateWords[status.state]}`}
        className={outline}>
        {said}
      </div>
    );
  }
  return (
    <button
      ref={ref}
      type="button"
      aria-expanded={open}
      title={
        open
          ? `Hide the result of ${whose}`
          : `Show the result of ${whose}: ${headline}${earlier ? `. ${earlier}` : ""}`
      }
      // A press on it is its own, not the canvas's to pan.
      className={cn("nopan hover:bg-accent", outline)}
      onClick={onToggle}
      onKeyDown={onKeyDown}>
      {said}
    </button>
  );
}
