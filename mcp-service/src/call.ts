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

// A tool call is one request to the Texera API. The generated table (gen/tools.gen.ts) says which
// operation a tool is and where each of its arguments goes, and the generated client makes the
// request, so nothing here knows a tool by its name.

import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { createClient, createConfig } from "./gen/client";
import type { Tool } from "./gen/tools.gen";

/** Whose call it is: what the MCP request carried, which goes to the Texera API as it came. */
export interface Caller {
  /** The request's Authorization header. */
  authorization: string;
  /** The request's Texera-Conversation header, when it had one: the conversation the call is made for. */
  conversation?: string;
}

export type TexeraApi = ReturnType<typeof createClient>;

/** The Texera API at an endpoint, such as http://gateway:8080/api. */
export function texeraApi(endpoint: string): TexeraApi {
  return createClient(createConfig({ baseUrl: endpoint.replace(/\/+$/, "") }));
}

/** Calls a tool's operation with the tool's arguments, as the caller, and gives its answer as the tool's result. */
export async function callTool(
  api: TexeraApi,
  tool: Tool,
  args: Record<string, unknown>,
  caller: Caller
): Promise<CallToolResult> {
  const unknown = Object.keys(args).filter(name => !Object.hasOwn(tool.inputSchema.properties, name));
  if (unknown.length > 0) {
    const known = Object.keys(tool.inputSchema.properties).join(", ");
    return failure(`${tool.name} has no argument ${unknown.join(", ")}. Its arguments are: ${known}.`);
  }
  const missing = tool.inputSchema.required.filter(name => args[name] === undefined || args[name] === null);
  if (missing.length > 0) return failure(`${tool.name} needs ${missing.join(", ")}.`);

  const given = (names: string[]) =>
    Object.fromEntries(names.filter(name => args[name] !== undefined).map(name => [name, args[name]]));

  const { data, error, response } = await api.request({
    method: tool.method,
    url: tool.path,
    path: given(tool.pathParams),
    query: given(tool.queryParams),
    ...(tool.bodyParams.length > 0 ? { body: given(tool.bodyParams) } : {}),
    headers: {
      Authorization: caller.authorization,
      ...(caller.conversation ? { "Texera-Conversation": caller.conversation } : {}),
    },
  });

  if (!response) return failure(`The Texera API could not be reached: ${reasonOf(error)}`);
  if (!response.ok) return failure(refusalOf(response.status, error));
  if (response.status === 204) return success("Done.");
  return success(typeof data === "string" ? data : JSON.stringify(data));
}

function success(text: string): CallToolResult {
  return { content: [{ type: "text", text }] };
}

function failure(text: string): CallToolResult {
  return { content: [{ type: "text", text }], isError: true };
}

/** What the API said of a request it refused: its message, with the status and its code. */
function refusalOf(status: number, error: unknown): string {
  if (typeof error === "object" && error !== null) {
    const { message, code } = error as { message?: unknown; code?: unknown };
    if (typeof message === "string" && message.trim() !== "") {
      // A service that answers in Dropwizard's own shape repeats the status as its code.
      const word = typeof code === "string" && code !== String(status) ? `, ${code}` : "";
      return `${message.trim()} (${status}${word})`;
    }
  }
  if (typeof error === "string" && error.trim() !== "") return `${error.trim()} (${status})`;
  return `The Texera API answered ${status}.`;
}

function reasonOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
