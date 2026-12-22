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

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo } from "react";
import { diffContent, marksOf, type Marks, shownWith, type WorkflowDiff } from "@/lib/workflow/diff";
import { emptyContent, type WorkflowContent } from "@/lib/workflow/model";
import type { WorkflowVersion } from "@/lib/workflow/versions";
import { workflowHistoryQuery } from "./api";

/** What a version is shown against: the version before it, or the workflow as it is now. */
export type Comparison = "previous" | "now";

/** The workflow as it was, looked at in place of the workflow as it is, and how it differs from what it is compared with. */
export interface PastView {
  diff: WorkflowDiff;
  /** What the canvas draws: the workflow as it was, with what is not in it put back, to be drawn as removed. */
  shown: WorkflowContent;
  marks: Marks;
}

/** A version being looked at, and how it differs from what it is compared with. */
export interface VersionView extends PastView {
  version: WorkflowVersion;
  /** The versions just before and just after it, to step to. */
  older?: WorkflowVersion;
  newer?: WorkflowVersion;
}

/**
 * The workflow as it was at a point of what changed it, as a replay of a chat with the agent asks for it step by step,
 * by the numbers of its versions, which count from 1.
 */
export interface PastWorkflow {
  /** The version it was then: 0 for before its first version, when there was nothing in it. */
  version: number;
  /** The version since which what changed is marked. Without it, nothing is. */
  since?: number;
}

export interface WorkflowHistoryState {
  /** The workflow's versions, newest first, once they are read. */
  versions: WorkflowVersion[] | undefined;
  error: Error | null;
  /** The version asked for, once the versions are read. */
  view: VersionView | undefined;
  /** The workflow as it was at the point asked for, once the versions are read, if they hold it. */
  past: PastView | undefined;
}

interface Options {
  workflowId: number;
  /** Whether the versions are wanted at all, as while the history is open or a version is shown. */
  active: boolean;
  /** The version to look at, by its id. */
  versionId: number | undefined;
  comparison: Comparison;
  /** The point at which to look at the workflow as it was, if it is looked at so. */
  at?: PastWorkflow;
  /** The workflow as it is now, in the room. */
  content: WorkflowContent;
  /** Whether everything in the room is saved: each save makes a version, so the versions are read again. */
  saved: boolean;
}

/**
 * A workflow's versions, read while they are wanted and again after each save, and what is looked at of them: one
 * version, or the workflow as it was at a point.
 */
export function useWorkflowHistory({
  workflowId,
  active,
  versionId,
  comparison,
  at,
  content,
  saved,
}: Options): WorkflowHistoryState {
  const queryClient = useQueryClient();
  const { data: versions, error } = useQuery({ ...workflowHistoryQuery(workflowId), enabled: active });
  useEffect(() => {
    if (saved) void queryClient.invalidateQueries({ queryKey: workflowHistoryQuery(workflowId).queryKey });
  }, [saved, workflowId, queryClient]);

  const view = useMemo((): VersionView | undefined => {
    const index = versions?.findIndex(each => each.id === versionId) ?? -1;
    if (!versions || index < 0) return undefined;
    const version = versions[index];
    const older = versions.at(index + 1);
    const before = comparison === "now" ? content : (older?.content ?? emptyContent);
    const diff = diffContent(before, version.content);
    return { version, older, newer: versions.at(index - 1), diff, shown: shownWith(diff), marks: marksOf(diff) };
  }, [versions, versionId, comparison, content]);

  const past = useMemo(() => (versions && at ? pastViewOf(versions, at) : undefined), [versions, at]);

  return { versions, error, view, past };
}

/** The workflow as it was at a point, from its versions. None when they do not hold a version the point names. */
export function pastViewOf(versions: WorkflowVersion[], at: PastWorkflow): PastView | undefined {
  // Before a workflow's first version there was nothing in it.
  const versioned = (number: number) =>
    number === 0 ? emptyContent : versions.find(each => each.number === number)?.content;
  const then = versioned(at.version);
  const before = at.since === undefined ? then : versioned(at.since);
  if (!then || !before) return undefined;
  const diff = diffContent(before, then);
  return { diff, shown: shownWith(diff), marks: marksOf(diff) };
}
