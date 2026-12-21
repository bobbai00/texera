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

// The results of earlier executions that still hold for a workflow as it is. The execution shown has a result for
// each operator it kept one of. For any other operator, as one on a branch the last execution left out, an earlier
// execution of the user's may keep a result that their next execution would read in place of computing it again:
// that one is shown too, marked as earlier, until the operator, one it depends on or a file one of them reads
// changes. One rule says both what an execution reuses and what is shown here, and the Dashboard service keeps it.

import { keepPreviousData, useQueries, useQuery } from "@tanstack/react-query";
import { useCallback, useMemo } from "react";
import { useDelayed } from "@/components/use-delayed";
import type { OperatorResult } from "@/lib/execution/client";
import type { WorkflowContent } from "@/lib/workflow/model";
import { executablePart, type SentWorkflow, sentWorkflow, upstreamFirst } from "@/lib/workflow/plan";
import { type KeptResult, keptResultQuery, type SavedResult, savedResults } from "./api";
import type { Execution } from "./use-execution";

/** How long after the last change to the workflow the results that hold for it are asked for. */
export const earlierResultsDelayMs = 700;

const none: SavedResult[] = [];

/**
 * The saved results as the canvas shows a result, on a chip and in the card it opens, by the operator of each: a table by the rows
 * it is recorded to have, and a visualization once its page is read. One that the execution shown has a result of
 * is left out, as that result is the one shown, and so is a visualization whose page could not be read. So these
 * and the results of the execution shown never name the same operator.
 */
export function earlierResults(
  saved: SavedResult[],
  shown: Record<string, unknown>,
  pages: Record<string, KeptResult | undefined>
): Record<string, OperatorResult> {
  const results: Record<string, OperatorResult> = {};
  for (const { operatorId, visualization, executionId, endedAt, totalRows } of saved) {
    if (operatorId in shown) continue;
    const earlier = { executionId, ...(endedAt !== undefined && { endedAt }) };
    const page = pages[operatorId];
    if (!visualization) results[operatorId] = { kind: "table", totalRows, revision: 0, earlier };
    else if (page?.kind === "visualization") results[operatorId] = { ...page, revision: 0, earlier };
  }
  return results;
}

/**
 * The results of the user's earlier executions that still hold for the workflow as it is on the canvas, for the
 * operators the execution shown has no result of. They are asked for again a moment after the part of the workflow
 * that can be executed changes, and when another execution is shown; until the answer is there, the last one stands.
 * Nothing is asked while the execution shown has a result of every operator.
 */
export function useEarlierResults(
  workflowId: number,
  content: WorkflowContent,
  /** Why each operator that cannot be executed cannot, by its id: such an operator has no result that holds. */
  problems: Record<string, string>,
  { snapshot, recorded, warehouse }: Pick<Execution, "snapshot" | "recorded" | "warehouse">
): Record<string, OperatorResult> {
  const shown = snapshot.results;
  const workflow = useMemo(() => executablePart(sentWorkflow(content), problems), [content, problems]);
  // The workflow is asked about as it was a moment ago, and only if the execution shown lacks a result of it.
  const workflowKey = useDelayed(JSON.stringify(workflow), earlierResultsDelayMs);
  const asked = useMemo(() => JSON.parse(workflowKey) as SentWorkflow, [workflowKey]);
  const lacking = upstreamFirst(asked).some(operatorId => !(operatorId in shown));
  const { data: saved = none } = useQuery({
    // What holds changes with the workflow, and with each execution that is created, which the one shown tells.
    queryKey: [
      "savedResults",
      workflowId,
      warehouse?.id ?? null,
      recorded?.id ?? snapshot.executionId ?? null,
      workflowKey,
    ],
    queryFn: () => savedResults(workflowId, asked, warehouse?.id),
    enabled: lacking,
    placeholderData: keepPreviousData,
    retry: false,
  });
  const wanted = useMemo(() => saved.filter(({ operatorId }) => !(operatorId in shown)), [saved, shown]);
  const visualizations = useMemo(() => wanted.filter(({ visualization }) => visualization), [wanted]);
  const pages = useQueries({
    queries: visualizations.map(each => keptResultQuery(each.executionId, each)),
    combine: useCallback(
      (read: { data: KeptResult | undefined }[]) =>
        Object.fromEntries(visualizations.map(({ operatorId }, index) => [operatorId, read.at(index)?.data])),
      // What is read is told apart by the results it is read for.
      [visualizations]
    ),
  });
  return useMemo(() => earlierResults(wanted, shown, pages), [wanted, shown, pages]);
}
