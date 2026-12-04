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

import { useInfiniteQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useRouter } from "@tanstack/react-router";
import { useRef, useState } from "react";
import { ErrorAlert } from "@/components/feedback/error-alert";
import { PageLink } from "@/components/layout/page-link";
import { renameResource, resourceKey } from "@/components/resource/api";
import { ResourceActions } from "@/components/resource/resource-actions";
import { useWorkingProject } from "@/components/resource/working-project";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { isOwn } from "@/lib/resource";
import { type Chat, chatDeletion, chatListQuery, chatListsKey, chatsIn, tellChatLists } from "../api";
import { chatPage } from "../chat-page";

/** How often the chats are listed again, to find one that someone else has just shared with the user. */
const listEveryMs = 30_000;

/**
 * The user's recent chats in the project they work in, as the rows of the navigation's list of chats, under its "New
 * chat": their own and those others shared with them, the one written in last first, more of them on request. A row opens its chat, in the
 * editor of the chat's workflow once it has one, and a chat of someone else's says whose it is. Each has the menu
 * every resource has: rename, which is typed over the name in place, share and delete, as far as the user may.
 */
export function ChatList() {
  const working = useWorkingProject();
  const { data, error, hasNextPage, isFetchingNextPage, fetchNextPage } = useInfiniteQuery({
    ...chatListQuery({ project: working?.id }),
    refetchInterval: listEveryMs,
  });
  return (
    <>
      {chatsIn(data).map(chat => (
        <ChatRow
          key={chat.id}
          chat={chat}
        />
      ))}
      {hasNextPage && (
        <li>
          <Button
            variant="ghost"
            size="sm"
            className="text-muted-foreground"
            disabled={isFetchingNextPage}
            onClick={() => void fetchNextPage()}>
            Show more
          </Button>
        </li>
      )}
      {error && !data && (
        <li className="min-w-56 md:min-w-0">
          <ErrorAlert error={error} />
        </li>
      )}
    </>
  );
}

function ChatRow({ chat }: { chat: Chat }) {
  const router = useRouter();
  const navigate = useNavigate();
  const [renaming, setRenaming] = useState(false);

  // A chat that is deleted while it is open leaves nothing to show: the page becomes the one a new chat starts on.
  function leaveIfOpen() {
    const { chat: open } = router.state.location.search as { chat?: number };
    if (open === chat.id) return navigate({ to: "/" });
  }

  return (
    <li className="flex max-w-72 min-w-0 items-center rounded-lg text-sm hover:bg-accent hover:text-accent-foreground has-[[aria-current=page]]:bg-accent has-[[aria-current=page]]:font-medium has-[[aria-current=page]]:text-accent-foreground md:max-w-none">
      {renaming ? (
        <ChatName
          chat={chat}
          onDone={() => setRenaming(false)}
        />
      ) : (
        // On a phone the rows stand in one line, so whose chat it is stands beside its name; in the column, under it.
        <PageLink
          page={chatPage(chat)}
          title={chat.name}
          className="flex min-w-0 flex-1 items-baseline gap-1.5 rounded-lg py-1 pr-2 pl-2 whitespace-nowrap md:flex-col md:items-stretch md:gap-0">
          <span className="truncate">{chat.name}</span>
          {!isOwn(chat) && (
            <>
              {" "}
              {/* In the one line of a phone, the name gives way before whose chat it is does. */}
              <span className="max-w-40 shrink-0 truncate text-xs font-normal text-muted-foreground md:max-w-none md:shrink">
                by {chat.owner}
              </span>
            </>
          )}
        </PageLink>
      )}
      <ResourceActions
        compact
        resource={chat}
        deletion={chatDeletion}
        onRename={() => setRenaming(true)}
        onDeleted={leaveIfOpen}
      />
    </li>
  );
}

/**
 * A chat's name, typed over in its row: Enter, or leaving the box, gives the chat the name, and Escape leaves it as
 * it was. The catalog keeps the name, so everyone the chat is shared with sees it.
 */
function ChatName({ chat, onDone }: { chat: Chat; onDone: () => void }) {
  const queryClient = useQueryClient();
  /** Whether what was typed has been dealt with: saved, or given up. Leaving the box after that does nothing more. */
  const settled = useRef(false);
  const rename = useMutation({
    mutationFn: (name: string) => renameResource(chat, name),
    onSuccess: (_, name) => {
      // The lists say the new name at once, and are read again for the catalog's own word.
      tellChatLists(queryClient, chat.id, { name });
      void queryClient.invalidateQueries({ queryKey: chatListsKey });
      void queryClient.invalidateQueries({ queryKey: resourceKey(chat) });
      onDone();
    },
    // A name that was refused stays in the box, to change or to give up.
    onError: () => {
      settled.current = false;
    },
  });

  function save(typed: string) {
    if (settled.current) return;
    settled.current = true;
    const name = typed.trim();
    if (name === "" || name === chat.name) onDone();
    else rename.mutate(name);
  }

  return (
    <div className="min-w-40 flex-1 space-y-1 p-0.5">
      <Input
        aria-label={`Name of the chat ${chat.name}`}
        defaultValue={chat.name}
        maxLength={256}
        autoFocus
        aria-invalid={rename.isError}
        onFocus={event => event.target.select()}
        onBlur={event => save(event.target.value)}
        onKeyDown={event => {
          if (event.key === "Enter") save(event.currentTarget.value);
          if (event.key === "Escape") {
            settled.current = true;
            onDone();
          }
        }}
      />
      {rename.error && (
        <p
          role="alert"
          className="px-2 text-xs font-normal text-destructive">
          {rename.error.message}
        </p>
      )}
    </div>
  );
}
