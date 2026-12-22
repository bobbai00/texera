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

import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { ErrorAlert } from "@/components/feedback/error-alert";
import { historyNames, operationNameOf, operatorHistoryQuery } from "../operator-executions";
import { OperatorExecutionDetails } from "./operator-execution-details";
import { OperatorExecutionSummary } from "./operator-execution-summary";

export interface ResultHistoryProps {
  workflowId: number;
  /** The execution whose rows of the result are shown, or that made the version of it shown. */
  executionId: number;
  /** The operation that makes the result. */
  operatorId: string;
  /** The name of each operator of the workflow on the canvas, by its id, where the history is shown beside it. */
  operatorNames?: Record<string, string>;
}

const none: Record<string, string> = {};

/**
 * Where a result came from, run by run: the record of the operation that made it in the execution shown, then the
 * records of what made the rows it read, in that execution or an earlier one, back to the versions of datasets and
 * models it began from, each before the records of what it read. Each says the resources it read, and opens to all it
 * recorded.
 */
export function ResultHistory({ workflowId, executionId, operatorId, operatorNames = none }: ResultHistoryProps) {
  const { data: records, error } = useQuery(operatorHistoryQuery(workflowId, executionId, operatorId));
  const [opened, open] = useState<string>();
  if (error) return <ErrorAlert error={error} />;
  if (!records) return <p className="text-sm text-muted-foreground">Reading where it came from…</p>;
  if (records.length === 0) {
    return <p className="text-sm text-muted-foreground">Execution #{executionId} has no record of it.</p>;
  }
  const names = historyNames(records, workflowId, operatorNames);
  return (
    <ol
      aria-label="History"
      className="space-y-1">
      {records.map(record => {
        const key = `${record.eid}/${record.operatorId}`;
        const isOpen = opened === key;
        const namesOfItsWorkflow = names.get(record.workflow) ?? none;
        return (
          <li
            key={key}
            className="rounded-md border">
            <button
              type="button"
              aria-expanded={isOpen}
              className="w-full rounded-md p-2 outline-none hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring/50"
              onClick={() => open(isOpen ? undefined : key)}>
              <OperatorExecutionSummary
                record={record}
                name={operationNameOf(record, namesOfItsWorkflow)}
                operatorNames={namesOfItsWorkflow}
                sources
              />
            </button>
            {isOpen && (
              <div className="border-t p-2">
                <OperatorExecutionDetails
                  record={record}
                  operatorNames={namesOfItsWorkflow}
                />
              </div>
            )}
          </li>
        );
      })}
    </ol>
  );
}
