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

// What the service's HTTP APIs have in common: a request as it came and its answer, a request that cannot be done,
// whose token it is, and doing something with a room's document.

import type { IncomingMessage } from "node:http";
import type { Hocuspocus } from "@hocuspocus/server";
import type { readContent } from "@/lib/workflow/document";

/** A request to one of the service's HTTP APIs, as it came. */
export interface ApiRequest {
  method: string;
  /** The path of the request's address. */
  path: string;
  /** What the address says after its path, without the question mark. */
  query?: string;
  authorization?: string;
  /** The body as it was sent: JSON, for a request that has one. */
  body?: string;
}

export interface ApiAnswer {
  status: number;
  body: unknown;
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
