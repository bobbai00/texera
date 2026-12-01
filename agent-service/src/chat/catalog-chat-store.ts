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

// The chat store that is the Resource Catalog Service: a chat is one of its conversations, asked for through the
// gateway with the generated client of the Texera API (api/v1/gen), always with the token of the person concerned.
//
// A kept message is one of the catalog's messages:
//
//   role, content   the AI SDK's own, as the message has them. A person's message holds their own words, which is
//                   what the catalog names an unnamed chat from.
//   sender          the catalog's to say: it keeps a person's message as sent by whoever appended it.
//   meta            what else is kept with a message: when it was sent, the step and the turn it is part of, what
//                   the person picked to go with it (`references`), what its tools answered besides their words
//                   (`outputs`), and whether only the model reads it (`modelOnly`).
//
// The catalog stores a message's content as it was sent and answers it so, with the keys of every object in the
// order they came in. That is what lets a chat go on from the catalog: the content is given to it unchanged and
// taken from it unchanged, so the model is sent again exactly what it was sent before, the arguments of its tool
// calls key for key, and a provider's cache of the earlier request serves the next. Nothing here may change a
// message's content on the way, in either direction.
//
// `meta` is kept another way, in which an object's keys come back in an order of the store's own. Nothing that is
// read from it depends on that order: each value is read by its name.

import type { ModelMessage } from "ai";
import {
  appendMessages,
  getConversation,
  listMessages,
  recordRead,
  updateConversation,
  type Conversation,
  type Error as CatalogRefusal,
  type Message,
  type NewMessage,
} from "../api/v1/gen";
import { env } from "../config/env";
import type { ResourceReference } from "../types/chat";
import { ChatMovedOn, ChatStoreError, type ChatMessage, type ChatStore, type StoredChat } from "./chat-store";

/** A chat as the catalog says its conversation to the caller. Nothing for one the caller has no level on. */
export function chatOf(conversation: Conversation): StoredChat | undefined {
  const { rid, name, modelType, owner, creationTime, workflow, accessLevel } = conversation;
  if (accessLevel === "NONE") return undefined;
  return {
    id: rid,
    title: name,
    modelType,
    createdBy: { uid: owner.uid, name: owner.name },
    createdAt: Date.parse(creationTime),
    ...(workflow && { workflowId: workflow.rid, workflowName: workflow.name }),
    accessLevel,
  };
}

/** A kept message as the catalog takes it. Who sent it is not said: the catalog knows who appends. */
export function toCatalog({ message, sentAt, step, turn, shown, modelOnly }: ChatMessage): NewMessage {
  return {
    role: message.role,
    content: message.content,
    meta: {
      sentAt,
      step,
      turn,
      ...(shown?.references?.length && { references: shown.references }),
      ...(shown?.outputs && Object.keys(shown.outputs).length > 0 && { outputs: shown.outputs }),
      ...(modelOnly && { modelOnly: true }),
    },
  };
}

/**
 * The catalog's messages, in their order, as they are kept here. A message that says nothing of its step and its
 * turn, as one another client appended, is a step and a turn of its own.
 */
export function fromCatalog(items: Message[]): ChatMessage[] {
  const kept: ChatMessage[] = [];
  for (const { seq, role, content, sender, creationTime, meta = {} } of items) {
    // The system prompt is the agent's own, made at each turn: a system message someone kept is no part of the chat.
    if (role === "system") continue;
    const references = Array.isArray(meta.references) ? (meta.references as ResourceReference[]) : undefined;
    const outputs =
      typeof meta.outputs === "object" && meta.outputs !== null ? (meta.outputs as Record<string, unknown>) : undefined;
    kept.push({
      message: { role, content } as ModelMessage,
      ...(sender && { sender: { uid: sender.uid, name: sender.name } }),
      sentAt: typeof meta.sentAt === "number" ? meta.sentAt : Date.parse(creationTime),
      step: typeof meta.step === "string" ? meta.step : `message-${seq}`,
      turn: typeof meta.turn === "string" ? meta.turn : `message-${seq}`,
      ...((references?.length || outputs) && {
        shown: { ...(references?.length && { references }), ...(outputs && { outputs }) },
      }),
      ...(meta.modelOnly === true && { modelOnly: true }),
    });
  }
  return kept;
}

/** What the catalog refused or failed to do, in its own words where it gave some. */
function refusal(what: string, error: unknown, response: Response | undefined): ChatStoreError {
  if (!response) {
    const why = error instanceof Error ? error.message : String(error);
    return new ChatStoreError(502, `The catalog could not be reached to ${what}: ${why}`);
  }
  const said =
    typeof error === "object" && error !== null && typeof (error as CatalogRefusal).message === "string"
      ? (error as CatalogRefusal).message
      : typeof error === "string" && error.trim()
        ? error.trim()
        : `The catalog answered ${response.status} when asked to ${what}.`;
  return response.status === 409 ? new ChatMovedOn(said) : new ChatStoreError(response.status, said);
}

/**
 * The chats as the Resource Catalog Service keeps them, asked in the name of a user.
 *
 * @param token the token of the user in whose name the catalog is asked
 */
export function catalogChatStore(token: string): ChatStore {
  // The gateway serves the Texera API under /api, wherever the gateway is told to be when the store is asked.
  const asked = () => ({ baseUrl: `${env.TEXERA_GATEWAY_ENDPOINT}/api`, auth: token });

  /** One read of a chat's messages: those after a place, at most as many as the catalog gives at once. */
  async function messagesAfter(id: number, after: number): Promise<{ items: Message[]; lastSeq: number }> {
    const { data, error, response } = await listMessages({ ...asked(), path: { rid: id }, query: { after } });
    if (!data) throw refusal("read the chat's messages", error, response);
    return data;
  }

  return {
    async load(id) {
      const { data, error, response } = await getConversation({ ...asked(), path: { rid: id } });
      // Not found is the catalog's answer for a chat that is not there and for one the user may not read.
      if (response?.status === 404) return undefined;
      if (!data) throw refusal("read the chat", error, response);
      return chatOf(data);
    },

    async messages(id, after = 0) {
      // A long chat is read in steps: each read answers the place of the chat's last message, and a reader who has
      // that one has them all.
      const items: Message[] = [];
      for (;;) {
        const page = await messagesAfter(id, items.at(-1)?.seq ?? after);
        items.push(...page.items);
        if (page.items.length === 0 || page.items.at(-1)!.seq >= page.lastSeq) {
          return { messages: fromCatalog(items), last: page.lastSeq };
        }
      }
    },

    async append(id, messages, after) {
      const { data, error, response } = await appendMessages({
        ...asked(),
        path: { rid: id },
        body: { messages: messages.map(toCatalog), expectedLastSeq: after },
      });
      if (!data) throw refusal("add to the chat", error, response);
      return { messages: fromCatalog(data.items), last: data.lastSeq };
    },

    async setWorkflow(id, workflowId) {
      const { data, error, response } = await updateConversation({
        ...asked(),
        path: { rid: id },
        body: { workflow: workflowId },
      });
      const chat = data && chatOf(data);
      if (!chat) throw refusal("name the workflow the chat builds", error, response);
      return chat;
    },

    async recordRead(id, resourceId) {
      const { error, response } = await recordRead({ ...asked(), path: { rid: id }, body: { rid: resourceId } });
      if (!response?.ok) throw refusal("record what the chat read", error, response);
    },
  };
}
