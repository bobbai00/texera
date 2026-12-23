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

// Whose call it is, as the Texera API is told with every request: the token of a person, the agent that calls for them,
// and the chat message the agent answers. An agent that names itself in no header goes by the name its MCP client gives
// as it connects. The server keeps nothing between requests, so it hands that name back to the client in the session id
// of its answer, which MCP has the client send with every later request.

import type { Implementation } from "@modelcontextprotocol/sdk/types.js";

/** The headers that a caller's requests to the Texera API carry. */
export type Caller = Record<string, string>;

/** The headers of an MCP request that go to the Texera API as they came (core.tsp in api/catalog). */
const passedOn = ["Authorization", "Texera-Agent", "Texera-Agent-Mode", "Texera-Conversation", "Texera-Message"];

export const sessionHeader = "Mcp-Session-Id";

/** What an agent goes by whose client gives no name: it is an agent all the same, and no person's own request. */
const unnamed = "MCP client";

/** The session id that a client is given as it connects, which holds its name. */
export function sessionOf({ title, name }: Implementation): string {
  return `${Buffer.from(title ?? name).toString("base64url")}.${crypto.randomUUID()}`;
}

/** Whose call an MCP request makes, by its headers. */
export function callerOf(headers: Headers): Caller {
  const caller: Caller = { "Texera-Agent": nameIn(headers.get(sessionHeader)) };
  for (const header of passedOn) {
    const value = headers.get(header)?.trim();
    if (value) caller[header] = value;
  }
  return caller;
}

/** The name in a session id, in what a header may hold: printable ASCII, so a letter goes without its accent. */
function nameIn(session: string | null): string {
  const [name = ""] = (session ?? "").split(".");
  const letters = Buffer.from(name, "base64url").toString("utf8").normalize("NFKD");
  return letters.replace(/[^\x20-\x7e]/g, "").trim() || unnamed;
}
