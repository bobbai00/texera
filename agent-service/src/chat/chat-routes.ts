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

// The one route of the chats (chat.ts), under /agents/chats:
//
//   WS /<chat id>/socket   the chat, live: ChatEvent out, ChatCommand in (types/chat.ts)
//
// A chat is a conversation of the Resource Catalog Service, and its id is that conversation's rid. Chats are started,
// listed, named, shared and ended at the catalog, by the app itself, so this service has no other route for them.
//
// The socket names the user by their token in the `access-token` query parameter, as a browser opens a socket
// without headers and as the computing unit's socket takes it. Whether they may read the chat, and whether they may
// write in it, is the catalog's to say, asked with that token. A socket that is refused, as one of someone who may
// not read the chat, is told why and closed with 1008; one that could not be opened for another reason, as while the
// catalog cannot be reached, is told why and closed with 1011.

import type { ChatCommand } from "../types/chat";
import { chatOf, ChatRefusal, joinChat } from "./chat";
import { ChatStoreError } from "./chat-store";

export const chatsPath = "/agents/chats";

/** What Elysia gives a socket's handlers, as far as it is read here. */
interface ChatSocket {
  id: string;
  data: { params?: { id?: string }; query?: Record<string, string | undefined> };
  send(data: string): unknown;
  close(code?: number, reason?: string): unknown;
}

const say = (socket: ChatSocket, message: string) => socket.send(JSON.stringify({ type: "error", message }));

/** The chat a socket is of, by the id its path names: no chat's id, when the path names no number. */
const chatIdOf = (socket: ChatSocket): number => {
  const named = socket.data.params?.id ?? "";
  return /^\d+$/.test(named) ? Number(named) : NaN;
};

/** The sockets being opened, each with the end of its opening, and those of them that closed meanwhile. */
const opening = new Map<string, Promise<void>>();
const closedMeanwhile = new Set<string>();

/**
 * The chat's socket: whoever opens it is told the chat as it is, then each thing as it happens. A chat that is not
 * open in this process, as after a restart, is opened from what the store holds of it.
 */
export const chatSocket = {
  async open(socket: ChatSocket) {
    let opened!: () => void;
    opening.set(socket.id, new Promise<void>(resolve => (opened = resolve)));
    try {
      await joinChat(chatIdOf(socket), socket.data.query?.["access-token"], socket.id, {
        send: data => socket.send(data),
        close: (code, reason) => socket.close(code, reason),
      });
    } catch (error) {
      say(socket, error instanceof Error ? error.message : String(error));
      const refused = error instanceof ChatRefusal || (error instanceof ChatStoreError && error.status < 500);
      if (refused) socket.close(1008, "refused");
      else socket.close(1011, "failed");
    } finally {
      opening.delete(socket.id);
      // A socket that closed while it was being opened has left the chat it has only now joined.
      if (closedMeanwhile.delete(socket.id)) chatOf(chatIdOf(socket))?.leave(socket.id);
      opened();
    }
  },

  async message(socket: ChatSocket, sent: unknown) {
    // The catalog is asked for the chat while the socket is already open: what the socket sends meanwhile is for
    // the chat it is about to be in, and waits for it.
    await opening.get(socket.id);
    const chat = chatOf(chatIdOf(socket));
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
    if (opening.has(socket.id)) closedMeanwhile.add(socket.id);
    chatOf(chatIdOf(socket))?.leave(socket.id);
  },
};
