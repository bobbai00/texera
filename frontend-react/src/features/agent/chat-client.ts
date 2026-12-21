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
// message and each step of the agent's answer as it comes. The chat is named by the id of its conversation in the
// catalog, which says who may open it. The service tells a new socket the whole chat first, so a socket that comes
// back after the connection was away starts again from what the chat holds.

import { getSignedInUser, subscribe } from "@/lib/sign-in";
import { agentMode, subscribeAgentMode } from "./mode";
import type { ChatCommand, ChatEvent, ChatInfo, ChatStep, Reference } from "./protocol";

/** Everything the app knows of a chat. */
export interface ChatSnapshot {
  /** Whether the socket is open: nothing can be said while it is not. */
  connected: boolean;
  /**
   * Whether the service refused the socket: there is no such chat for this person, as for one who may not read it,
   * or it no longer takes their token. It is not asked again until the sign-in has another token.
   */
  refused: boolean;
  /** The chat as the service last told it. None until the socket was told the chat. */
  chat?: ChatInfo;
  /** Every message and every step of every answer, first to last. */
  steps: ChatStep[];
  /** Why something that was asked was not done, in the service's words, until something else is asked. */
  problem?: string;
}

const reconnectMs = 3_000;
const closedByUs = 1000;
/**
 * The service closes with this code a socket it refuses: asking again with the same token would be refused again.
 * With any other code the socket is gone for a reason that may pass, as when the service could not reach the catalog
 * (1011) or the connection dropped, and is opened again a little later.
 */
const refused = 1008;

const away: ChatSnapshot = { connected: false, refused: false, steps: [] };

export class ChatClient {
  private socket: WebSocket | undefined;
  private current = away;
  private closed = false;
  /** Whether the service has told this socket the chat: from then on it hears what the socket says. */
  private told = false;
  /** What was said before then, to say once it has. */
  private unsaid: ChatCommand | undefined;
  private reconnect: ReturnType<typeof setTimeout> | undefined;
  /** Stops waiting for another token, while a refused socket waits for one. */
  private stopWaiting: (() => void) | undefined;
  /** Stops hearing of the mode the person works in. */
  private stopHearingMode: (() => void) | undefined;
  private readonly listeners = new Set<() => void>();
  private readonly chatId: number;

  constructor(chatId: number) {
    this.chatId = chatId;
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** The same object is returned until something changes. */
  snapshot = (): ChatSnapshot => this.current;

  /**
   * Opens the socket, and opens it again whenever it closes, until close() is called. A socket the service refuses
   * is opened again only once the sign-in has another token than the one that was refused.
   */
  connect(): void {
    this.closed = false;
    this.stopWaiting?.();
    this.stopWaiting = undefined;
    this.stopHearingMode ??= subscribeAgentMode(() => this.tellMode());
    const token = getSignedInUser()?.token ?? "";
    const url = new URL(`/api/agents/chats/${this.chatId}/socket`, window.location.href);
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    // A browser opens a socket without headers: the token goes in the address, as for a computing unit's socket.
    url.search = new URLSearchParams({ "access-token": token }).toString();
    const socket = new WebSocket(url);
    this.socket = socket;
    socket.onopen = () => {
      if (this.socket === socket) this.update({ connected: true, refused: false });
    };
    socket.onmessage = event => {
      if (this.socket === socket) this.receive(JSON.parse(String(event.data)) as ChatEvent);
    };
    socket.onclose = event => {
      // A socket that another has replaced says nothing of the connection.
      if (this.socket !== socket) return;
      this.told = false;
      if (event.code === refused) {
        // A refused socket says why, if the service's word came before the socket closed.
        this.update({
          connected: false,
          refused: true,
          problem: this.current.problem ?? "This chat cannot be opened.",
        });
        if (!this.closed) this.waitForAnotherToken(token);
        return;
      }
      this.update({ connected: false });
      if (!this.closed) this.reconnect = setTimeout(() => this.connect(), reconnectMs);
    };
  }

  close(): void {
    this.closed = true;
    clearTimeout(this.reconnect);
    this.stopWaiting?.();
    this.stopWaiting = undefined;
    this.stopHearingMode?.();
    this.stopHearingMode = undefined;
    this.socket?.close(closedByUs);
  }

  /**
   * Says something in the chat, with the datasets and models picked to go with it and the operator it is about, for
   * the agent to answer in the mode the person works in. Said before the service has told this socket the chat, as
   * right after the chat was started, it is sent once it has: the service hears nothing from a socket before that.
   */
  say(content: string, references: Reference[] = [], warehouseId?: number): void {
    const prompt: ChatCommand = {
      type: "prompt",
      content,
      ...(references.length > 0 && { references }),
      ...(warehouseId !== undefined && { warehouseId }),
      mode: agentMode(),
    };
    if (this.told) this.send(prompt);
    else this.unsaid = prompt;
  }

  /** Stops the agent's answer where it is. */
  stop(): void {
    this.send({ type: "stop" });
  }

  /** Takes the person's pick of what the agent waits on them for: one of its options, by its place among them. */
  decide(id: string, option: number): void {
    this.send({ type: "decide", id, option });
  }

  /**
   * Tells the answer under way the mode the person works in now, when it is the answer to a message of theirs: the
   * mode is the message's, so someone else's answer keeps the mode it was asked in.
   */
  private tellMode(): void {
    const chat = this.current.chat;
    if (!this.told || chat?.state !== "GENERATING" || chat.turnOf?.uid !== getSignedInUser()?.userId) return;
    this.send({ type: "mode", mode: agentMode() });
  }

  /** Opens the socket again once the sign-in's token is another than the one the service refused. */
  private waitForAnotherToken(refusedToken: string): void {
    this.stopWaiting = subscribe(() => {
      const token = getSignedInUser()?.token;
      if (token === undefined || token === refusedToken || this.closed) return;
      this.connect();
    });
  }

  private send(command: ChatCommand): void {
    if (this.socket?.readyState !== WebSocket.OPEN) return;
    if (this.current.problem !== undefined) this.update({ problem: undefined });
    this.socket.send(JSON.stringify(command));
  }

  private receive(event: ChatEvent): void {
    switch (event.type) {
      case "snapshot": {
        // The whole chat, which takes the place of what the page holds: when the socket opens, and again whenever
        // the chat holds what the page was not told step by step, as after an answer that stopped without an end.
        // Only the first of a socket is a new start, at which what was refused or failed before is over: one that
        // comes again leaves what the service has just said of why.
        const first = !this.told;
        this.told = true;
        this.update({ chat: event.chat, steps: event.steps, ...(first && { problem: undefined }) });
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
        // The chat again, whatever of it changed: its name, its workflow, the answer under way, or what this person
        // may do with it, which the service tells them alone.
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
