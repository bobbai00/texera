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
// each output it kept one of. For any other output, as one of an operator on a branch the last execution left out,
// an earlier execution of the user's may keep a result that their next execution would read in place of computing it
// again: that one is shown too, marked as earlier, until the operator, one it depends on or a file one of them reads
// changes. One rule says both what an execution reuses and what is shown here, and the Dashboard service keeps it. The
// same answer says which version of a result the workflow keeps holds each result shown, where one does.

import { keepPreviousData, useQueries, useQuery } from "@tanstack/react-query";
import { useCallback, useMemo } from "react";
import { useDelayed } from "@/components/use-delayed";
import { type OperatorResults, resultOf } from "@/lib/execution/client";
import { portIndex, type WorkflowContent } from "@/lib/workflow/model";
import { executablePart, sentWorkflow } from "@/lib/workflow/graph";
import { type KeptResult, keptResultQuery, type SavedResult, savedResults } from "./api";
import type { Execution } from "./use-execution";

/** How long after the last change to the workflow the results that hold for it are asked for. */
export const earlierResultsDelayMs = 700;

const none: SavedResult[] = [];

/** What is read of saved visualizations, by the operator of each and then its output's index. */
type Pages = Record<string, Record<number, KeptResult | undefined>>;

/**
 * The saved results as the canvas shows a result, on a tile and in the card it opens, by the operator of each and then
 * its output's index: a table by the rows it is recorded to have, and a visualization once its page is read. One that
 * the execution shown has a result of is left out, as that result is the one shown, and so is a visualization whose
 * page could not be read. So these and the results of the execution shown never name the same output.
 */
export function earlierResults(
  saved: SavedResult[],
  shown: Record<string, OperatorResults>,
  pages: Pages
): Record<string, OperatorResults> {
  const results: Record<string, OperatorResults> = {};
  for (const { operatorId, port, visualization, executionId, endedAt, totalRows, version } of saved) {
    if (resultOf(shown, operatorId, port)) continue;
    const earlier = { executionId, ...(endedAt !== undefined && { endedAt }) };
    const held = { revision: 0, earlier, ...(version !== undefined && { version }) };
    const page = pages[operatorId]?.[port];
    if (!visualization) (results[operatorId] ??= {})[port] = { kind: "table", totalRows, ...held };
    else if (page?.kind === "visualization") (results[operatorId] ??= {})[port] = { ...page, ...held };
  }
  return results;
}

/**
 * The execution's own results, each with the version of a result the workflow keeps that holds it: the version that a
 * saved result of the same output names, where that saved result is the execution's own, found under the key the
 * output has now. So a result of an operator that changed since the execution has none.
 */
export function withVersions(
  own: Record<string, OperatorResults>,
  saved: SavedResult[],
  executionId: number | undefined
): Record<string, OperatorResults> {
  const results = { ...own };
  for (const { operatorId, port, executionId: keptBy, version } of saved) {
    const result = resultOf(own, operatorId, port);
    if (result && version !== undefined && keptBy === executionId) {
      results[operatorId] = { ...results[operatorId], [port]: { ...result, version } };
    }
  }
  return results;
}

/** What is shown of each operator's outputs: the execution's own results, and an earlier one for an output it has none of. */
export function withEarlier(
  own: Record<string, OperatorResults>,
  earlier: Record<string, OperatorResults>
): Record<string, OperatorResults> {
  const results = { ...own };
  for (const [operatorId, outputs] of Object.entries(earlier)) results[operatorId] = { ...outputs, ...own[operatorId] };
  return results;
}

/**
 * What is shown of each output of each operator, for the workflow as it is on the canvas: the execution's own results,
 * and, for an output it has none of, the result of an earlier execution of the user's that still holds; each with the
 * version of a result the workflow keeps that holds it, where one does. The service is asked again a moment after the
 * part of the workflow that can be executed changes, when another execution is shown, and once the one shown is
 * closed, when the versions of what it kept are made; until the answer is there, the last one stands. Nothing is asked
 * while the execution shown has a result of every output and the workflow keeps none.
 */
export function useResultsShown(
  workflowId: number,
  content: WorkflowContent,
  /** Why each operator that cannot be executed cannot, by its id: such an operator has no result that holds. */
  problems: Record<string, string>,
  { snapshot, recorded, warehouse, closed }: Pick<Execution, "snapshot" | "recorded" | "warehouse" | "closed">
): Record<string, OperatorResults> {
  const shown = snapshot.results;
  const executionId = recorded?.id ?? snapshot.executionId;
  const workflow = useMemo(() => executablePart(sentWorkflow(content), problems), [content, problems]);
  // The workflow is asked about as it was a moment ago, and only if the execution shown lacks a result of it or the
  // workflow keeps a result, whose version is asked.
  const workflowKey = useDelayed(JSON.stringify(workflow), earlierResultsDelayMs);
  const asked = useMemo(() => JSON.parse(workflowKey) as WorkflowContent, [workflowKey]);
  const lacking = asked.results.some(({ operation, port }) => !resultOf(shown, operation, portIndex(port).index));
  const keeps = asked.results.some(result => result.kept);
  const { data: saved = none } = useQuery({
    // What holds changes with the workflow, with each execution that is created, which the one shown tells, and with
    // the close of the one shown, which makes the versions of what it kept.
    queryKey: ["savedResults", workflowId, warehouse?.id ?? null, executionId ?? null, closed, workflowKey],
    queryFn: () => savedResults(workflowId, asked, warehouse?.id),
    enabled: lacking || keeps,
    placeholderData: keepPreviousData,
    retry: false,
  });
  const wanted = useMemo(
    () => saved.filter(({ operatorId, port }) => !resultOf(shown, operatorId, port)),
    [saved, shown]
  );
  const visualizations = useMemo(() => wanted.filter(({ visualization }) => visualization), [wanted]);
  const pages = useQueries({
    queries: visualizations.map(each => keptResultQuery(each.executionId, each)),
    combine: useCallback(
      (read: { data: KeptResult | undefined }[]) => {
        const pages: Pages = {};
        visualizations.forEach(({ operatorId, port }, index) => {
          (pages[operatorId] ??= {})[port] = read.at(index)?.data;
        });
        return pages;
      },
      // What is read is told apart by the results it is read for.
      [visualizations]
    ),
  });
  return useMemo(
    () => withEarlier(withVersions(shown, saved, executionId), earlierResults(wanted, shown, pages)),
    [shown, saved, executionId, wanted, pages]
  );
}
