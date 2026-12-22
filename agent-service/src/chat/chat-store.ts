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

// Where the chats are kept. A chat is a conversation of the Resource Catalog Service, and everything of a chat that
// outlives one answer is there: that it exists, who owns it and who it is shared with, what it is called, the
// workflow it builds, its messages, and what it read. Nothing else in this service keeps any of it: the service's own
// objects for a chat (chat.ts, the agent) are made from what the store holds and can be made again at any time, as
// after a restart.
//
// The app starts, lists, names, shares and ends chats at the catalog itself. So what this service asks of a store is
// only what the answering needs: the chat as one person may see it, its messages, adding messages, the workflow the
// agent started, and what the chat read.
//
// A chat's messages are one list, in the order they were sent, and nothing is ever taken from it or changed in it.
// That list is what the model reads, after its system prompt, each person's message under its sender's name, and it
// is what the chat shows.
//
// A store is always asked in the name of a user, by the token they came with: what they may do is the store's to
// say. The store that is the catalog is catalog-chat-store.ts.

import type { ModelMessage } from "ai";
import type { ChatAccess, ChatAuthor, Reference } from "../types/chat";

/** One message of a chat, as it is kept: the message, with who sent it and when. */
export interface ChatMessage {
  /**
   * The message, in the AI SDK's own shape. A person's message holds their own words: the model reads them under
   * the sender's name, with what they picked to go with them.
   */
  message: ModelMessage;
  /**
   * Who sent it: the person who wrote a user message, as the store says, which keeps it as sent by whoever it was
   * asked in the name of. None for the agent's messages and its tools' results.
   */
  sender?: ChatAuthor;
  /** When it was sent, in milliseconds since 1970. */
  sentAt: number;
  /** Its place in the chat, counted from 1, once it is kept: what a run the agent asks for in answer to it names. */
  seq?: number;
  /**
   * The step it is part of. A person's message is a step, and so is each message of the agent together with the
   * results of the tools it called.
   */
  step: string;
  /** The turn the step is part of: a person's message and every step of the agent's answer to it. */
  turn: string;
  /** What the chat shows with the message. */
  shown?: {
    /** The datasets and models a person picked to go with their message, and the operators it is about. */
    references?: Reference[];
    /** What tools answered besides their words, by the id of the call: the datasets a search found, drawn as cards. */
    outputs?: Record<string, unknown>;
  };
  /**
   * Whether only the model reads it, and the chat shows nothing of it: the result the agent itself writes for a call
   * that was not executed, since a conversation in which a call has no result is refused.
   */
  modelOnly?: boolean;
}

/** A chat, as the store says it to one user. */
export interface StoredChat {
  /** The rid of its conversation. */
  id: number;
  /** The conversation's name. */
  title: string;
  modelType: string;
  /** The conversation's owner. */
  createdBy: ChatAuthor;
  createdAt: number;
  /** The workflow the chat builds, with its name: none for a chat started without one, until its agent starts one. */
  workflowId?: number;
  workflowName?: string;
  /** What the user the store was asked in the name of may do with the chat. */
  accessLevel: ChatAccess;
}

/** What a store refuses or fails to do, with the HTTP status that says which. */
export class ChatStoreError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/**
 * Messages that were not added because the chat holds messages the caller had not read: someone else wrote in it
 * meanwhile.
 */
export class ChatMovedOn extends ChatStoreError {
  constructor(message: string) {
    super(409, message);
  }
}

export interface ChatStore {
  /** The chat, as the user may see it. Nothing when there is none for them: none at all, or none they may read. */
  load(id: number): Promise<StoredChat | undefined>;
  /**
   * The chat's messages after a place, first to last, and the place of the chat's last one: 0 while it holds none.
   * A message's place is its number in the chat, counted from 1, so a reader who goes on from the place they were
   * told reads each message once.
   *
   * @param after the place of the last message the caller has: all the chat's messages, when none is given
   */
  messages(id: number, after?: number): Promise<{ messages: ChatMessage[]; last: number }>;
  /**
   * Adds messages after the chat's last, all of them or none. A person's message is kept as sent by the user the
   * store is asked in the name of.
   *
   * @param after the place of the last message the caller knows of: when the chat holds more by then, nothing is
   *              added and the call fails with ChatMovedOn, so that two writers never interleave
   * @returns the messages as they are kept, and the place of the chat's last one now
   */
  append(id: number, messages: ChatMessage[], after: number): Promise<{ messages: ChatMessage[]; last: number }>;
  /** Makes a workflow the one the chat builds. */
  setWorkflow(id: number, workflowId: number): Promise<StoredChat>;
  /** Records that the chat read a dataset or a model, by its id. Recording it again changes nothing. */
  recordRead(id: number, resourceId: number): Promise<void>;
}

/** The store as one user asks it: it is asked with the token of whoever asks. */
export type ChatStoreFor = (token: string) => ChatStore;
