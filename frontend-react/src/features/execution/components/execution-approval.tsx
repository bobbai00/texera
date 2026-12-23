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

import { ApprovalCard } from "@/components/feedback/approval-card";
import { ClosableAlert } from "@/components/feedback/closable-alert";
import type { AgentExecutions, WaitingExecution } from "../use-agent-executions";

/** What an execution that waits is told by, beside itself. */
interface ApprovalNames {
  /** The name of each operator on the canvas, by its id. */
  operatorNames: Record<string, string>;
  /** The name of each computing unit this user has, by its id. */
  unitNames: Record<number, string>;
}

export interface ExecutionApprovalProps extends ApprovalNames {
  execution: WaitingExecution;
  agents: Pick<AgentExecutions, "decide" | "deciding">;
  /** Whether it is read at the size of a page's text, as in a chat on a page of its own. */
  roomy?: boolean;
  className?: string;
}

/**
 * An execution that waits for a person: which agent asks for it, for whom, up to which result and on which computing
 * unit, with the way to approve or decline it. For someone it is not up to, it says who may.
 */
export function ExecutionApproval({
  execution,
  agents: { decide, deciding },
  operatorNames,
  unitNames,
  roomy,
  className,
}: ExecutionApprovalProps) {
  const { id, agent = "An agent", by, target, unitId, answerable, problem } = execution;
  const upTo = target === undefined ? "all of it" : `up to the result of ${resultName(target, operatorNames)}`;
  const on = unitId === null ? "" : `, on ${unitNames[unitId] ?? `computing unit ${unitId}`}`;
  const approving = deciding?.executionId === id && deciding.approved;
  return (
    <ApprovalCard
      label="An execution waits for approval"
      question={`${agent} asks to execute this workflow`}
      options={[{ label: approving ? "Approving…" : "Approve", problem }, { label: "Decline" }]}
      onDecide={answerable && !deciding ? option => decide({ executionId: id, approved: option === 0 }) : undefined}
      roomy={roomy}
      className={className}>
      <p className="text-muted-foreground">
        For {by}, {upTo}
        {on}.
      </p>
      {answerable && problem && <p className="text-muted-foreground">{problem}</p>}
      {!answerable && (
        <p className="text-muted-foreground">It is up to {by}, or to someone who may change the workflow.</p>
      )}
    </ApprovalCard>
  );
}

/** A result by the name of the operation that makes it, or, once that is gone from the canvas, by the operation's id. */
function resultName(result: string, operatorNames: Record<string, string>): string {
  const operation = result.slice(0, result.lastIndexOf(":"));
  return operatorNames[operation] ?? operation;
}

export interface ExecutionApprovalNoticeProps extends ApprovalNames {
  agents: AgentExecutions;
}

/** The executions of a workflow that wait for a person, as its canvas says them, and why an answer was not taken. */
export function ExecutionApprovalNotice({ agents, ...names }: ExecutionApprovalNoticeProps) {
  return (
    <>
      {agents.waiting.map(execution => (
        <ExecutionApproval
          key={execution.id}
          execution={execution}
          agents={agents}
          className="max-w-lg bg-card shadow-md"
          {...names}
        />
      ))}
      {agents.refused && (
        <ClosableAlert
          message={agents.refused}
          onClose={agents.closeRefusal}
        />
      )}
    </>
  );
}
