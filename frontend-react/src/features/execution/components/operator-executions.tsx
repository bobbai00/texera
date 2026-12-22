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
import { ChevronLeftIcon } from "lucide-react";
import { useState } from "react";
import { ErrorAlert } from "@/components/feedback/error-alert";
import { Button } from "@/components/ui/button";
import { operatorExecutionsQuery } from "../operator-executions";
import { OperatorExecutionDetails } from "./operator-execution-details";
import { OperatorExecutionSummary } from "./operator-execution-summary";

export interface OperatorExecutionsProps {
  workflowId: number;
  operatorId: string;
  /** The execution the canvas shows: once it is another, the list is read again. */
  shown?: number;
  /** The name of each operator on the canvas, by its id. */
  operatorNames: Record<string, string>;
}

/**
 * What an operation's card holds of the executions that ran it: the newest, each with how the operation ended, when,
 * who asked and who approved, and one opened in place of the list, with all it recorded.
 */
export function OperatorExecutions({ workflowId, operatorId, shown, operatorNames }: OperatorExecutionsProps) {
  const { data: records, error } = useQuery(operatorExecutionsQuery(workflowId, operatorId, shown));
  const [opened, open] = useState<number>();
  if (error) return <ErrorAlert error={error} />;
  if (!records) return <p className="text-sm text-muted-foreground">Reading its executions…</p>;
  if (records.length === 0) return <p className="text-sm text-muted-foreground">No execution has run it yet.</p>;
  const record = records.find(each => each.eid === opened);
  if (record) {
    return (
      <div className="space-y-3">
        <Button
          variant="ghost"
          size="xs"
          onClick={() => open(undefined)}>
          <ChevronLeftIcon />
          All executions
        </Button>
        <OperatorExecutionSummary
          record={record}
          operatorNames={operatorNames}
        />
        <OperatorExecutionDetails
          record={record}
          operatorNames={operatorNames}
        />
      </div>
    );
  }
  return (
    <ul
      aria-label="Executions"
      className="-mx-1 space-y-0.5">
      {records.map(each => (
        <li key={each.eid}>
          <button
            type="button"
            className="w-full rounded-md px-1 py-1 outline-none hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring/50"
            onClick={() => open(each.eid)}>
            <OperatorExecutionSummary
              record={each}
              operatorNames={operatorNames}
            />
          </button>
        </li>
      ))}
    </ul>
  );
}
