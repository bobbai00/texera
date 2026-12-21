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
import { ListIcon, MessagesSquareIcon, Redo2Icon, Undo2Icon } from "lucide-react";
import { type FormEvent, type ReactNode, useEffect, useState } from "react";
import { presenceClassNames } from "@/components/canvas/presence";
import { EmptyState } from "@/components/feedback/empty-state";
import { ErrorAlert } from "@/components/feedback/error-alert";
import { FloatingArea } from "@/components/floating/floating-area";
import { FloatingPanel } from "@/components/floating/floating-panel";
import { useFloatingPanel } from "@/components/floating/use-floating-panel";
import { PageLink } from "@/components/layout/page-link";
import { resourceKey, resourceListKey } from "@/components/resource/api";
import { resourceKinds } from "@/components/resource/kinds";
import { ResourceActions } from "@/components/resource/resource-actions";
import { ResourceProject } from "@/components/resource/resource-project";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { UserAvatar } from "@/components/user-avatar";
import { formText } from "@/lib/form";
import { can, type Resource } from "@/lib/resource";
import type { History } from "@/lib/workflow/document";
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
  /** What is on the session, listed in a panel docked to the left of its graph. */
  contents: ReactNode;
  /** What is done to what is on the session from its panel's head, as putting a resource on it. */
  actions?: ReactNode;
  /** The controls of the session's execution, from another feature, in its bar. */
  toolbar?: ReactNode;
  /**
   * Undoing and redoing this person's own changes to the session, for whoever may change it: buttons in its bar, and
   * the keys that undo and redo anywhere on the page but in a field.
   */
  undo?: { history: History; onUndo: () => void; onRedo: () => void };
  /** The session's graph, which fills the page under its panels. */
  graph: ReactNode;
  /**
   * The chat about the session: a `FloatingPanel` docked to the right of its graph, from another feature. Without one,
   * a panel there says where it comes.
   */
  chat?: ReactNode;
  /** More `FloatingPanel`s over its graph, from other features, as an operation's code open to read or write. */
  panels?: ReactNode;
  /** Called once the session is deleted, for the page to leave. */
  onDeleted: () => void | Promise<void>;
}

/**
 * A session's own page: its name and the people in it now on top, and under them its graph, with what is on it in a
 * panel on the left and the chat about it in one on the right. Each panel is minimized, moved and resized as the
 * editor's are, and stays as the user left it. Whoever may edit the session renames it in place, and its owner shares
 * it and deletes it.
 */
export function SessionPage({
  session,
  me,
  others,
  saving,
  contents,
  actions,
  toolbar,
  undo,
  graph,
  chat,
  panels,
  onDeleted,
}: SessionPageProps) {
  const [renaming, setRenaming] = useState(false);
  useUndoKeys(undo);
  const list = useFloatingPanel({ id: "session-contents", dock: "left", size: { width: 288 } });
  const comingChat = useFloatingPanel({ id: "session-chat", dock: "right", size: { width: 320, height: 240 } });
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
          {undo && (
            <div className="flex items-center">
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label="Undo"
                title="Undo"
                disabled={!undo.history.canUndo}
                onClick={undo.onUndo}>
                <Undo2Icon />
              </Button>
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label="Redo"
                title="Redo"
                disabled={!undo.history.canRedo}
                onClick={undo.onRedo}>
                <Redo2Icon />
              </Button>
            </div>
          )}
          {toolbar}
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
      <FloatingArea
        className="min-h-0 min-w-0 flex-1"
        panels={
          <>
            <FloatingPanel
              panel={list}
              title="On this session"
              icon={ListIcon}
              actions={actions}>
              {contents}
            </FloatingPanel>
            {chat ?? (
              <FloatingPanel
                panel={comingChat}
                title="Chat"
                icon={MessagesSquareIcon}>
                <EmptyState
                  icon={MessagesSquareIcon}
                  title="Chat"
                  description="The chat with the agent about this session comes here."
                />
              </FloatingPanel>
            )}
            {panels}
          </>
        }>
        {graph}
      </FloatingArea>
    </div>
  );
}

/** What is typed in: a field, a list to choose from, or text that can be edited, which undoes what was typed. */
const fields = "input, textarea, select, [contenteditable]";

/** Undoes on ⌘Z or Ctrl+Z, and redoes on ⇧⌘Z or Shift+Ctrl+Z, wherever on the page but in a field or a dialog. */
function useUndoKeys(undo: SessionPageProps["undo"]) {
  const onUndo = undo?.onUndo;
  const onRedo = undo?.onRedo;
  useEffect(() => {
    if (!onUndo || !onRedo) return;
    const handle = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== "z") return;
      if (event.target instanceof Element && event.target.closest(`${fields}, [role=dialog]`)) return;
      event.preventDefault();
      if (event.shiftKey) onRedo();
      else onUndo();
    };
    window.addEventListener("keydown", handle);
    return () => window.removeEventListener("keydown", handle);
  }, [onUndo, onRedo]);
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
