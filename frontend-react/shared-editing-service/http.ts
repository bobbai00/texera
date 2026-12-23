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

// What the service's HTTP APIs have in common: a request as it came, with whose token it is and which agent makes it,
// its answer, a request that cannot be done, and doing something with a room's document.

import type { IncomingHttpHeaders, IncomingMessage } from "node:http";
import type { Hocuspocus } from "@hocuspocus/server";
import type { AgentMode, Error as ApiError } from "@/lib/contract/gen/types.gen";
import type { AskedIn } from "@/lib/execution/protocol";
import type { readContent } from "@/lib/workflow/document";
import { roomName } from "@/lib/workflow/shared-editing";
import type { AgentsAtWork } from "./agents";
import { type Backend, BackendError } from "./backend";

/** A request to one of the service's HTTP APIs, as it came. */
export interface ApiRequest {
  method: string;
  /** The path of the request's address. */
  path: string;
  /** What the address says after its path, without the question mark. */
  query?: string;
  authorization?: string;
  /** The agent that makes the request for the person whose token it presents. None for a request of the person's own. */
  agent?: Agent;
  /** The body as it was sent: JSON, for a request that has one. */
  body?: string;
}

/** An agent, as its requests say who makes them (AgentContext in api/catalog/core.tsp). */
export interface Agent {
  name: string;
  mode: AgentMode;
  /** The chat message it answers, where it answers one. */
  askedIn?: AskedIn;
}

export interface ApiAnswer {
  status: number;
  body: unknown;
}

/** What the service answers its HTTP APIs with. */
export interface ApiContext {
  instance: Hocuspocus;
  backend: Backend;
  agents: AgentsAtWork;
  /** How often the backend is asked where an execution stands while a request waits for it. */
  askAgainMs: number;
}

/** The largest request body taken: a workflow, twice, code and all. */
const largestBody = 16 * 1024 * 1024;

/** A request that cannot be done as it is asked. */
export class Refusal extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** The words of the Texera API for a refusal, by its status (ErrorMapper.scala in the Resource Catalog Service). */
const codes: Record<number, string> = {
  400: "bad_request",
  401: "unauthorized",
  403: "forbidden",
  404: "not_found",
  405: "not_allowed",
  409: "conflict",
};

/** How the Texera API says that a request was not done: a word for code to read, and why, for a person. */
export function refusalAnswer(error: unknown): ApiAnswer {
  const refusal = (status: number, message: string): ApiAnswer => ({
    status,
    body: { code: codes[status] ?? (status >= 500 ? "failed" : "refused"), message } satisfies ApiError,
  });
  if (error instanceof Refusal) return refusal(error.status, error.message);
  if (error instanceof BackendError) return refusal(error.status, error.said ?? error.message);
  console.error("A request could not be answered.", error);
  return refusal(500, "The request could not be answered.");
}

/** The longest name an agent is known by: a longer one is cut there. */
const longestName = 100;

/** The agent a request's headers say makes it, if they name one. Only one that says auto works in auto mode. */
export function agentOf(headers: IncomingHttpHeaders): Agent | undefined {
  const given = (header: string) => [headers[header]].flat()[0]?.trim() ?? "";
  const name = given("texera-agent").slice(0, longestName);
  if (name === "") return undefined;
  const [conversation, seq] = [Number(given("texera-conversation")), Number(given("texera-message"))];
  return {
    name,
    mode: given("texera-agent-mode") === "auto" ? "auto" : "manual",
    ...(conversation > 0 && seq > 0 && { askedIn: { conversation, seq } }),
  };
}

/** The token a request presents: the user's own, as on a room's socket. */
export function tokenOf(request: ApiRequest): string {
  const token = /^Bearer (.+)$/i.exec(request.authorization ?? "")?.[1];
  if (!token) throw new Refusal(401, "A token is needed.");
  return token;
}

export function jsonOf(body: string | undefined): unknown {
  try {
    return body ? (JSON.parse(body) as unknown) : undefined;
  } catch {
    throw new Refusal(400, "The request is not JSON.");
  }
}

export async function bodyOf(incoming: IncomingMessage): Promise<string> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of incoming as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > largestBody) throw new Refusal(413, "The request is too large.");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/** The workflow a request is about, as the user whose token it presents may open it. */
export interface OpenedWorkflow {
  workflowId: number;
  room: string;
  token: string;
  /** Whether the user may only look at the workflow. */
  readonly: boolean;
}

/**
 * Opens the workflow a request is about, as the user whose token it presents: the backend refuses someone who may not
 * see it, as at the room's door. The agent that makes the request is seen in the workflow's room from then on.
 */
export async function openWorkflow(
  request: ApiRequest,
  { backend, agents }: ApiContext,
  workflowId: number
): Promise<OpenedWorkflow> {
  const token = tokenOf(request);
  const { readonly } = await backend.open(workflowId, token);
  const room = roomName(workflowId);
  if (request.agent) agents.see(room, request.agent.name, token);
  return { workflowId, room, token, readonly };
}

/**
 * Does something with a room's document, as the user whose token it is, opening the room for it if nobody is in it.
 * A change is saved before this returns, in their name; a room nobody is in is let go of again.
 */
export async function within<T>(
  instance: Hocuspocus,
  room: string,
  token: string,
  work: (doc: Parameters<typeof readContent>[0]) => T
): Promise<T> {
  const connection = await instance.openDirectConnection(room, { token });
  try {
    let result: T | undefined;
    await connection.transact(doc => {
      result = work(doc);
    });
    return result as T;
  } finally {
    await connection.disconnect();
  }
}
