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

// Where each result of a resource graph stands, from what the editor knows of the execution it shows: what each
// operator did, what the execution kept of each of its outputs, or an earlier execution that still holds, and the
// columns the compiling service says each output has. A result is planned until its operator works on it, running
// while it does, kept when its rows are stored, not kept when it was made and nothing stored it, and failed when its
// operator failed or was stopped. Its outline on the canvas says which (design/workflow-graph.md).

import { type ExecutionSnapshot, type OperatorProgress, type OperatorResults, resultOf } from "@/lib/execution/client";
import type { ExecutionState } from "@/lib/execution/protocol";
import type { PortSchemas } from "@/lib/workflow/compilation";
import type { ResourceGraph } from "./graph";

export type ResultState = "planned" | "running" | "kept" | "not-kept" | "failed";

/** What a result is and where it stands. */
export interface ResultStatus {
  state: ResultState;
  /** How many rows it has, where that is known: those kept, or those its operator put out on its one output. */
  rows?: number;
  /** How many columns it has, where the compiling service has said. */
  columns?: number;
  /** Whether it is a visualization, a page to look at, rather than rows. */
  visualization: boolean;
  /** Whether what is kept of it is an earlier execution's, which still holds for the workflow as it is. */
  earlier: boolean;
  /** The engine's word for where its operator stands in the execution shown, where it stands anywhere. */
  operatorState?: string;
  /** Whether the execution shown reused its operator: it did not execute it. */
  reused?: boolean;
  /** The number of the version of a result the workflow keeps that holds it, where one does. */
  version?: number;
}

/** What the editor knows of the execution it shows, and of the workflow's columns, each by operator. */
export interface ExecutionShown {
  /** What each operator is doing, or did. */
  progress?: Record<string, OperatorProgress>;
  /** What was kept of each output of each operator: by the execution shown, or by an earlier one that still holds. */
  results?: Record<string, OperatorResults>;
  /** The columns each operator puts out on each of its outputs. */
  outputSchemas?: PortSchemas;
}

/** The states an operator is at work in, from starting to finishing: what it makes is being made. */
const working = new Set<string>([
  "Initializing",
  "Running",
  "Pausing",
  "Paused",
  "Resuming",
  "Recovering",
] satisfies ExecutionState[]);
/** The states an operator stopped in without finishing: what it was making was not made whole. */
const broken = new Set<string>(["Failed", "Killed", "Terminated"] satisfies ExecutionState[]);

/**
 * The visualization operators put out one column of a page of HTML (PythonVisualizationOpDesc.scala,
 * HtmlVizOpDesc.scala), as their results show it.
 */
const pageColumn = "html-content";

/**
 * What each operator did in an execution, as its graph says it. An operator that said it went wrong failed, though the
 * engine may still hold it at work: a UDF whose code raised says so in an error line, and the engine holds it, paused,
 * until the execution is stopped; and an operator a fatal error names is one the execution failed on. Once an
 * execution failed or was stopped, what it left at work stopped with it, though the engine says no more of it.
 */
export function progressOf(
  execution: Pick<ExecutionSnapshot, "state" | "operators" | "console" | "errors">
): Record<string, OperatorProgress> {
  const erred = new Set([
    ...Object.entries(execution.console)
      .filter(([, lines]) => lines.some(line => line.kind === "ERROR"))
      .map(([operatorId]) => operatorId),
    ...execution.errors.flatMap(error => (error.operatorId === undefined ? [] : [error.operatorId])),
  ]);
  const stopped = broken.has(execution.state);
  return Object.fromEntries(
    Object.entries(execution.operators).map(([operatorId, progress]) => {
      if (erred.has(operatorId)) return [operatorId, { ...progress, state: "Failed" }];
      if (stopped && working.has(progress.state)) return [operatorId, { ...progress, state: execution.state }];
      return [operatorId, progress];
    })
  );
}

/** Where each result of a graph stands, by its id. */
export function resultStatusesOf(graph: ResourceGraph, shown: ExecutionShown): Record<string, ResultStatus> {
  const statuses: Record<string, ResultStatus> = {};
  for (const operation of graph.operations) {
    const progress = operation.disabled ? undefined : shown.progress?.[operation.id];
    operation.makes.forEach((id, port) => {
      const kept = operation.disabled ? undefined : resultOf(shown.results, operation.id, port);
      const columns = shown.outputSchemas?.[operation.id]?.[port];
      const state = stateOf(progress?.state, kept !== undefined);
      // What an operator put out is counted over all its outputs, so it is one output's only where it has one; and
      // an operator the execution reused put out nothing it counted, so its rows are those of a result of it it read.
      const putOut =
        progress && !progress.reused && operation.makes.length === 1 && state !== "planned"
          ? progress.outputRows
          : undefined;
      const rows = kept?.kind === "table" ? kept.totalRows : putOut;
      statuses[id] = {
        state,
        ...(rows !== undefined && { rows }),
        ...(columns && { columns: columns.length }),
        visualization:
          kept?.kind === "visualization" || (columns?.length === 1 && columns[0].attributeName === pageColumn),
        earlier: kept?.earlier !== undefined,
        ...(progress && { operatorState: progress.state }),
        ...(progress?.reused && { reused: true }),
        ...(kept?.version !== undefined && { version: kept.version }),
      };
    });
  }
  return statuses;
}

/** Where a result stands, from its operator's state and whether rows of it are kept. */
function stateOf(operatorState: string | undefined, kept: boolean): ResultState {
  if (operatorState !== undefined && working.has(operatorState)) return "running";
  if (operatorState !== undefined && broken.has(operatorState)) return "failed";
  if (kept) return "kept";
  return operatorState === "Completed" ? "not-kept" : "planned";
}
