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

// The Texera MCP Server (mcp-service): the operations of the Texera API that its contract marks as tools, generated
// from that contract. The agent reads, changes and executes a workflow with them, as any agent does that joins one over
// MCP, and shares what the person has. The server has no token of its own: it makes each call at the Texera API with
// the headers the request to it carried. So every request the agent makes there says whose message it is answering, in
// which chat, and that it is the agent who asks.

import type { ToolSet } from "ai";
import type { EditedWorkflow, Execution, ExternalResource, WorkflowGraph, WorkflowOperation } from "../api/v1/gen";
import { isErrorResult, isRichToolResult } from "../agent/tools/tools-utility";
import { loadOutsideTools, type McpServerConfig, type OutsideTools } from "./mcp-tools";

export const TOOL_NAME_GET_WORKFLOW = "get_workflow";
export const TOOL_NAME_EDIT_WORKFLOW = "edit_workflow";
export const TOOL_NAME_LIST_OPERATOR_TYPES = "list_operator_types";
export const TOOL_NAME_GET_OPERATOR_SCHEMAS = "get_operator_schemas";
export const TOOL_NAME_EXECUTE_WORKFLOW = "execute_workflow";
export const TOOL_NAME_GET_EXECUTION = "get_execution";
export const TOOL_NAME_READ_EXECUTION_RESULT = "read_execution_result";

/** The tools of a workflow: reading and changing one, executing it, and what its operations did before. */
const workflowTools = [
  TOOL_NAME_GET_WORKFLOW,
  TOOL_NAME_EDIT_WORKFLOW,
  TOOL_NAME_LIST_OPERATOR_TYPES,
  TOOL_NAME_GET_OPERATOR_SCHEMAS,
  TOOL_NAME_EXECUTE_WORKFLOW,
  TOOL_NAME_GET_EXECUTION,
  TOOL_NAME_READ_EXECUTION_RESULT,
  "list_operator_executions",
  "get_operator_execution_history",
];

/** The tools of the external resources: adding a repository on GitHub as one, listing its files and reading one. */
const externalResourceTools = ["add_external_resource", "list_external_resource_files", "read_external_resource_file"];

/**
 * The tools of the Texera MCP Server that the agent is offered: those of a workflow; a resource's versions, who a chat
 * or a resource is shared with, sharing one and ending that, finding the user to share with; what a chat made and
 * read; the external resources; and the Python environments, of which a Python operator executes in the one it names.
 *
 * The server also lists `search_resources` and `get_resource`. Those two are not offered, for one reason: the agent's
 * own `list_resources` and `describe_resource` answer more (a dataset's or a model's files, its README and its
 * contract), and two ways to do one thing confuse the model.
 */
export const TEXERA_MCP_TOOLS: readonly string[] = [
  ...workflowTools,
  "list_versions",
  "list_access",
  "share_resource",
  "unshare_resource",
  "find_user",
  "get_conversation_resources",
  ...externalResourceTools,
  "list_environments",
  "get_environment_version",
  "create_environment",
];

/**
 * The tools whose answers are of use whole. An execution's answer is not among them: it holds the first rows of a
 * result, which are read further with `read_execution_result`.
 */
const whole = [
  ...workflowTools.filter(name => name !== TOOL_NAME_EXECUTE_WORKFLOW && name !== TOOL_NAME_GET_EXECUTION),
  "read_external_resource_file",
];

/** An execution as the chat draws it: which one it is, how it went, and why it failed. */
const executionDrawn = ({ eid, state, error }: Execution) => ({
  execution: { id: eid, state, ...(error !== undefined && { error }) },
});

/** Operations as the chat draws them: what each is called, by its id, which is all that a later call gives of one. */
const operationsDrawn = (operations: Pick<WorkflowOperation, "id" | "name" | "operatorType">[]) => ({
  operations: operations.map(({ id, name, operatorType }) => ({ id, name: name ?? operatorType })),
});

/**
 * What the chat draws from the tools' answers: what the workflow's operations are called, the version an edit saved, an
 * execution, an external resource.
 */
const drawn = {
  [TOOL_NAME_GET_WORKFLOW]: ({ operations }: WorkflowGraph) => operationsDrawn(operations),
  [TOOL_NAME_EDIT_WORKFLOW]: ({ workflow, version, operations }: EditedWorkflow) => ({
    workflow: { id: workflow, version },
    ...operationsDrawn(operations),
  }),
  [TOOL_NAME_EXECUTE_WORKFLOW]: executionDrawn,
  [TOOL_NAME_GET_EXECUTION]: executionDrawn,
  add_external_resource: (resource: ExternalResource) => ({ resource }),
};

/**
 * The Texera MCP Server as the agent connects to it.
 *
 * @param endpoint where the server takes MCP, such as http://mcp-service:9099/mcp
 * @param headers  what a request carries, asked at each request: who the agent works for then, and for which chat
 * @param externalResources whether the agent is offered the tools of the external resources
 */
export function texeraMcpServer(
  endpoint: string,
  headers: () => Record<string, string>,
  externalResources: boolean
): McpServerConfig {
  const only = TEXERA_MCP_TOOLS.filter(name => externalResources || !externalResourceTools.includes(name));
  return { url: endpoint, headers, only, whole, drawn };
}

/**
 * The tools of the Texera MCP Server, each called with the headers the agent's requests carry then. The agent can do
 * nothing for a workflow without them, so a server that cannot be reached is an error here.
 *
 * @param taken the names the agent's own tools have
 */
export async function loadTexeraTools(server: McpServerConfig, taken: Iterable<string>): Promise<OutsideTools> {
  const texera = await loadOutsideTools({ texera: server }, taken);
  if (texera.unreachable.length > 0) {
    throw new Error("The Texera MCP Server could not be reached, which the agent works on workflows with.");
  }
  const { [TOOL_NAME_EXECUTE_WORKFLOW]: execute, [TOOL_NAME_GET_EXECUTION]: read } = texera.tools;
  if (execute && read) texera.tools[TOOL_NAME_EXECUTE_WORKFLOW] = untilOver(execute, read);
  return texera;
}

/** The states of an execution that is not over: it waits for a person's approval, or its unit is at work on it. */
const notOver: ReadonlySet<unknown> = new Set(["waiting", "initializing", "running"]);

/** How long each reading of an execution waits for it to end: the longest the API lets one wait. */
const waitSeconds = 50;

/** The execution a call answered with, where it answered with one. */
function executionIn(answer: unknown): { id: number; state: string } | undefined {
  return isRichToolResult(answer) ? (answer.execution as { id: number; state: string } | undefined) : undefined;
}

/**
 * `execute_workflow` as the agent calls it: it answers once the execution is over, however long a person takes to
 * approve it and its unit to execute it. The API answers sooner, with the execution as it stands, and is asked again
 * here. So the model is given one result for one execution, and never waits by asking again itself. A paused
 * execution goes on when a person says so, and is answered with as it is.
 */
function untilOver(executeWorkflow: ToolSet[string], getExecution: ToolSet[string]): ToolSet[string] {
  return {
    ...executeWorkflow,
    execute: async (input, options) => {
      let answer: unknown = await executeWorkflow.execute?.(input, options);
      for (;;) {
        const execution = executionIn(answer);
        if (!execution || !notOver.has(execution.state)) return answer;
        const next: unknown = await getExecution.execute?.(
          { rid: (input as { rid: number }).rid, eid: execution.id, waitSeconds },
          options
        );
        // How it stood last is what is known, and the model may read it again.
        if (isErrorResult(next)) return answer;
        answer = next;
      }
    },
  };
}
