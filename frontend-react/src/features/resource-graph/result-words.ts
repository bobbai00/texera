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

// The words a result is drawn with on a graph of resources, apart from how it is drawn.

import { formatRows } from "@/lib/format";
import type { ResultState, ResultStatus } from "@/lib/resource-graph/states";

/** Where a result stands, as its title and a screen reader say it. */
export const stateWords: Record<ResultState, string> = {
  planned: "not executed yet",
  running: "being made",
  kept: "kept",
  "not-kept": "made, not kept",
  failed: "failed",
};

/** Where a result stands whose operator the execution reused, so that nothing of it was made: no rows are said. */
const reusedWords = "reused, not executed";

/** Where a result stands, as its title and a screen reader say it: by its state, or that its operator was reused. */
export const standingWords = (status: ResultStatus) =>
  status.reused && status.state === "not-kept" ? reusedWords : stateWords[status.state];

/** What a tile says first where it knows no rows, by its state. */
const headlines: Record<ResultState, string> = {
  planned: "Not executed yet",
  running: "Executing…",
  kept: "Kept",
  "not-kept": "Not kept",
  failed: "Failed",
};

const columnsOf = (count: number) => `${count} ${count === 1 ? "column" : "columns"}`;

/**
 * What a result's tile says of it: first how much it holds, or what it is, or, where neither is known, where it stands,
 * as that its operator was reused, and never that it holds no rows because its operator did not execute; then how many
 * columns it has, and the version of a result the workflow keeps that holds it. A failed result says so first,
 * whatever it holds.
 */
export function resultWords(status: ResultStatus): { headline: string; detail?: string } {
  const headline =
    status.state === "failed"
      ? headlines.failed
      : status.visualization
        ? "Visualization"
        : status.rows !== undefined
          ? formatRows(status.rows)
          : status.reused && status.state === "not-kept"
            ? "Reused"
            : headlines[status.state];
  const columns = status.visualization || status.columns === undefined ? [] : [columnsOf(status.columns)];
  const version = status.version === undefined ? [] : [`v${status.version}`];
  const detail = [...columns, ...version].join(" · ");
  return { headline, ...(detail && { detail }) };
}
