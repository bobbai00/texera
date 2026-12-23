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

// The Texera MCP Server: the operations of the Texera API that the contract marks as tools (x-mcp),
// served over MCP's streamable HTTP. It has no token of its own and keeps nothing between requests:
// each MCP request is answered on its own, and a tool call is made at the Texera API as whoever the
// MCP request says calls (caller.ts).

import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { CallToolRequestSchema, ErrorCode, ListToolsRequestSchema, McpError } from "@modelcontextprotocol/sdk/types.js";
import { callTool, texeraApi, type TexeraApi } from "./call";
import { callerOf, sessionHeader, sessionOf, type Caller } from "./caller";
import { TOOLS, type Tool } from "./gen/tools.gen";

export interface Settings {
  /** Where the Texera API is: the gateway and the path the services mount the API at, such as http://gateway:8080/api. */
  apiEndpoint: string;
  /** The path MCP is answered at. */
  mcpPath: string;
}

const SERVICE = "mcp-service";

/** A tool as MCP lists it: the generated entry, with its hints where MCP wants them. */
function listed(tool: Tool) {
  return {
    name: tool.name,
    description: tool.description,
    inputSchema: tool.inputSchema,
    annotations: {
      readOnlyHint: tool.readOnly,
      ...(tool.destructive === undefined ? {} : { destructiveHint: tool.destructive }),
      ...(tool.idempotent === undefined ? {} : { idempotentHint: tool.idempotent }),
      // Every tool is a request to the Texera API and to nothing beyond it.
      openWorldHint: false,
    },
  };
}

/** The tools as `tools/list` answers them. */
export function listedTools() {
  return TOOLS.map(listed);
}

/** An MCP server for one caller: it lists the generated tools, and calls each at the Texera API as that caller. */
export function createMcpServer(api: TexeraApi, caller: Caller): Server {
  const server = new Server({ name: "texera-mcp-service", version: "0.1.0" }, { capabilities: { tools: {} } });

  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: listedTools() }));

  server.setRequestHandler(CallToolRequestSchema, async request => {
    const tool = TOOLS.find(candidate => candidate.name === request.params.name);
    if (!tool) throw new McpError(ErrorCode.InvalidParams, `Unknown tool: ${request.params.name}`);
    return callTool(api, tool, request.params.arguments ?? {}, caller);
  });

  return server;
}

function jsonResponse(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...headers } });
}

/** A refusal of an MCP request before any of it is read, in JSON-RPC's shape. */
function refused(status: number, message: string, headers: Record<string, string>): Response {
  return jsonResponse(status, { jsonrpc: "2.0", error: { code: -32000, message }, id: null }, headers);
}

export function createFetchHandler(settings: Settings): (request: Request) => Promise<Response> {
  const api = texeraApi(settings.apiEndpoint);

  return async (request: Request): Promise<Response> => {
    const url = new URL(request.url);

    if (url.pathname === "/healthcheck" || url.pathname === "/health") {
      return jsonResponse(200, { status: "ok", service: SERVICE, tools: TOOLS.map(tool => tool.name) });
    }

    if (url.pathname !== settings.mcpPath) {
      return jsonResponse(404, {
        error: "Not found",
        message: `${request.method} ${url.pathname} is not an endpoint of the Texera MCP Server`,
      });
    }

    // The caller's token is all that says who calls, and the Texera API is what checks it.
    if (!request.headers.get("authorization")?.trim()) {
      return refused(401, "Unauthorized: the request has no Authorization header", { "WWW-Authenticate": "Bearer" });
    }

    // Nothing is kept between requests: there is no stream to open with GET, and nothing to end with DELETE.
    if (request.method !== "POST") {
      return refused(405, "Method not allowed: the Texera MCP Server answers POST only", { Allow: "POST" });
    }

    const server = createMcpServer(api, callerOf(request.headers));
    const transport = new WebStandardStreamableHTTPServerTransport({
      // No session of the transport's: every request is answered on its own, with JSON rather than a stream.
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    try {
      await server.connect(transport);
      const response = await transport.handleRequest(request);
      // A client says who it is as it connects, and then alone.
      const client = server.getClientVersion();
      if (client) response.headers.set(sessionHeader, sessionOf(client));
      return response;
    } finally {
      await server.close();
    }
  };
}

if (import.meta.main) {
  const port = Number(process.env.PORT || 9099);
  const settings: Settings = {
    apiEndpoint: process.env.TEXERA_API_ENDPOINT || "http://localhost:8080/api",
    mcpPath: process.env.MCP_PATH || "/mcp",
  };
  Bun.serve({
    port,
    // A call lasts as long as the Texera API takes to answer it, which Bun's default of 10 seconds may cut short.
    // Bun allows at most 255.
    idleTimeout: Number(process.env.IDLE_TIMEOUT_SECONDS || 255),
    fetch: createFetchHandler(settings),
  });
  console.log(
    `The Texera MCP Server listens on http://localhost:${port}${settings.mcpPath}, for the Texera API at ${settings.apiEndpoint}`
  );
}
