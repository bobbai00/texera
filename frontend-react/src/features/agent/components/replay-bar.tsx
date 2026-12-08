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
import { PauseIcon, PlayIcon, SkipBackIcon, SkipForwardIcon } from "lucide-react";
import { type KeyboardEvent, useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import type { ChatSize } from "./chat-size";

export interface ReplayBarProps {
  /** How many of the chat's steps have been played, from 1. */
  played: number;
  /** How many steps the chat has. */
  steps: number;
  /** Plays up to a step, by how many are then played. */
  onPlayed: (played: number) => void;
  /** Ends the replay: the chat is shown as it is again. */
  onExit: () => void;
  /** Where the chat is drawn, which says how roomy the bar is: in a panel beside the canvas unless it says otherwise. */
  size?: ChatSize;
}

/** How long a step stays before the next one plays, in milliseconds: long enough to read what it did. */
const stepMs = 1500;

const looks: Record<ChatSize, { bar: string; text: string }> = {
  page: { bar: "space-y-2.5 px-3 py-4", text: "text-base" },
  panel: { bar: "space-y-2 p-3", text: "text-sm" },
};

/**
 * What a replay of a chat is steered with, where the box to write in is otherwise: one step back or on, playing the
 * steps one after another, and a slider to any of them. The slider has the keyboard when the replay starts, so the
 * arrow keys step through the chat; the space bar plays and pauses, and Escape ends the replay.
 */
export function ReplayBar({ played, steps, onPlayed, onExit, size = "panel" }: ReplayBarProps) {
  const look = looks[size];
  const [playing, setPlaying] = useState(false);
  const slider = useRef<HTMLInputElement>(null);
  useEffect(() => slider.current?.focus(), []);
  const atEnd = played >= steps;
  /** Goes to a step, by how many are then played. Whatever reaches the chat's last step ends the playing. */
  const go = useCallback(
    (to: number) => {
      onPlayed(to);
      if (to >= steps) setPlaying(false);
    },
    [onPlayed, steps]
  );
  // Playing goes on a step at a time.
  useEffect(() => {
    if (!playing) return;
    const next = setTimeout(() => go(played + 1), stepMs);
    return () => clearTimeout(next);
  }, [playing, played, go]);

  /** Plays from where the replay stands, or from the start once it stands at the end. */
  function play() {
    if (atEnd) onPlayed(1);
    setPlaying(steps > 1);
  }
  function handleKeyDown(event: KeyboardEvent) {
    if (event.key === "Escape") onExit();
    // On a button the space bar presses the button, as everywhere.
    if (event.key !== " " || event.target instanceof HTMLButtonElement) return;
    event.preventDefault();
    if (playing) setPlaying(false);
    else play();
  }

  return (
    <div
      role="group"
      aria-label="Replay of the chat"
      className={cn("shrink-0 border-t", look.bar, look.text)}
      onKeyDown={handleKeyDown}>
      <div className="flex items-center gap-2">
        <p
          role="status"
          className="min-w-0 flex-1 truncate">
          <span className="font-medium">Replay</span>
          <span className="text-muted-foreground tabular-nums">
            {" "}
            · step {played} of {steps}
          </span>
        </p>
        <Button
          variant="outline"
          size="sm"
          onClick={onExit}>
          Back to the chat
        </Button>
      </div>
      <div className="flex items-center gap-1">
        <Button
          variant="ghost"
          size="icon"
          aria-label="Previous step"
          title="Previous step"
          disabled={played <= 1}
          onClick={() => go(played - 1)}>
          <SkipBackIcon />
        </Button>
        <Button
          variant="ghost"
          size="icon"
          aria-label={playing ? "Pause" : "Play"}
          title={playing ? "Pause" : "Play the steps one after another"}
          onClick={() => (playing ? setPlaying(false) : play())}>
          {playing ? <PauseIcon /> : <PlayIcon />}
        </Button>
        <Button
          variant="ghost"
          size="icon"
          aria-label="Next step"
          title="Next step"
          disabled={atEnd}
          onClick={() => go(played + 1)}>
          <SkipForwardIcon />
        </Button>
        <input
          ref={slider}
          type="range"
          aria-label="Step of the chat"
          aria-valuetext={`Step ${played} of ${steps}`}
          min={1}
          max={steps}
          step={1}
          value={played}
          className="ml-2 h-8 min-w-0 flex-1 cursor-pointer accent-primary"
          onChange={event => go(Number(event.target.value))}
        />
      </div>
    </div>
  );
}
