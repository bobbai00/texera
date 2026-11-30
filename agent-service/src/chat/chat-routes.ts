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

// The routes of the chats (chat.ts), under /agents/chats:
//
//   GET    /                  ?workflowId=<id>: a workflow's chats; without it, the chats the caller started
//   POST   /                  { modelType, workflowId? }: starts one, of a workflow or, without one, of the caller's own
//   DELETE /<chat id>         ends one, for its creator
//   WS     /<chat id>/socket  the chat, live: ChatEvent out, ChatCommand in (types/chat.ts)
//
// Every request names the user by their token, in the Authorization header, or for the socket, which a browser
// opens without headers, in the `access-token` query parameter, as the computing unit's socket takes it. A chat of a
// workflow is for whoever the backend lets open the workflow; a chat without one is its creator's alone.

import { Elysia, t } from "elysia";
import { extractBearerToken } from "../api/auth-api";
import { createLogger } from "../logger";
import type { ChatCommand } from "../types/chat";
import { chatOf, chatsBy, chatsOf, ChatRefusal, createChat, deleteChat, memberOf, readerOf, userOf } from "./chat";

const log = createLogger("ChatRoutes");

export const chatsPath = "/agents/chats";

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

  .get(
    "/",
    async ({ query: { workflowId }, headers }) => {
      const token = extractBearerToken(headers.authorization);
      if (workflowId !== undefined) {
        await memberOf(token, workflowId);
        return { chats: chatsOf(workflowId).map(chat => chat.info()) };
      }
      return { chats: chatsBy(userOf(token).uid).map(chat => chat.info()) };
    },
    { query: t.Object({ workflowId: t.Optional(t.Numeric()) }) }
  )

  .post(
    "/",
    async ({ headers, body }) => {
      const token = extractBearerToken(headers.authorization);
      return (await createChat(body.modelType, token, body.workflowId)).info();
    },
    { body: t.Object({ modelType: t.String({ minLength: 1 }), workflowId: t.Optional(t.Integer()) }) }
  )

  .delete("/:id", async ({ params: { id }, headers }) => {
    const chat = chatOf(id);
    const user = await readerOf(extractBearerToken(headers.authorization), chat);
    if (chat!.createdBy.uid !== user.uid) throw new ChatRefusal(403, "Only whoever started a chat may end it.");
    deleteChat(chat!);
    return { deleted: true };
  });

/** What Elysia gives a socket's handlers, as far as it is read here. */
interface ChatSocket {
  id: string;
  data: { params?: { id?: string }; query?: Record<string, string | undefined> };
  send(data: string): unknown;
  close(code?: number, reason?: string): unknown;
}

const say = (socket: ChatSocket, message: string) => socket.send(JSON.stringify({ type: "error", message }));

/** The chat's socket: whoever opens it is told the chat as it is, then each thing as it happens. */
export const chatSocket = {
  async open(socket: ChatSocket) {
    const token = socket.data.query?.["access-token"];
    const chat = chatOf(socket.data.params?.id ?? "");
    try {
      const user = await readerOf(token, chat);
      chat!.join(socket.id, { user, token: token!, send: data => socket.send(data) });
    } catch (error) {
      say(socket, error instanceof Error ? error.message : String(error));
      socket.close(1008, "refused");
    }
  },

  async message(socket: ChatSocket, sent: unknown) {
    const chat = chatOf(socket.data.params?.id ?? "");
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
    chatOf(socket.data.params?.id ?? "")?.leave(socket.id);
  },
};
