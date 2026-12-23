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
import type { OperatorExecution } from "@/components/resource/catalog";
import { formatTime } from "@/lib/format";
import { approvedWords, askedWords, outcomeOf, readWords } from "../operator-executions";

export interface OperatorExecutionSummaryProps {
  record: OperatorExecution;
  /** The operation's name, where the summary is among the records of several operations. */
  name?: string;
  /** The name of each operator on the canvas, by its id, to name what the operation read. */
  operatorNames: Record<string, string>;
  /** Whether to say what resources the operation read, as a history does to show where it began. */
  sources?: boolean;
}

/**
 * One execution of an operation, in a few lines: which execution, how the operation ended, when and who asked, who
 * approved on a line of its own, so that a narrow card still shows it, and, where it is asked for, the resources it
 * read.
 */
export function OperatorExecutionSummary({ record, name, operatorNames, sources }: OperatorExecutionSummaryProps) {
  const { label, dot } = outcomeOf(record);
  const approved = approvedWords(record);
  const read = sources ? record.reads.filter(each => each.rid !== undefined) : [];
  return (
    <span className="flex min-w-0 flex-col gap-0.5 text-left">
      <span className="flex min-w-0 items-center gap-1.5 text-sm">
        <span
          aria-hidden
          className={cn("size-2 shrink-0 rounded-full", dot)}
        />
        <span className="min-w-0 truncate font-medium">
          {name && `${name} · `}Execution #{record.eid}
        </span>
        <span className="ml-auto shrink-0 text-xs text-muted-foreground">{label}</span>
      </span>
      <span className="truncate text-xs text-muted-foreground">
        {formatTime(record.startedAt)} · {askedWords(record)}
      </span>
      {approved && <span className="truncate text-xs text-muted-foreground">{approved}</span>}
      {read.length > 0 && (
        <span className="truncate text-xs text-muted-foreground">
          Read {read.map(each => readWords(each, operatorNames)).join("; ")}
        </span>
      )}
    </span>
  );
}
