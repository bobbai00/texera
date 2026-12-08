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

// The tools an agent has from outside Texera: those of the MCP servers the deployment names, such as one that
// searches the literature. Each server says what tools it has, and a call to one goes to its server. A server that
// cannot be reached is left out, so that the agent works without it.
//
// The deployment names its servers in AGENT_MCP_SERVERS, as JSON: {"<name>": {"url": "http://...", "headers": {...}}}.
//
// The Texera MCP Server is reached the same way (texera-mcp.ts), with what a server from outside does not need: each
// request to it carries the token of whoever the agent works for at that moment, and only some of its tools are
// offered.

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { dynamicTool, jsonSchema } from "ai";
import { createLogger } from "../logger";
import { createErrorResult } from "../agent/tools/tools-utility";

const log = createLogger("McpTools");

/** How long a call to a server may take: a search of the literature is not quick. */
const callTimeoutMs = 120_000;

/**
 * How much of what a server's tool answers the agent reads. An answer stays in the conversation as it is from then
 * on, and is sent again with every later request to the model, so one of any length is cut where it is made.
 */
export const mostAnswerChars = 8000;

/**
 * The tools whose answers are read further than that: a file of a repository is read whole, up to what a module
 * usually holds, as a step is built from the code of the whole function and of what it calls.
 */
export const mostAnswerCharsOf: Readonly<Record<string, number>> = { read_external_resource_file: 48_000 };

function upToTheMost(tool: string, text: string): string {
  const most = mostAnswerCharsOf[tool] ?? mostAnswerChars;
  return text.length > most
    ? `${text.slice(0, most)}\n… (cut here: the answer was longer. Ask for less at a time.)`
    : text;
}

export interface McpServerConfig {
  /** Where the server takes MCP over streamable HTTP. */
  url: string;
  /**
   * What each request to it carries besides, such as its key. Where that depends on when the request is made, as on
   * whose message the agent is answering, it is a function, which is asked at each request.
   */
  headers?: Record<string, string> | (() => Record<string, string>);
  /** The only tools of the server that the agent is offered, by name. Every tool it lists, when none are named. */
  only?: readonly string[];
}

/** A tool as a server lists it. */
interface ListedTool {
  name: string;
  description?: string;
  inputSchema: Record<string, unknown>;
  /** What the server says of the tool: `readOnlyHint` is true for one that changes nothing. */
  annotations?: { readOnlyHint?: boolean };
}

/** What is asked of a server that is connected. */
export interface McpConnection {
  listTools(): Promise<{ tools: ListedTool[] }>;
  callTool(call: {
    name: string;
    arguments: Record<string, unknown>;
  }): Promise<{ content?: unknown; isError?: boolean }>;
  /** Ends the connection, where there is one to end. */
  close?(): Promise<void>;
}

/** The servers a setting names. A setting that cannot be read names none, and says so in the log. */
export function mcpServersOf(setting: string | undefined): Record<string, McpServerConfig> {
  if (!setting?.trim()) return {};
  try {
    const named = JSON.parse(setting) as Record<string, McpServerConfig>;
    return Object.fromEntries(Object.entries(named).filter(([, server]) => typeof server?.url === "string"));
  } catch (error) {
    log.warn({ err: error }, "AGENT_MCP_SERVERS is not JSON: the agent has no tools from outside");
    return {};
  }
}

/** Connects to a server over streamable HTTP. */
async function connectTo(name: string, { url, headers }: McpServerConfig): Promise<McpConnection> {
  const client = new Client({ name: "texera-agent-service", version: "0.1.0" });
  await client.connect(
    new StreamableHTTPClientTransport(
      new URL(url),
      typeof headers === "function"
        ? {
            // What a request carries is asked when the request is made: the transport makes each through this.
            fetch: (input, init) => {
              const carried = new Headers(init?.headers);
              for (const [header, value] of Object.entries(headers())) carried.set(header, value);
              return fetch(input, { ...init, headers: carried });
            },
          }
        : { requestInit: { headers } }
    )
  );
  log.info({ server: name, url }, "connected to an MCP server");
  return {
    listTools: () => client.listTools() as Promise<{ tools: ListedTool[] }>,
    callTool: call =>
      client.callTool(call, undefined, { timeout: callTimeoutMs }) as Promise<{ content?: unknown; isError?: boolean }>,
    close: () => client.close(),
  };
}

/** The words of what a server's tool answered: its text parts, one after another. */
function textOf(content: unknown): string {
  if (!Array.isArray(content)) return typeof content === "string" ? content : JSON.stringify(content ?? "");
  return content
    .map(part => (part?.type === "text" && typeof part.text === "string" ? part.text : JSON.stringify(part)))
    .join("\n");
}

export interface OutsideTools {
  /** The tools, by the names the agent calls them by. */
  tools: Record<string, any>;
  /** Which server each tool is of. */
  serverOf: Record<string, string>;
  /**
   * The tools their server says change nothing: lookups, which the agent executes at the same time. A tool its
   * server says nothing of is taken to change something.
   */
  lookups: Set<string>;
  /** The servers that could not be reached, whose tools are missing. */
  unreachable: string[];
  /** Ends the connections to the servers: their tools answer nothing after it. */
  close(): Promise<void>;
}

/**
 * The tools of every server that can be reached, as tools the agent calls. A tool whose name is taken already, by
 * one of the agent's own or by an earlier server's, is left out, and so is one its server's setting does not offer.
 *
 * @param taken the names the agent's own tools have
 */
export async function loadOutsideTools(
  servers: Record<string, McpServerConfig>,
  taken: Iterable<string> = [],
  connect: (name: string, server: McpServerConfig) => Promise<McpConnection> = connectTo
): Promise<OutsideTools> {
  const names = new Set(taken);
  const connections: McpConnection[] = [];
  const outside: OutsideTools = {
    tools: {},
    serverOf: {},
    lookups: new Set(),
    unreachable: [],
    close: async () => {
      await Promise.all(connections.splice(0).map(connection => connection.close?.().catch(() => undefined)));
    },
  };
  for (const [server, config] of Object.entries(servers)) {
    try {
      const connection = await connect(server, config);
      connections.push(connection);
      for (const listed of (await connection.listTools()).tools) {
        if (config.only && !config.only.includes(listed.name)) continue;
        if (names.has(listed.name)) {
          log.warn({ server, tool: listed.name }, "a tool of that name is there already: left out");
          continue;
        }
        names.add(listed.name);
        outside.serverOf[listed.name] = server;
        if (listed.annotations?.readOnlyHint === true) outside.lookups.add(listed.name);
        outside.tools[listed.name] = dynamicTool({
          description: listed.description ?? listed.name,
          inputSchema: jsonSchema(listed.inputSchema),
          execute: async input => {
            try {
              const answer = await connection.callTool({
                name: listed.name,
                arguments: (input ?? {}) as Record<string, unknown>,
              });
              const text = upToTheMost(listed.name, textOf(answer.content));
              return answer.isError ? createErrorResult(text) : text;
            } catch (error) {
              return createErrorResult(error instanceof Error ? error.message : String(error));
            }
          },
        });
      }
    } catch (error) {
      log.warn({ server, err: error }, "an MCP server could not be reached: the agent works without it");
      outside.unreachable.push(server);
    }
  }
  return outside;
}

let loaded: Promise<OutsideTools> | undefined;

/**
 * The tools from outside that this deployment gives its agents, asked of the servers once they all answer: every
 * agent then has the same. While a server is away, the next agent asks again.
 */
export async function outsideTools(setting: string | undefined, taken: Iterable<string>): Promise<OutsideTools> {
  const asking = (loaded ??= loadOutsideTools(mcpServersOf(setting), taken));
  const outside = await asking;
  if (outside.unreachable.length > 0 && loaded === asking) loaded = undefined;
  return outside;
}

/** Forgets the servers' tools, so that they are asked again. Used by tests. */
export function _forgetOutsideToolsForTests(): void {
  loaded = undefined;
}
