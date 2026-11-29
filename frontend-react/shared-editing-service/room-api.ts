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

// What someone who is not in a room asks of it over HTTP, as the user whose token they present. This is how the
// agent works on a workflow that people have open: it reads what the room holds, makes its changes in the room, where
// everyone sees them at once and the service saves them, and shows itself among the people there while it works.
//
//   GET  /rooms/<workflow id>            { content, readonly }: the workflow as the room holds it, saved or not
//   POST /rooms/<workflow id>/changes    { base, content } -> { content }: makes the changes that turn base, what
//                                        was read, into content, and only those (applyChanges in document.ts)
//   PUT  /rooms/<workflow id>/presence   { name, selection?, pointer?, editing? }, or null once the work is done
//
// The token is the user's own, as on the room's socket: the backend says whether they may open the workflow, and
// whether they may change it.

import type { IncomingMessage, ServerResponse } from "node:http";
import type { Hocuspocus } from "@hocuspocus/server";
import { applyChanges, readContent } from "@/lib/workflow/document";
import { contentOf, type Point, type WorkflowContent } from "@/lib/workflow/model";
import { roomName } from "@/lib/workflow/shared-editing";
import { type Backend, BackendError } from "./backend";

/** A request to the rooms' API, as it came. */
export interface RoomRequest {
  method: string;
  /** The path of the request's address. */
  path: string;
  authorization?: string;
  /** The body as it was sent: JSON, for a request that has one. */
  body?: string;
}

export interface RoomAnswer {
  status: number;
  body: unknown;
}

/** The largest request body taken: a workflow, twice, code and all. */
const largestBody = 16 * 1024 * 1024;
const presenceColors = 6;
const route = /^\/rooms\/(\d+)(\/changes|\/presence)?\/?$/;

/** Whether a request is one for the rooms' API: any other is the service's own to answer. */
export function isRoomRequest(path: string): boolean {
  return route.test(path);
}

/** A request that cannot be done as it is asked. */
class Refusal extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** Answers a request to the rooms' API. */
export async function answerRoomRequest(
  request: RoomRequest,
  instance: Hocuspocus,
  backend: Backend
): Promise<RoomAnswer> {
  try {
    const [, id, part] = route.exec(request.path) ?? [];
    if (id === undefined) throw new Refusal(404, "There is no such room.");
    const token = /^Bearer (.+)$/i.exec(request.authorization ?? "")?.[1];
    if (!token) throw new Refusal(401, "A token is needed.");
    const workflowId = Number(id);
    // Opening the workflow as this user is the check, as at the room's door.
    const { readonly } = await backend.open(workflowId, token);
    const room = roomName(workflowId);
    if (part === undefined && request.method === "GET") {
      return { status: 200, body: { content: await within(instance, room, token, readContent), readonly } };
    }
    if (part === "/changes" && request.method === "POST") {
      if (readonly) throw new Refusal(403, "This user may only look at the workflow.");
      const { base, content } = (jsonOf(request.body) ?? {}) as { base?: unknown; content?: unknown };
      if (!isContent(base) || !isContent(content)) throw new Refusal(400, "Both base and content are needed.");
      const changed = await within(instance, room, token, doc => {
        applyChanges(doc, contentOf(base), contentOf(content));
        return readContent(doc);
      });
      return { status: 200, body: { content: changed } };
    }
    if (part === "/presence" && request.method === "PUT") {
      const presence = jsonOf(request.body);
      // Only those in the room see who is at work in it: a room nobody is in is not opened for it.
      const document = instance.documents.get(room);
      document?.awareness.setLocalState(presenceOf(presence, document.clientID, readonly));
      return { status: 200, body: {} };
    }
    throw new Refusal(405, `${request.method} is not done here.`);
  } catch (error) {
    if (error instanceof Refusal || error instanceof BackendError) {
      return { status: error.status, body: { error: error.message } };
    }
    return { status: 500, body: { error: error instanceof Error ? error.message : String(error) } };
  }
}

/**
 * Answers a request to the rooms' API that came to the service's HTTP server.
 *
 * @returns whether it was one: any other is the service's own to answer
 */
export async function answerHttpRequest(
  incoming: IncomingMessage,
  response: ServerResponse,
  instance: Hocuspocus,
  backend: Backend
): Promise<boolean> {
  const path = new URL(incoming.url ?? "/", "http://service").pathname;
  if (!isRoomRequest(path)) return false;
  let answer: RoomAnswer;
  try {
    const body = await bodyOf(incoming);
    answer = await answerRoomRequest(
      { method: incoming.method ?? "GET", path, authorization: incoming.headers.authorization, body },
      instance,
      backend
    );
  } catch (error) {
    answer = { status: error instanceof Refusal ? error.status : 400, body: { error: String(error) } };
  }
  response.writeHead(answer.status, { "Content-Type": "application/json" });
  response.end(JSON.stringify(answer.body));
  return true;
}

/**
 * Does something with a room's document, as the user whose token it is, opening the room for it if nobody is in it.
 * A change is saved before this returns, in their name; a room nobody is in is let go of again.
 */
async function within<T>(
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

/**
 * What someone at work in a room shows the others, as each person in it shows themselves (room.ts). Like a person,
 * one who may only look at the workflow claims no operator to edit.
 */
function presenceOf(body: unknown, clientId: number, readonly: boolean): Record<string, unknown> | null {
  if (body === null) return null;
  const { name, selection, pointer, editing } = (body ?? {}) as Record<string, unknown>;
  if (typeof name !== "string" || !name.trim() || name.length > 100) throw new Refusal(400, "A name is needed.");
  const color = `var(--presence-${(clientId % presenceColors) + 1})`;
  const operatorId = (editing as { operatorId?: unknown } | undefined)?.operatorId;
  return {
    user: { name, color, colorLight: `color-mix(in oklab, ${color} 30%, transparent)` },
    selection: Array.isArray(selection) ? selection.filter(each => typeof each === "string") : [],
    ...(isPoint(pointer) && { pointer: { x: pointer.x, y: pointer.y } }),
    ...(!readonly && typeof operatorId === "string" && { editing: { operatorId, since: Date.now() } }),
  };
}

function isPoint(value: unknown): value is Point {
  const { x, y } = (value ?? {}) as Partial<Point>;
  return typeof x === "number" && typeof y === "number" && Number.isFinite(x) && Number.isFinite(y);
}

function isContent(value: unknown): value is Partial<WorkflowContent> {
  return typeof value === "object" && value !== null && Array.isArray((value as WorkflowContent).operators);
}

function jsonOf(body: string | undefined): unknown {
  try {
    return body ? (JSON.parse(body) as unknown) : undefined;
  } catch {
    throw new Refusal(400, "The request is not JSON.");
  }
}

async function bodyOf(incoming: IncomingMessage): Promise<string> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of incoming as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > largestBody) throw new Refusal(413, "The request is too large.");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}
