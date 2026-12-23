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

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo } from "react";
import {
  decideExecution,
  executionHistoryQuery,
  executionsKey,
  isUnderWay,
  openExecutionPollMs,
  type PastExecution,
} from "./api";

/** An execution that an agent asked for, while it waits for a person to approve it. */
export interface WaitingExecution extends PastExecution {
  /** Whether it is this user's to approve or decline: it was asked for them, or they may change the workflow. */
  answerable: boolean;
  /** Why it cannot be approved now, while it cannot. */
  problem?: string;
}

/** A person's answer to an execution that waits, by its id. */
export interface Decision {
  executionId: number;
  approved: boolean;
}

/** The executions of a workflow that agents ask for, and what answers those that wait for a person. */
export interface AgentExecutions {
  waiting: WaitingExecution[];
  decide: (decision: Decision) => void;
  /** The answer that is on its way to the service, while one is: starting an execution takes a moment. */
  deciding?: Decision;
  /** Why the last answer was not taken, until it is closed or another one is given. */
  refused?: string;
  closeRefusal: () => void;
  /** The one under way that an agent asked for in this user's name, if one is. */
  underWay?: PastExecution;
}

const isWaiting = ({ status }: PastExecution) => status === "Waiting";

/**
 * The executions of a workflow that wait for a person, as this user may answer them. A unit has one place for a
 * workflow, which an execution takes from the one before: so none is approved while another is under way there.
 */
function waitingExecutions(executions: PastExecution[], userId: number, canChange: boolean): WaitingExecution[] {
  const busy = new Set(executions.filter(isUnderWay).map(({ unitId }) => unitId));
  return executions.filter(isWaiting).map(execution => ({
    ...execution,
    answerable: canChange || execution.userId === userId,
    problem: busy.has(execution.unitId)
      ? "An execution is under way on its computing unit. This one can be approved once that has ended."
      : undefined,
  }));
}

/**
 * Follows the executions of a workflow that agents ask for. They are read again when the workflow's room says that an
 * agent asked for one, and while one waits for a person, since someone else may answer it.
 *
 * @param told the execution the room last said an agent asked for, by its id
 * @param canChange whether this user may change the workflow
 */
export function useAgentExecutions(
  workflowId: number,
  told: number | undefined,
  userId: number,
  canChange: boolean
): AgentExecutions {
  const queryClient = useQueryClient();
  const { data: executions = [] } = useQuery({
    ...executionHistoryQuery(workflowId),
    refetchInterval: query => (query.state.data?.some(isWaiting) ? openExecutionPollMs : false),
  });
  const readAgain = useCallback(
    () => queryClient.invalidateQueries({ queryKey: executionsKey(workflowId), exact: true }),
    [workflowId, queryClient]
  );
  useEffect(() => {
    if (told !== undefined) void readAgain();
  }, [told, readAgain]);
  const answer = useMutation({
    mutationFn: ({ executionId, approved }: Decision) => decideExecution(executionId, approved),
    onSettled: readAgain,
  });
  return {
    waiting: useMemo(() => waitingExecutions(executions, userId, canChange), [executions, userId, canChange]),
    decide: decision => answer.mutate(decision),
    deciding: answer.isPending ? answer.variables : undefined,
    refused: answer.error?.message,
    closeRefusal: answer.reset,
    underWay: executions.find(each => each.agent !== undefined && each.userId === userId && isUnderWay(each)),
  };
}
