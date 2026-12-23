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

import type { APIRequest, APIRequestContext } from "@playwright/test";
import type { Execution } from "../../../src/lib/contract/gen/types.gen.ts";
import { gateway } from "../backend.ts";

/** What the MCP server answers a call of a tool with. */
interface ToolAnswer {
  content: { text: string }[];
  isError?: boolean;
}

/**
 * An agent outside Texera, as an MCP client that someone runs is one, such as Claude Code: it connects to the Texera
 * MCP Server through the gateway with their sign-in, says who it is, and calls the server's tools.
 */
export class OutsideAgent {
  private readonly api: APIRequestContext;
  /** What the server named the connection as, which every request says again. */
  private session = "";
  private asked = 0;

  private constructor(api: APIRequestContext) {
    this.api = api;
  }

  /** Connects an agent of this name, which works for whoever signed in with the token. */
  static async connect(request: APIRequest, name: string, token: string): Promise<OutsideAgent> {
    const agent = new OutsideAgent(
      await request.newContext({ failOnStatusCode: true, extraHTTPHeaders: { Authorization: `Bearer ${token}` } })
    );
    await agent.ask("initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name, version: "1.0.0" },
    });
    return agent;
  }

  /** Calls a tool and gives its answer. A refusal throws, with what the server says. */
  async call<Answer>(tool: string, input: object): Promise<Answer> {
    const { content, isError } = await this.ask<ToolAnswer>("tools/call", { name: tool, arguments: input });
    const said = content.map(({ text }) => text).join("\n");
    if (isError) throw new Error(`${tool}: ${said}`);
    return JSON.parse(said) as Answer;
  }

  /** An execution once it is over: an agent that waits for it asks again, and each answer waits for it a while. */
  async ended(execution: Execution): Promise<Execution> {
    let now = execution;
    while (["waiting", "initializing", "running"].includes(now.state)) {
      now = await this.call<Execution>("get_execution", { rid: now.workflow, eid: now.eid, waitSeconds: 50 });
    }
    return now;
  }

  async dispose(): Promise<void> {
    await this.api.dispose();
  }

  private async ask<Result>(method: string, params: object): Promise<Result> {
    this.asked += 1;
    const response = await this.api.post(`${gateway}/api/mcp`, {
      headers: { Accept: "application/json, text/event-stream", "Mcp-Session-Id": this.session },
      data: { jsonrpc: "2.0", id: this.asked, method, params },
      // A tool that waits for an execution answers within a minute.
      timeout: 90_000,
    });
    this.session = response.headers()["mcp-session-id"] ?? this.session;
    const { result, error } = (await response.json()) as { result: Result; error?: { message: string } };
    if (error) throw new Error(`${method}: ${error.message}`);
    return result;
  }
}
