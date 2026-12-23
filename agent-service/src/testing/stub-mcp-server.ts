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

// For tests only. A stand-in for the Texera MCP Server (mcp-service), served over MCP's streamable HTTP as that
// server is: it keeps nothing between requests, answers POST only, refuses a request without an Authorization
// header, and makes each call as whoever the request's headers say. What a test reads of it is which tool was
// called, with which arguments, and what the request's headers said of who asks.

import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { YAML } from "bun";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

/** A tool as the server lists it. */
export interface StubTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  /** What the server says of the tool, as the Texera MCP Server says of each of its tools whether it changes anything. */
  annotations?: { readOnlyHint: boolean };
}

/** What a request says of who asks, by its headers: only those it had. */
interface Asking {
  agent?: string;
  mode?: string;
  conversation?: string;
  message?: string;
}

/** A call the server was sent, with what its request carried. */
export interface StubCall extends Asking {
  name: string;
  arguments: Record<string, unknown>;
  authorization: string;
}

/** What a call is answered with: the words of its result, and whether it failed. */
export interface StubAnswer {
  text: string;
  isError?: boolean;
}

/** The headers a request may carry of who asks (core.tsp in api/catalog). */
const askingHeaders: Record<keyof Asking, string> = {
  agent: "Texera-Agent",
  mode: "Texera-Agent-Mode",
  conversation: "Texera-Conversation",
  message: "Texera-Message",
};

function askingOf(headers: Headers): Asking {
  return Object.fromEntries(
    Object.entries(askingHeaders).flatMap(([key, header]) => {
      const value = headers.get(header)?.trim();
      return value ? [[key, value]] : [];
    })
  );
}

/** A tool that takes anything, as a test needs no more of one. */
export const stubTool = (name: string, description = `What ${name} does.`, readOnly?: boolean): StubTool => ({
  name,
  description,
  inputSchema: { type: "object", properties: {}, additionalProperties: true },
  ...(readOnly !== undefined && { annotations: { readOnlyHint: readOnly } }),
});

/** As much of the contract of the Texera API as says which of its operations are tools. */
interface Contract {
  paths: Record<string, Record<string, { "x-mcp"?: { tool: string; description: string; readOnlyHint: boolean } }>>;
}

/** The tools the Texera MCP Server lists: the operations that the contract of the Texera API marks as tools. */
export const texeraTools: StubTool[] = Object.values(
  (
    YAML.parse(
      readFileSync(resolve(import.meta.dir, "../../../api/gen/openapi/texera.openapi.yaml"), "utf-8")
    ) as Contract
  ).paths
).flatMap(operations =>
  Object.values(operations).flatMap(({ "x-mcp": tool }) =>
    tool ? [stubTool(tool.tool, tool.description, tool.readOnlyHint)] : []
  )
);

export class StubMcpServer {
  /** Every call it was sent, in order. */
  readonly calls: StubCall[] = [];
  /** The Authorization header of every request that listed its tools. */
  readonly listedBy: string[] = [];
  /** The requests it refused, by their status: one without an Authorization header, and one that is no POST. */
  readonly refused: number[] = [];

  private readonly server: ReturnType<typeof Bun.serve>;

  /**
   * @param tools  the tools it lists: those of the Texera MCP Server, where none are given
   * @param answer what a call is answered with
   */
  constructor(
    private readonly tools: StubTool[] = texeraTools,
    private readonly answer: (call: StubCall) => StubAnswer | Promise<StubAnswer> = call => ({
      text: `${call.name} done`,
    })
  ) {
    this.server = Bun.serve({ port: 0, fetch: request => this.handle(request) });
  }

  /** Where it takes MCP. */
  get url(): string {
    return `http://localhost:${this.server.port}/mcp`;
  }

  stop(): void {
    void this.server.stop(true);
  }

  private async handle(request: Request): Promise<Response> {
    const refuse = (status: number, message: string) => {
      this.refused.push(status);
      return new Response(JSON.stringify({ jsonrpc: "2.0", error: { code: -32000, message }, id: null }), {
        status,
        headers: { "Content-Type": "application/json" },
      });
    };
    const authorization = request.headers.get("authorization")?.trim();
    if (!authorization) return refuse(401, "Unauthorized: the request has no Authorization header");
    if (request.method !== "POST") return refuse(405, "Method not allowed: the Texera MCP Server answers POST only");

    const server = new Server({ name: "stub-texera-mcp", version: "0.1.0" }, { capabilities: { tools: {} } });
    server.setRequestHandler(ListToolsRequestSchema, async () => {
      this.listedBy.push(authorization);
      return { tools: this.tools };
    });
    server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
      const call: StubCall = {
        name: params.name,
        arguments: params.arguments ?? {},
        authorization,
        ...askingOf(request.headers),
      };
      this.calls.push(call);
      const { text, isError } = await this.answer(call);
      return { content: [{ type: "text", text }], ...(isError && { isError: true }) };
    });
    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    try {
      await server.connect(transport);
      return await transport.handleRequest(request);
    } finally {
      await server.close();
    }
  }
}
