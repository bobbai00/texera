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
// called, with which arguments, and with which Authorization and Texera-Conversation headers.

import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";

/** A tool as the server lists it. */
export interface StubTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  /** What the server says of the tool, as the Texera MCP Server says of each of its tools whether it changes anything. */
  annotations?: { readOnlyHint: boolean };
}

/** A call the server was sent, with what its request carried. */
export interface StubCall {
  name: string;
  arguments: Record<string, unknown>;
  authorization: string;
  /** The request's Texera-Conversation header, when it had one. */
  conversation?: string;
}

/** A tool that takes anything, as a test needs no more of one. */
export const stubTool = (name: string, description = `What ${name} does.`, readOnly?: boolean): StubTool => ({
  name,
  description,
  inputSchema: { type: "object", properties: {}, additionalProperties: true },
  ...(readOnly !== undefined && { annotations: { readOnlyHint: readOnly } }),
});

export class StubMcpServer {
  /** Every call it was sent, in order. */
  readonly calls: StubCall[] = [];
  /** The Authorization header of every request that listed its tools. */
  readonly listedBy: string[] = [];
  /** The requests it refused, by their status: one without an Authorization header, and one that is no POST. */
  readonly refused: number[] = [];

  private readonly server: ReturnType<typeof Bun.serve>;

  /**
   * @param tools  the tools it lists
   * @param answer what a call is answered with: the words of its result, and whether it failed
   */
  constructor(
    private readonly tools: StubTool[],
    private readonly answer: (call: StubCall) => { text: string; isError?: boolean } = call => ({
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
    const conversation = request.headers.get("texera-conversation")?.trim() || undefined;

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
        ...(conversation && { conversation }),
      };
      this.calls.push(call);
      const { text, isError } = this.answer(call);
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
