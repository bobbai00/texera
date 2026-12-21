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

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { MessagesSquareIcon } from "lucide-react";
import { type FormEvent, type ReactNode, useState } from "react";
import { presenceClassNames } from "@/components/canvas/presence";
import { EmptyState } from "@/components/feedback/empty-state";
import { ErrorAlert } from "@/components/feedback/error-alert";
import { FloatingArea } from "@/components/floating/floating-area";
import { PageLink } from "@/components/layout/page-link";
import { resourceKey, resourceListKey } from "@/components/resource/api";
import { resourceKinds } from "@/components/resource/kinds";
import { ResourceActions } from "@/components/resource/resource-actions";
import { ResourceProject } from "@/components/resource/resource-project";
import { Input } from "@/components/ui/input";
import { UserAvatar } from "@/components/user-avatar";
import { formText } from "@/lib/form";
import { can, type Resource } from "@/lib/resource";
import type { Collaborator, SaveState } from "@/lib/workflow/room";
import { renameSession, sessionDeletion } from "../api";

/** What the page says of the session's draft, by how its saving stands. */
const saveWords: Record<SaveState, string> = { saved: "Saved", saving: "Saving…", failed: "Not saved" };

export interface SessionPageProps {
  session: Resource;
  /** This person, as the others in the session's room see them: none until they are in it. */
  me?: Collaborator;
  /** The others in the session's room now. */
  others: Collaborator[];
  /** How what is on the session stands with its room: whether it is saved, and why not, if it is not. */
  saving: { save: SaveState; offline: boolean; problem?: string };
  /** What is on the session, listed on the left of its graph. */
  contents: ReactNode;
  /** The session's graph, which fills the middle of the page. */
  graph: ReactNode;
  /** The chat about the session, on the right of its graph. Its place stays, empty, without one. */
  chat?: ReactNode;
  /** Called once the session is deleted, for the page to leave. */
  onDeleted: () => void | Promise<void>;
}

/**
 * A session's own page: its name and the people in it now on top, what is on it on the left, its graph in the middle,
 * and the chat about it on the right. Whoever may edit it renames it in place, and its owner shares it and deletes it.
 */
export function SessionPage({ session, me, others, saving, contents, graph, chat, onDeleted }: SessionPageProps) {
  const [renaming, setRenaming] = useState(false);
  const kind = resourceKinds.session;
  const people = me ? [me, ...others] : others;
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <header className="flex min-h-12 shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b px-3 py-1.5">
        <div className="flex min-w-40 flex-1 items-center gap-1">
          <PageLink
            page={kind.listPage}
            className="text-sm text-muted-foreground hover:text-foreground">
            {kind.plural}
          </PageLink>
          <span className="text-muted-foreground">/</span>
          {renaming ? (
            <SessionNameForm
              session={session}
              onDone={() => setRenaming(false)}
            />
          ) : (
            <h1 className="truncate text-sm font-medium">{session.name}</h1>
          )}
          <span
            role="status"
            title={saving.problem}
            className="ml-2 shrink-0 text-sm text-muted-foreground">
            {!can(session, "edit") ? "View only" : saving.offline ? "Offline" : saveWords[saving.save]}
          </span>
          <ResourceProject
            resource={session}
            className="ml-2 shrink-0 text-sm text-muted-foreground"
          />
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <ul
            aria-label="In this session"
            className="flex flex-wrap items-center gap-1.5">
            {people.map(person => (
              <li
                key={person.clientId}
                className="flex items-center gap-1.5 rounded-full border py-0.5 pr-3 pl-0.5 text-sm">
                {/* In the color the others see them in, as on the graph. */}
                <UserAvatar
                  name={person.name}
                  className={presenceClassNames(person).label}
                />
                {person === me ? `${person.name} (you)` : person.name}
              </li>
            ))}
          </ul>
          <ResourceActions
            resource={session}
            deletion={sessionDeletion}
            onRename={() => setRenaming(true)}
            onDeleted={onDeleted}
          />
        </div>
      </header>
      <div className="flex min-h-0 flex-1">
        <aside
          aria-label="On this session"
          className="w-72 shrink-0 overflow-y-auto border-r">
          {contents}
        </aside>
        <FloatingArea
          className="min-h-0 min-w-0 flex-1"
          panels={null}>
          {graph}
        </FloatingArea>
        <aside
          aria-label="Chat"
          className="flex w-80 shrink-0 flex-col border-l">
          {chat ?? (
            <EmptyState
              icon={MessagesSquareIcon}
              title="Chat"
              description="The chat with the agent about this session comes here."
            />
          )}
        </aside>
      </div>
    </div>
  );
}

/** The session's name, typed over where it is shown: Enter gives the session the name, and Escape leaves it as it was. */
function SessionNameForm({ session, onDone }: { session: Resource; onDone: () => void }) {
  const queryClient = useQueryClient();
  const rename = useMutation({
    mutationFn: (name: string) => renameSession(session.id, name),
    onSuccess: async () => {
      // Its name shows on its page, and in the lists of sessions.
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: resourceKey(session) }),
        queryClient.invalidateQueries({ queryKey: resourceListKey("session") }),
      ]);
      onDone();
    },
  });

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const name = formText(new FormData(event.currentTarget), "name").trim();
    if (name === "" || name === session.name) onDone();
    else rename.mutate(name);
  }

  return (
    <form
      noValidate
      aria-label={`Rename ${session.name}`}
      onSubmit={handleSubmit}
      onKeyDown={event => {
        if (event.key === "Escape") onDone();
      }}
      className="flex min-w-0 items-center gap-2">
      <Input
        name="name"
        aria-label="Name"
        defaultValue={session.name}
        autoFocus
        disabled={rename.isPending}
        className="h-8 w-64"
      />
      <ErrorAlert error={rename.error} />
    </form>
  );
}
