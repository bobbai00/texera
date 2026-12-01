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

import { Share2Icon } from "lucide-react";
import { ShareDialog } from "@/components/resource/share-dialog";
import { Button } from "@/components/ui/button";
import { can, type Resource } from "@/lib/resource";

export interface ShareChatProps {
  /** The chat that is open, as the resource it is. */
  chat: Resource;
  /** In a narrow place, such as a panel's header: the button is its picture alone. */
  compact?: boolean;
}

/**
 * The way to share a chat from the chat itself: the dialog every resource is shared with, which says what the chat
 * made, since that goes to the same people. Nothing, for someone who may not share the chat.
 */
export function ShareChat({ chat, compact = false }: ShareChatProps) {
  if (!can(chat, "share")) return null;
  return (
    <ShareDialog resource={chat}>
      <Button
        variant={compact ? "ghost" : "outline"}
        size={compact ? "icon-sm" : "sm"}
        aria-label="Share this chat"
        title="Share this chat, and what it made, with other people">
        <Share2Icon />
        {!compact && "Share"}
      </Button>
    </ShareDialog>
  );
}
