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

import { PageLink } from "@/components/layout/page-link";
import type { NamedResourceRef, Resource } from "@/lib/resource";
import { resourcePage } from "./kinds";

/** A chat by its name, which opens the chat. */
export function ChatLink({ chat }: { chat: NamedResourceRef }) {
  const page = resourcePage(chat);
  if (!page) return chat.name;
  return (
    <PageLink
      page={page}
      className="font-medium underline underline-offset-2 hover:text-foreground">
      {chat.name}
    </PageLink>
  );
}

/**
 * Where a resource came from, in a few words: the chat that made it, or, when that chat is how the resource reached
 * the user, that it is shared with them through the chat. Nothing, for a resource no chat made.
 */
export function ResourceOrigin({ resource }: { resource: Pick<Resource, "createdIn" | "sharedThrough"> }) {
  const chat = resource.sharedThrough ?? resource.createdIn;
  if (!chat) return null;
  return (
    <>
      {resource.sharedThrough ? "Shared with you through the chat " : "Made in the chat "}
      <ChatLink chat={chat} />
    </>
  );
}
