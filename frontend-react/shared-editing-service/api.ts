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

// What the service answers over HTTP, beside its rooms' sockets, for someone who is not in a room: the rooms' API
// (room-api.ts), through which the agent reads and changes a workflow, and a workflow's executions
// (execution-api.ts), which the Resource Catalog Service hands it for anyone with Texera's tools. Both are asked
// inside the deployment alone.

import type { IncomingMessage, ServerResponse } from "node:http";
import type { Hocuspocus } from "@hocuspocus/server";
import type { Backend } from "./backend";
import { answerExecutionRequest, executionRefusal, isExecutionRequest } from "./execution-api";
import { type ApiAnswer, bodyOf } from "./http";
import { answerRoomRequest, isRoomRequest, roomRefusal } from "./room-api";

/** The service's HTTP APIs: which paths are each one's, how it answers a request, and how it says no. */
const apis = [
  { has: isRoomRequest, answer: answerRoomRequest, refusal: roomRefusal },
  { has: isExecutionRequest, answer: answerExecutionRequest, refusal: executionRefusal },
];

/**
 * Answers a request to one of the service's HTTP APIs that came to its HTTP server.
 *
 * @returns whether it was one: any other is the service's own to answer
 */
export async function answerHttpRequest(
  incoming: IncomingMessage,
  response: ServerResponse,
  instance: Hocuspocus,
  backend: Backend
): Promise<boolean> {
  const { pathname, search } = new URL(incoming.url ?? "/", "http://service");
  const api = apis.find(each => each.has(pathname));
  if (!api) return false;
  let answer: ApiAnswer;
  try {
    const body = await bodyOf(incoming);
    answer = await api.answer(
      {
        method: incoming.method ?? "GET",
        path: pathname,
        query: search.slice(1),
        authorization: incoming.headers.authorization,
        body,
      },
      instance,
      backend
    );
  } catch (error) {
    // A body that could not be read, such as one that is too large.
    answer = api.refusal(error);
  }
  response.writeHead(answer.status, { "Content-Type": "application/json" });
  response.end(JSON.stringify(answer.body));
  return true;
}
