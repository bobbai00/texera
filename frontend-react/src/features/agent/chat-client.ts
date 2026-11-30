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

// One chat with the agent, live: its socket on the Agent Service, which tells everyone who has the chat open each
// message and each step of the agent's answer as it comes. The service tells a new socket the whole chat first, so
// a socket that comes back after the connection was away starts again from what the chat holds.

import { getSession } from "@/lib/session";
import type { ChatCommand, ChatEvent, ChatInfo, ChatStep, ResourceReference } from "./protocol";

/** Everything the app knows of a chat. */
export interface ChatSnapshot {
  /** Whether the socket is open: nothing can be said while it is not. */
  connected: boolean;
  /** The chat as the service last told it. None until the socket was told the chat. */
  chat?: ChatInfo;
  /** Every message and every step of every answer, first to last. */
  steps: ChatStep[];
  /** Why something that was asked was not done, in the service's words, until something else is asked. */
  problem?: string;
}

const reconnectMs = 3_000;
const closedByUs = 1000;
/** The service closes with this code a socket it refuses: asking again would be refused again. */
const refused = 1008;

const away: ChatSnapshot = { connected: false, steps: [] };

export class ChatClient {
  private socket: WebSocket | undefined;
  private current = away;
  private closed = false;
  /** Whether the service has told this socket the chat: from then on it hears what the socket says. */
  private told = false;
  /** What was said before then, to say once it has. */
  private unsaid: ChatCommand | undefined;
  private reconnect: ReturnType<typeof setTimeout> | undefined;
  private readonly listeners = new Set<() => void>();
  private readonly chatId: string;

  constructor(chatId: string) {
    this.chatId = chatId;
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** The same object is returned until something changes. */
  snapshot = (): ChatSnapshot => this.current;

  /** Opens the socket, and opens it again whenever it closes, until close() is called or the service refuses it. */
  connect(): void {
    this.closed = false;
    const url = new URL(`/api/agents/chats/${this.chatId}/socket`, window.location.href);
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    // A browser opens a socket without headers: the token goes in the address, as for a computing unit's socket.
    url.search = new URLSearchParams({ "access-token": getSession()?.token ?? "" }).toString();
    const socket = new WebSocket(url);
    this.socket = socket;
    socket.onopen = () => {
      if (this.socket === socket) this.update({ connected: true });
    };
    socket.onmessage = event => {
      if (this.socket === socket) this.receive(JSON.parse(String(event.data)) as ChatEvent);
    };
    socket.onclose = event => {
      // A socket that another has replaced says nothing of the connection.
      if (this.socket !== socket) return;
      this.told = false;
      // A refused socket says why, if the service's word came before the socket closed.
      const why = event.code === refused ? (this.current.problem ?? "This chat cannot be opened.") : undefined;
      this.update({ connected: false, ...(why !== undefined && { problem: why }) });
      if (this.closed || event.code === refused) return;
      this.reconnect = setTimeout(() => this.connect(), reconnectMs);
    };
  }

  close(): void {
    this.closed = true;
    clearTimeout(this.reconnect);
    this.socket?.close(closedByUs);
  }

  /**
   * Says something in the chat, with the datasets and models picked to go with it, for the agent to answer. Said
   * before the service has told this socket the chat, as right after the chat was started, it is sent once it has:
   * the service hears nothing from a socket before that.
   */
  say(content: string, references: ResourceReference[] = [], warehouseId?: number): void {
    const prompt: ChatCommand = {
      type: "prompt",
      content,
      ...(references.length > 0 && { references }),
      ...(warehouseId !== undefined && { warehouseId }),
    };
    if (this.told) this.send(prompt);
    else this.unsaid = prompt;
  }

  /** Stops the agent's answer where it is. */
  stop(): void {
    this.send({ type: "stop" });
  }

  private send(command: ChatCommand): void {
    if (this.socket?.readyState !== WebSocket.OPEN) return;
    if (this.current.problem !== undefined) this.update({ problem: undefined });
    this.socket.send(JSON.stringify(command));
  }

  private receive(event: ChatEvent): void {
    switch (event.type) {
      case "snapshot": {
        this.told = true;
        this.update({ chat: event.chat, steps: event.steps, problem: undefined });
        const unsaid = this.unsaid;
        this.unsaid = undefined;
        if (unsaid) this.send(unsaid);
        return;
      }
      case "step": {
        // A step is told again once it is known to be the last of its answer.
        const { steps } = this.current;
        const at = steps.findIndex(step => step.id === event.step.id);
        this.update({ steps: at < 0 ? [...steps, event.step] : steps.with(at, event.step) });
        return;
      }
      case "chat":
        this.update({ chat: event.chat });
        return;
      case "error":
        this.update({ problem: event.message });
        return;
    }
  }

  private update(change: Partial<ChatSnapshot>): void {
    this.current = { ...this.current, ...change };
    for (const listener of this.listeners) listener();
  }
}
