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

// The user's last execution of a workflow, as the services keep it. A computing unit shows a workflow's execution
// only while someone watches it, and for half a minute after: whoever opens the workflow later, or with no unit at
// all, is shown the last execution they started from its record instead, with how it ended, what each operator did,
// and the results it still keeps. It is the user's own, since the results of an execution are for whoever started it.

import { useQueries, useQuery } from "@tanstack/react-query";
import { useCallback, useMemo } from "react";
import {
  activeStates,
  answeredState,
  type ExecutionSnapshot,
  type OperatorProgress,
  type OperatorResults,
  operatorsAt,
} from "@/lib/execution/client";
import type { ExecutionState, ExecutionStateAnswer } from "@/lib/execution/protocol";
import {
  executionStateQuery,
  executionStatisticsQuery,
  type KeptResult,
  type KeptResultEntry,
  keptResultQuery,
  keptResultsQuery,
  type OperatorStatistics,
  ownLatestExecutionQuery,
} from "./api";

/** An execution that has ended, as it is recorded, with what a canvas and the execution's panel show of an execution. */
export interface RecordedExecution extends Pick<ExecutionSnapshot, "state" | "operators" | "results" | "errors"> {
  id: number;
  /** In epoch milliseconds. */
  endedAt: number;
  /**
   * How far its results are read: still being read, read, though it may keep none, or not to be read, because the
   * service that keeps them did not say which there are.
   */
  kept: "reading" | "read" | "unreadable";
}

/**
 * An execution as its record tells it, if the record says it has ended: how it ended and why, what each operator
 * did, and the results it keeps. None of its operators is still at work: one that was when it was last sampled
 * ended as the execution did.
 */
export function recordedExecution(
  standing: ExecutionStateAnswer,
  statistics: OperatorStatistics[],
  kept: Record<string, Record<number, KeptResult>>,
  read: RecordedExecution["kept"] = "read"
): RecordedExecution | undefined {
  const ending = answeredState(standing);
  if (!ending || activeStates.has(ending.state)) return undefined;
  const { state, errors } = ending;
  // An operator the execution reused completed with no worker: its record keeps no other word of it.
  const operators: Record<string, OperatorProgress> = Object.fromEntries(
    statistics.map(({ operatorId, inputRows, outputRows, workers, status }) => [
      operatorId,
      {
        state: activeStates.has(status as ExecutionState) ? state : status,
        inputRows,
        outputRows,
        ...(status === "Completed" && workers === 0 && { reused: true }),
      },
    ])
  );
  // A recorded result is read once and does not change, so it has the one revision, before any that a unit counts.
  const results: Record<string, OperatorResults> = Object.fromEntries(
    Object.entries(kept).map(([operatorId, outputs]) => [
      operatorId,
      Object.fromEntries(Object.entries(outputs).map(([port, result]) => [port, { ...result, revision: 0 }])),
    ])
  );
  return {
    id: standing.eid,
    endedAt: standing.timeMs,
    state,
    operators: operatorsAt(state, operators),
    results,
    errors,
    kept: read,
  };
}

/**
 * The last execution of the workflow that this user started and that has ended, from its record, while `wanted`.
 * It is asked for anew once a unit has shown another execution, `after`, which may be newer. A result that cannot
 * be read is not there, and neither is any once the execution keeps none. None while the user has not executed the
 * workflow.
 */
export function useRecordedExecution(
  workflowId: number,
  wanted: boolean,
  after: number | undefined
): RecordedExecution | undefined {
  const own = ownLatestExecutionQuery(workflowId);
  const { data: id = null } = useQuery({ ...own, queryKey: [...own.queryKey, after ?? 0], enabled: wanted });
  const found = wanted && id !== null;
  // How an execution that has ended stands, and what its operators did, do not change.
  const { data: standing } = useQuery({ ...executionStateQuery(id ?? 0), enabled: found, staleTime: Infinity });
  const { data: statistics } = useQuery({ ...executionStatisticsQuery(workflowId, id ?? 0), enabled: found });
  const { data: entries, isError: unlisted } = useQuery({ ...keptResultsQuery(id ?? 0), enabled: found });
  const { kept, reading, failed } = useQueries({
    queries: found && entries ? entries.map(entry => keptResultQuery(id, entry)) : [],
    combine: useCallback(
      (read: ResultRead[]) => ({
        kept: keptBy(entries ?? [], read),
        reading: read.some(each => each.isPending),
        failed: read.some(each => each.isError),
      }),
      // What is read is told apart by the entries it is read for.
      [entries]
    ),
  });
  // Results of which some were read are shown; where none was, and not for want of any, that is said.
  const noneRead = failed && Object.keys(kept).length === 0;
  const read = unlisted
    ? "unreadable"
    : entries === undefined || reading
      ? "reading"
      : noneRead
        ? "unreadable"
        : "read";
  return useMemo(
    () => (found && standing ? recordedExecution(standing, statistics ?? [], kept, read) : undefined),
    [found, standing, statistics, kept, read]
  );
}

/** What is known of one result that is being read. */
interface ResultRead {
  data: KeptResult | undefined;
  isPending: boolean;
  isError: boolean;
}

/**
 * The results that were read, by the operator of each and then its output's index: one that could not be read, or is
 * not read yet, is left out.
 */
function keptBy(entries: KeptResultEntry[], read: ResultRead[]): Record<string, Record<number, KeptResult>> {
  const kept: Record<string, Record<number, KeptResult>> = {};
  entries.forEach(({ operatorId, port }, index) => {
    // Nothing is read while the execution is not wanted, whatever entries are remembered of it.
    const result = read.at(index)?.data;
    if (result) (kept[operatorId] ??= {})[port] = result;
  });
  return kept;
}
