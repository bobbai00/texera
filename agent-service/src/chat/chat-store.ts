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

// Where the chats are kept. Everything of a chat that outlives one answer goes through ChatStore: that it exists, who
// started it, what it is called, the workflow it builds, and its messages. Nothing else in the service keeps any of
// it: the service's own objects for a chat (chat.ts, the agent) are made from what the store holds and can be made
// again at any time, as after a restart.
//
// A chat's messages are one list, in the order they were sent, and nothing is ever taken from it or changed in it.
// That list is what the model reads, after its system prompt and nothing else, and it is what the chat shows.
//
// The store that is used unless another is given keeps the chats in memory. One that keeps them in the Resource
// Catalog Service takes its place with useChatStore, and needs nothing else of the service changed. A store is always
// asked in the name of a user, by the token they came with (chatStore), as every other service is asked here: a
// store elsewhere may check what that user may do. The one in memory checks nothing, and the service's own checks
// (chat.ts) stand before it.

import type { ModelMessage } from "ai";
import type { ChatAuthor, ResourceReference } from "../types/chat";

/** One message of a chat, as it is kept: what the model reads, with who sent it and when. */
export interface ChatMessage {
  /** The message as the model reads it, in the AI SDK's own shape. */
  message: ModelMessage;
  /** Who sent it: the person who wrote a user message. None for the agent's messages and its tools' results. */
  sender?: ChatAuthor;
  /** When it was sent, in milliseconds since 1970. */
  sentAt: number;
  /**
   * The step it is part of. A person's message is a step, and so is each message of the agent together with the
   * results of the tools it called.
   */
  step: string;
  /** The turn the step is part of: a person's message and every step of the agent's answer to it. */
  turn: string;
  /** What the chat shows of the message, where that is not what the model reads. */
  shown?: {
    /** A person's message as they wrote it. The model reads it under their name, with what they picked. */
    text?: string;
    /** The datasets and models they picked to go with it. */
    references?: ResourceReference[];
    /** What tools answered besides their words, by the id of the call: the datasets a search found, drawn as cards. */
    outputs?: Record<string, unknown>;
  };
  /**
   * Whether only the model reads it, and the chat shows nothing of it: the result the agent itself writes for a call
   * that was not executed, since a conversation in which a call has no result is refused.
   */
  modelOnly?: boolean;
}

/** A chat, as it is kept. */
export interface StoredChat {
  id: string;
  title: string;
  modelType: string;
  createdBy: ChatAuthor;
  createdAt: number;
  /** The workflow the chat builds: none for a chat started without one, until its agent starts one. */
  workflowId?: number;
}

/** What a chat starts with. The store gives it its id and the time. */
export interface NewChat {
  title: string;
  modelType: string;
  createdBy: ChatAuthor;
  workflowId?: number;
}

/** A chat that is asked for and is not there. */
export class NoSuchChat extends Error {
  constructor(id: string) {
    super(`There is no chat ${id}.`);
  }
}

export interface ChatStore {
  /** Starts a chat, with no messages. */
  create(chat: NewChat): Promise<StoredChat>;
  /** The chats a user started, oldest first, with a workflow or without. */
  listByUser(uid: number): Promise<StoredChat[]>;
  /** A workflow's chats, oldest first. */
  listByWorkflow(workflowId: number): Promise<StoredChat[]>;
  /** A chat with all its messages, first to last. Nothing for a chat that is not there. */
  load(id: string): Promise<{ chat: StoredChat; messages: ChatMessage[] } | undefined>;
  /** Adds a message after the chat's last. */
  append(id: string, message: ChatMessage): Promise<void>;
  /** Makes a workflow the one the chat builds. */
  setWorkflow(id: string, workflowId: number): Promise<StoredChat>;
  rename(id: string, title: string): Promise<StoredChat>;
  /** Ends a chat: it and its messages are gone. Ending one that is not there is no error. */
  delete(id: string): Promise<void>;
}

/** A copy that shares nothing with what it was made from, and holds only what JSON does: what a store keeps. */
function kept<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/**
 * The chats, kept in this process's memory: gone when it ends. What it is given and what it gives are copies, as
 * what a store elsewhere takes and returns would be.
 */
export class InMemoryChatStore implements ChatStore {
  private readonly chats = new Map<string, { chat: StoredChat; messages: ChatMessage[] }>();
  private counter = 0;

  async create(chat: NewChat): Promise<StoredChat> {
    const stored: StoredChat = {
      ...kept(chat),
      id: `chat-${++this.counter}-${crypto.randomUUID().slice(0, 8)}`,
      createdAt: Date.now(),
    };
    this.chats.set(stored.id, { chat: stored, messages: [] });
    return kept(stored);
  }

  async listByUser(uid: number): Promise<StoredChat[]> {
    return kept([...this.chats.values()].map(each => each.chat).filter(chat => chat.createdBy.uid === uid));
  }

  async listByWorkflow(workflowId: number): Promise<StoredChat[]> {
    return kept([...this.chats.values()].map(each => each.chat).filter(chat => chat.workflowId === workflowId));
  }

  async load(id: string): Promise<{ chat: StoredChat; messages: ChatMessage[] } | undefined> {
    const found = this.chats.get(id);
    return found && kept(found);
  }

  async append(id: string, message: ChatMessage): Promise<void> {
    this.existing(id).messages.push(kept(message));
  }

  async setWorkflow(id: string, workflowId: number): Promise<StoredChat> {
    const found = this.existing(id);
    found.chat = { ...found.chat, workflowId };
    return kept(found.chat);
  }

  async rename(id: string, title: string): Promise<StoredChat> {
    const found = this.existing(id);
    found.chat = { ...found.chat, title };
    return kept(found.chat);
  }

  async delete(id: string): Promise<void> {
    this.chats.delete(id);
  }

  private existing(id: string): { chat: StoredChat; messages: ChatMessage[] } {
    const found = this.chats.get(id);
    if (!found) throw new NoSuchChat(id);
    return found;
  }
}

/** The store as one user asks it: a store elsewhere is asked with the token of whoever asks. */
export type ChatStoreFor = (token: string) => ChatStore;

const inMemory = new InMemoryChatStore();
let storeFor: ChatStoreFor = () => inMemory;

/**
 * The store the chats are kept in, asked in the name of a user.
 *
 * @param token the token of the user in whose name the store is asked
 */
export function chatStore(token: string): ChatStore {
  return storeFor(token);
}

/**
 * Keeps the chats in another store from here on: one elsewhere, in place of this process's memory. Given a function,
 * the store is made for each user it is asked in the name of, from their token.
 */
export function useChatStore(another: ChatStore | ChatStoreFor): void {
  storeFor = typeof another === "function" ? another : () => another;
}
