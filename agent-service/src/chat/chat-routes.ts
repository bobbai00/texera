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

// The routes of a workflow's chats (workflow-chat.ts), under /agents/workflows/<workflow id>/chats:
//
//   GET    /                 the workflow's chats
//   POST   /                 { modelType }: starts one
//   DELETE /<chat id>        ends one, for its creator
//   WS     /<chat id>/socket the chat, live: ChatEvent out, ChatCommand in (types/chat.ts)
//
// Every request names the user by their token, in the Authorization header, or for the socket, which a browser
// opens without headers, in the `access-token` query parameter, as the computing unit's socket takes it. Each is
// refused unless the backend lets that user open the workflow.

import { Elysia, t } from "elysia";
import { extractBearerToken } from "../api/auth-api";
import { createLogger } from "../logger";
import type { ChatCommand } from "../types/chat";
import { chatOf, chatsOf, ChatRefusal, createChat, deleteChat, memberOf } from "./workflow-chat";

const log = createLogger("ChatRoutes");

export const chatsPath = "/agents/workflows/:wid/chats";

export const chatsRouter = new Elysia({ prefix: chatsPath })
  .onError(({ code, error, set }) => {
    if (error instanceof ChatRefusal) {
      set.status = error.status;
      return { error: error.message };
    }
    const message = error instanceof Error ? error.message : String(error);
    if (code === "VALIDATION" || code === "PARSE") {
      set.status = 400;
      return { error: message || "Invalid request body" };
    }
    log.error({ err: error }, "request error");
    set.status = 500;
    return { error: message || "Internal server error" };
  })

  .get("/", async ({ params: { wid }, headers }) => {
    const workflowId = Number(wid);
    await memberOf(extractBearerToken(headers.authorization), workflowId);
    return { chats: chatsOf(workflowId).map(chat => chat.info()) };
  })

  .post(
    "/",
    async ({ params: { wid }, headers, body }) => {
      const token = extractBearerToken(headers.authorization);
      if (!token) throw new ChatRefusal(401, "A valid token is needed.");
      return (await createChat(Number(wid), body.modelType, token)).info();
    },
    { body: t.Object({ modelType: t.String({ minLength: 1 }) }) }
  )

  .delete("/:id", async ({ params: { wid, id }, headers }) => {
    const workflowId = Number(wid);
    const user = await memberOf(extractBearerToken(headers.authorization), workflowId);
    const chat = chatOf(workflowId, id);
    if (!chat) throw new ChatRefusal(404, "There is no such chat.");
    if (chat.createdBy.uid !== user.uid) throw new ChatRefusal(403, "Only whoever started a chat may end it.");
    deleteChat(chat);
    return { deleted: true };
  });

/** What Elysia gives a socket's handlers, as far as it is read here. */
interface ChatSocket {
  id: string;
  data: { params?: { wid?: string; id?: string }; query?: Record<string, string | undefined> };
  send(data: string): unknown;
  close(code?: number, reason?: string): unknown;
}

const say = (socket: ChatSocket, message: string) => socket.send(JSON.stringify({ type: "error", message }));

/** The chat's socket: whoever opens it is told the chat as it is, then each thing as it happens. */
export const chatSocket = {
  async open(socket: ChatSocket) {
    const workflowId = Number(socket.data.params?.wid);
    const token = socket.data.query?.["access-token"];
    try {
      const user = await memberOf(token, workflowId);
      const chat = chatOf(workflowId, socket.data.params?.id ?? "");
      if (!chat) throw new ChatRefusal(404, "There is no such chat.");
      chat.join(socket.id, { user, token: token!, send: data => socket.send(data) });
    } catch (error) {
      say(socket, error instanceof Error ? error.message : String(error));
      socket.close(1008, "refused");
    }
  },

  async message(socket: ChatSocket, sent: unknown) {
    const chat = chatOf(Number(socket.data.params?.wid), socket.data.params?.id ?? "");
    if (!chat) {
      say(socket, "There is no such chat.");
      return;
    }
    let command: ChatCommand;
    try {
      command = (typeof sent === "string" ? JSON.parse(sent) : sent) as ChatCommand;
    } catch {
      say(socket, "The message is not JSON.");
      return;
    }
    await chat.receive(socket.id, command);
  },

  close(socket: ChatSocket) {
    chatOf(Number(socket.data.params?.wid), socket.data.params?.id ?? "")?.leave(socket.id);
  },
};
