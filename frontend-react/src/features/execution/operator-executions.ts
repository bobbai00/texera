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

// What executions recorded of each operation of a workflow (design/workflow-graph.md, "Step 4: An Operation Is A
// Record"), as the catalog answers it: the executions of an operation, newest first, and the history of what one made,
// run by run, with the words the cards say them in. Whoever owns the workflow or was given access to it reads every
// execution's record; anyone else only their own.

import { queryOptions } from "@tanstack/react-query";
import {
  getOperatorExecutionHistory,
  listOperatorExecutions,
  type ExecutionMessage,
  type OperatorExecution,
  type OperatorOutput,
  type OperatorRead,
} from "@/components/resource/catalog";
import { formatRows } from "@/lib/format";
import { executionsKey, openExecutionPollMs } from "./api";

/** How many of an operation's executions its card lists, the newest. */
export const executionsListed = 20;

/** Whether a record's execution is still under way: until it is closed, it says neither when it ended nor how. */
const underWay = (record: OperatorExecution) => record.endedAt === undefined;

/** Records are read again while one of them is of an execution under way, until it is closed. */
const whileUnderWay = (records: OperatorExecution[] | undefined) =>
  records?.some(underWay) ? openExecutionPollMs : false;

/**
 * The newest executions of an operation, each with what it recorded of the operation. `shown` is the execution the
 * canvas shows: they are read again once it is another, as a new one is a new record.
 */
export function operatorExecutionsQuery(workflowId: number, operatorId: string, shown?: number) {
  return queryOptions({
    queryKey: [...executionsKey(workflowId), "operators", operatorId, shown ?? 0],
    queryFn: async ({ signal }) => {
      const { data } = await listOperatorExecutions({
        path: { rid: workflowId, operatorId },
        query: { limit: executionsListed },
        signal,
        throwOnError: true,
      });
      return data.items;
    },
    refetchInterval: query => whileUnderWay(query.state.data),
  });
}

/**
 * The history of what an operation made in an execution: its record, then the records of what made the rows it read,
 * run by run, each before the records of what it read.
 */
export function operatorHistoryQuery(workflowId: number, executionId: number, operatorId: string) {
  return queryOptions({
    queryKey: [...executionsKey(workflowId), executionId, "operators", operatorId, "history"],
    queryFn: async ({ signal }) => {
      const { data } = await getOperatorExecutionHistory({
        path: { rid: workflowId, eid: executionId, operatorId },
        signal,
        throwOnError: true,
      });
      return data.items;
    },
    refetchInterval: query => whileUnderWay(query.state.data),
  });
}

/**
 * The names of the operations of each workflow in a history, by workflow and then id: as its records have them, as they
 * ran, else, for the workflow `workflowId`, as the canvas has them now.
 */
export function historyNames(
  records: OperatorExecution[],
  workflowId: number,
  operatorNames: Record<string, string>
): Map<number, Record<string, string>> {
  const names = new Map<number, Record<string, string>>([[workflowId, { ...operatorNames }]]);
  for (const record of records) {
    names.set(record.workflow, {
      ...names.get(record.workflow),
      [record.operatorId]: record.name ?? record.operatorType,
    });
  }
  return names;
}

/** An operation as a record names it: by the name it went by as it ran, or as the canvas has it now, or its type. */
export const operationNameOf = (
  { name, operatorId, operatorType }: Pick<OperatorExecution, "name" | "operatorId" | "operatorType">,
  operatorNames: Record<string, string>
) => name ?? operatorNames[operatorId] ?? operatorType;

/** How an operation ended in an execution, and the class of the dot that says it. */
export function outcomeOf(record: OperatorExecution): { label: string; dot: string } {
  if (record.reused) return { label: "Reused", dot: "bg-success" };
  switch (record.outcome) {
    case "completed":
      return { label: "Completed", dot: "bg-success" };
    case "failed":
      return { label: "Failed", dot: "bg-destructive" };
    case "killed":
      return { label: "Killed", dot: "bg-destructive" };
    default:
      return underWay(record)
        ? { label: "Running", dot: "bg-warning" }
        : { label: "Ended, how is not known", dot: "bg-muted-foreground" };
  }
}

/** Who asked for an execution: a person, or the agent for the person whose chat message it answered. */
export function askedWords({ askedBy, askedIn }: OperatorExecution): string {
  const who = askedBy?.name ?? "someone";
  return askedIn ? `The agent, for ${who}` : `Asked by ${who}`;
}

/**
 * Who approved an execution the agent asked for: whoever picked Approve, or no one, where the agent was let go on
 * without asking. A person's own execution needs no approval, and is said none of.
 */
export function approvedWords({ askedIn, approvedBy }: OperatorExecution): string | undefined {
  if (!askedIn) return undefined;
  return approvedBy ? `Approved by ${approvedBy.name}` : "Approved by no one: the agent ran it without asking";
}

/** The words of a part of a message's content, where it is a part of text. */
const textOf = (part: unknown) =>
  typeof part === "object" && part !== null && "text" in part && typeof part.text === "string" ? part.text : undefined;

/** What a chat message says, as text: a message's content is text, or a list of parts, some of them text. */
export function messageText({ message }: ExecutionMessage): string | undefined {
  const content = message?.content;
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return undefined;
  const parts: unknown[] = content;
  const text = parts
    .map(textOf)
    .filter(each => each !== undefined)
    .join(" ");
  return text || undefined;
}

/**
 * What an operation read, in a line: a version of a dataset, a model or a kept result, with the file; an external
 * resource at its commit, with the file and the function; or the result another operation of the workflow makes.
 */
export function readWords(read: OperatorRead, operatorNames: Record<string, string>): string {
  const file = [read.file, read.symbol].filter(Boolean).join(" · ");
  const withFile = (what: string) => (file ? `${what} · ${file}` : what);
  switch (read.kind) {
    case "dataset":
    case "model":
      return withFile(`${read.name ?? `A ${read.kind} you may not read`} v${read.vno}`);
    case "result":
      return withFile(`${read.name ?? "A kept result you may not read"} v${read.vno}`);
    case "external-resource":
      return withFile(`${read.name ?? "An external resource you may not read"} @ ${read.revision?.slice(0, 7) ?? "?"}`);
    default: {
      if (read.rid !== undefined) return withFile(read.name ?? "A resource that is gone");
      const maker = read.operation ?? read.madeBy?.operatorId;
      return maker ? `The result of ${operatorNames[maker] ?? maker}` : "A result of the workflow";
    }
  }
}

/**
 * Where the rows an operation read came from, for a record of `executionId`: computed in that execution, or in an
 * earlier one, whose result it reused or whose version of a kept result it read.
 */
export function madeWords(read: OperatorRead, executionId: number): string | undefined {
  const made = read.madeBy;
  if (!made) return undefined;
  return made.eid === executionId ? "computed in this execution" : `made by execution #${made.eid}`;
}

/** What an output of an operation gave: how many rows, the version of a kept result it became, or where it was reused. */
export function outputWords(output: OperatorOutput): string {
  const parts = [output.rows === undefined ? "No rows counted" : formatRows(output.rows)];
  if (output.version) parts.push(`kept as v${output.version.vno}`);
  if (output.reusedFrom !== undefined) parts.push(`reused from execution #${output.reusedFrom}`);
  return parts.join(" · ");
}
