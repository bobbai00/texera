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

import { useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { ChatClient, type ChatSnapshot } from "./chat-client";
import type { ResourceReference } from "./protocol";

/** A chat that the page has open, live, as its socket tells it. */
export interface LiveChat {
  /** The chat as the service last told it, with every step: nothing while no chat is open. */
  snapshot: ChatSnapshot;
  /** The open chat's socket, to say something in it. None while no chat is open. */
  client: ChatClient | undefined;
  /**
   * Says a message in the chat of this id as soon as its socket is there: the first message of a chat that was just
   * started, which the page says once it opens the chat.
   */
  sayFirst: (chatId: string, content: string, references: ResourceReference[]) => void;
}

const noChat: ChatSnapshot = { connected: false, steps: [] };
const never = () => () => {};

/**
 * The chat of this id, live: its socket stays open while the page has the chat open, and comes back when the
 * connection was away.
 *
 * @param warehouseId the warehouse the page chose for the user's executions, which the agent's go into too
 */
export function useLiveChat(chatId: string | undefined, warehouseId?: number): LiveChat {
  /** The message that started a chat, to say in it once its socket is there. */
  const first = useRef<{ chatId: string; content: string; references: ResourceReference[]; warehouseId?: number }>(
    undefined
  );
  const client = useMemo(() => (chatId === undefined ? undefined : new ChatClient(chatId)), [chatId]);
  useEffect(() => {
    if (!client) return;
    client.connect();
    const started = first.current;
    if (started && started.chatId === chatId) {
      first.current = undefined;
      client.say(started.content, started.references, started.warehouseId);
    }
    return () => client.close();
  }, [client, chatId]);
  const snapshot = useSyncExternalStore(client?.subscribe ?? never, client?.snapshot ?? (() => noChat));
  return {
    snapshot,
    client,
    sayFirst: (id, content, references) => {
      first.current = { chatId: id, content, references, warehouseId };
    },
  };
}
