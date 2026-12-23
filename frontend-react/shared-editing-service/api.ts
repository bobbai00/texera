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

// What the service answers over HTTP, beside its rooms' sockets, for someone who is not in a room: a workflow's graph,
// read and changed (graph-api.ts), its executions (execution-api.ts), and what an operation can be (operator-types.ts).
// It is the work behind the Texera API's routes for them (api/catalog/kinds/workflow.tsp and execution.tsp), and
// answers in the contract's shapes. The Resource Catalog Service is where those routes come in: it checks the caller
// and hands each request here, inside the deployment; the gateway sends nothing here but the rooms' sockets.

import type { IncomingMessage, ServerResponse } from "node:http";
import { answerExecutionRequest, isExecutionRequest } from "./execution-api";
import { answerGraphRequest, isGraphRequest } from "./graph-api";
import { agentOf, type ApiAnswer, type ApiContext, type ApiRequest, bodyOf, Refusal, refusalAnswer } from "./http";
import { answerOperatorTypeRequest, isOperatorTypeRequest } from "./operator-types";
import { answerRoomRequest, isRoomRequest } from "./room-api";

/** The service's HTTP APIs: which paths are each one's, and what it answers to a request that it can do. */
const apis: {
  has: (path: string) => boolean;
  answer: (request: ApiRequest, context: ApiContext) => Promise<unknown>;
}[] = [
  { has: isGraphRequest, answer: answerGraphRequest },
  { has: isExecutionRequest, answer: answerExecutionRequest },
  { has: isOperatorTypeRequest, answer: answerOperatorTypeRequest },
];

/** Answers a request to one of the service's HTTP APIs, or refuses it, as the Texera API does. */
export async function answerRequest(request: ApiRequest, context: ApiContext): Promise<ApiAnswer> {
  if (isRoomRequest(request.path)) return answerRoomRequest(request, context.instance, context.backend);
  try {
    const api = apis.find(each => each.has(request.path));
    if (!api) throw new Refusal(404, "There is nothing at this address.");
    return { status: 200, body: await api.answer(request, context) };
  } catch (error) {
    return refusalAnswer(error);
  }
}

/**
 * Answers a request to one of the service's HTTP APIs that came to its HTTP server.
 *
 * @returns whether it was one: any other is the service's own to answer
 */
export async function answerHttpRequest(
  incoming: IncomingMessage,
  response: ServerResponse,
  context: ApiContext
): Promise<boolean> {
  const { pathname, search } = new URL(incoming.url ?? "/", "http://service");
  if (!isRoomRequest(pathname) && !apis.some(each => each.has(pathname))) return false;
  let answer: ApiAnswer;
  try {
    const body = await bodyOf(incoming);
    answer = await answerRequest(
      {
        method: incoming.method ?? "GET",
        path: pathname,
        query: search.slice(1),
        authorization: incoming.headers.authorization,
        agent: agentOf(incoming.headers),
        body,
      },
      context
    );
  } catch (error) {
    // A body that could not be read, such as one that is too large.
    answer = refusalAnswer(error);
  }
  response.writeHead(answer.status, { "Content-Type": "application/json" });
  response.end(JSON.stringify(answer.body));
  return true;
}
