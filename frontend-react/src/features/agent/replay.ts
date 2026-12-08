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

// A replay of a chat: the chat again, step by step, as it went. A chat is its steps, each a person's message or one
// step of the agent's answer, so a replay is how many of them have been played. A step that changed the chat's
// workflow says which version of it the change saved (the `workflow` of what edit_workflow answers), which is how a
// replay knows what the workflow was at each step.

import type { ChatStep } from "./protocol";

/** The chat's workflow as it was at a point of a replay, by the numbers of its versions, which count from 1. */
export interface ReplayedWorkflow {
  /** The version it was then: 0 for before its first version, when there was nothing in it. */
  version: number;
  /** The version since which what changed is marked, where the step the replay stands at changed the workflow. */
  since?: number;
}

/** Where a replay stands in a chat. */
export interface ReplayPoint {
  /** How many of the chat's steps have been played, from 1 to all of them. */
  played: number;
  /** The step it stands at, the last one played, by its id. */
  step: string;
  /** The chat's workflow as it was there. None for a chat none of whose steps says what it saved. */
  workflow?: ReplayedWorkflow;
}

/** The versions of the chat's workflow that a step saved, by their numbers, in the order it saved them. */
function versionsOf(step: ChatStep): number[] {
  return (step.toolResults ?? [])
    .filter(result => !result.isError)
    .map(result => (result.output as { workflow?: { version?: unknown } } | null)?.workflow?.version)
    .filter((version): version is number => typeof version === "number" && Number.isInteger(version) && version > 0);
}

/**
 * The chat's workflow as it was once `upTo` of the chat's steps were played. At a step that saved it, it is what the
 * step saved, with what changed since the version before the step's first. After that it is what was saved last.
 * Before the chat's first change it is the version that change found, which is the one before it.
 */
function workflowAt(steps: ChatStep[], upTo: number): ReplayedWorkflow | undefined {
  const own = versionsOf(steps[upTo - 1]);
  if (own.length > 0) return { version: own.at(-1)!, since: own[0] - 1 };
  const before = steps
    .slice(0, upTo - 1)
    .flatMap(versionsOf)
    .at(-1);
  if (before !== undefined) return { version: before };
  const after = steps.slice(upTo).flatMap(versionsOf).at(0);
  return after === undefined ? undefined : { version: after - 1 };
}

/** Where a replay that has played `played` of a chat's steps stands. None in a chat that has no step. */
export function replayPoint(steps: ChatStep[], played: number): ReplayPoint | undefined {
  const upTo = Math.min(Math.max(Math.trunc(played), 1), steps.length);
  const last = steps.at(upTo - 1);
  if (!last) return undefined;
  const workflow = workflowAt(steps, upTo);
  return { played: upTo, step: last.id, ...(workflow && { workflow }) };
}

/** How many steps a replay that starts at a turn has played: up to the turn's message, which is its first step. */
export function playedAt(steps: ChatStep[], turnId: string): number {
  const first = steps.findIndex(step => step.messageId === turnId);
  return first < 0 ? 1 : first + 1;
}
