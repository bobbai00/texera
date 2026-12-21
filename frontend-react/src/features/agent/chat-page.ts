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

import { linkOptions } from "@tanstack/react-router";
import type { PageTarget } from "@/components/layout/page-link";
import type { Chat } from "./api";

/**
 * Where a chat opens: on the page of the session it was started in, in the editor of its workflow, beside the canvas,
 * once it has one, and on the page the app opens on until then. Only the chat itself is its page, so no other chat's
 * link shows as the one that is open.
 */
export function chatPage({ id, workflowId, sessionId }: Pick<Chat, "id" | "workflowId" | "sessionId">): PageTarget {
  if (sessionId !== undefined) {
    return linkOptions({ to: "/sessions/$sessionId", params: { sessionId }, search: { chat: id } });
  }
  return workflowId === undefined
    ? linkOptions({ to: "/", search: { chat: id }, activeOptions: { exact: true } })
    : linkOptions({ to: "/workflows/$workflowId", params: { workflowId }, search: { chat: id } });
}
