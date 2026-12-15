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
// from that contract. A chat's agent has them besides its own, where the deployment says where the server is
// (TEXERA_MCP_ENDPOINT). The server has no token of its own: it makes each call at the Texera API with the
// Authorization and Texera-Conversation headers the request to it carried. So every request the agent makes there
// carries the token of the person whose message it is answering, and the rid of the chat's conversation.

import type { McpServerConfig } from "./mcp-tools";

/**
 * The tools of the Texera MCP Server that a chat's agent is offered: a resource's versions, who a chat or a resource
 * is shared with, sharing one and ending that, finding the user to share with, what a chat made and read, the
 * external resources: adding a repository on GitHub as one, listing its files and reading one, at its commit, and the
 * Python environments: which ones the person may use, one version's packages, and making one. A Python operator
 * executes in the environment its `environment` property names, and in Default, which has only the packages of
 * Texera's own Python, when it names none: code that imports anything else needs one picked.
 *
 * The server also lists `search_resources` and `get_resource`. Those two are not offered, for one reason: the agent's
 * own `list_resources` and `describe_resource` answer more (a dataset's or a model's files, its README and its
 * contract), and two ways to do one thing confuse the model. For the same reason it is not offered the server's
 * `execute_workflow`, `get_execution` and `read_execution_result`, which are for an agent outside Texera: its own
 * `execute_workflow` asks the user first where they want that, and answers with the results.
 */
export const TEXERA_MCP_TOOLS = [
  "list_versions",
  "list_access",
  "share_resource",
  "unshare_resource",
  "find_user",
  "get_conversation_resources",
  "add_external_resource",
  "list_external_resource_files",
  "read_external_resource_file",
  "list_environments",
  "get_environment_version",
  "create_environment",
] as const;

/**
 * The Texera MCP Server as an agent connects to it.
 *
 * @param endpoint where the server takes MCP, such as http://mcp-service:9099/mcp
 * @param headers  what a request carries, asked at each request: who the agent works for then, and for which chat
 * @param externalResources whether the agent is offered the tools of the external resources
 */
export function texeraMcpServer(
  endpoint: string,
  headers: () => Record<string, string>,
  externalResources = true
): McpServerConfig {
  const only = externalResources
    ? TEXERA_MCP_TOOLS
    : TEXERA_MCP_TOOLS.filter(name => !name.includes("external_resource"));
  return { url: endpoint, headers, only };
}
