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

import { cn } from "cn";
import { GitForkIcon, Redo2Icon, Undo2Icon } from "lucide-react";
import type { ReactNode } from "react";
import { CollaboratorAvatar } from "@/components/canvas/collaborator-avatar";
import { PageLink } from "@/components/layout/page-link";
import { resourceKinds } from "@/components/resource/kinds";
import { ResourceOrigin } from "@/components/resource/resource-origin";
import { ResourceProject } from "@/components/resource/resource-project";
import { Button } from "@/components/ui/button";
import type { History } from "@/lib/workflow/document";
import { type Collaborator, collaboratorName } from "@/lib/workflow/presence";
import type { RoomState } from "@/lib/workflow/room";
import type { Workflow } from "../api";

export interface EditorToolbarProps {
  workflow: Workflow;
  /** Whether the workflow is saved, as the room says, and why not, if it is not. */
  save: RoomState["save"];
  saveProblem?: string;
  offline: boolean;
  /** Others in the room, any of whom the user may follow. */
  collaborators: Collaborator[];
  followed?: Collaborator;
  /** Follows someone, by their id in the room, or no one. */
  onFollow: (clientId: number | undefined) => void;
  /** Whether a version is shown in place of the workflow: no one is followed then, and it has no lineage of its own. */
  viewing: boolean;
  /** Whether nothing is changed here: a version, or a workflow the user may only view. */
  onlyLooking: boolean;
  history: History;
  onUndo: () => void;
  onRedo: () => void;
  /** The menu of what else is done with the whole workflow. */
  menu?: ReactNode;
  /** Controls of another feature's at the end, such as those that start and stop an execution. */
  toolbar?: ReactNode;
}

const saveLabels = { saved: "Saved", saving: "Saving…", failed: "Not saved" };

/**
 * The workflow editor's toolbar: the workflow's name, whether it is saved, the project it is in and the chat that made
 * it, the others editing it, to follow, undo and redo, its lineage, the menu of the whole workflow, and the controls of
 * its executions. In a narrow place the controls move to a line of their own, under the name.
 */
export function EditorToolbar({
  workflow,
  save,
  saveProblem,
  offline,
  collaborators,
  followed,
  onFollow,
  viewing,
  onlyLooking,
  history,
  onUndo,
  onRedo,
  menu,
  toolbar,
}: EditorToolbarProps) {
  const { readonly } = workflow;
  // Where the catalog cannot say what the user may do with it, they are taken for one who may edit it, if they may.
  const placed = { kind: "workflow" as const, ...workflow, access: workflow.access ?? (readonly ? "view" : "edit") };
  // That the user has it through the project it is in goes unsaid, as the project is said.
  const origin: Pick<Workflow, "createdIn" | "sharedThrough"> =
    workflow.sharedThrough?.kind === "project" ? { createdIn: workflow.createdIn } : workflow;
  return (
    <div
      role="toolbar"
      aria-label="Workflow"
      className="flex min-h-12 shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b px-3 py-1.5">
      <div className="flex min-w-40 flex-1 items-center gap-1">
        <PageLink
          page={resourceKinds.workflow.listPage}
          className="text-sm text-muted-foreground hover:text-foreground">
          {resourceKinds.workflow.plural}
        </PageLink>
        <span className="text-muted-foreground">/</span>
        <h1 className="truncate text-sm font-medium">{workflow.name}</h1>
        <span
          role="status"
          title={saveProblem}
          className="ml-2 shrink-0 text-sm text-muted-foreground">
          {readonly ? "View only" : offline ? "Offline" : saveLabels[save]}
        </span>
        {/* The project it is in, which its owner moves it out of in place, as on the page of any resource. */}
        <ResourceProject
          resource={placed}
          className="ml-2 shrink-0 text-sm text-muted-foreground"
        />
        {/* A workflow that a chat made says so, and whoever has it through that chat is told that too. */}
        {(origin.createdIn ?? origin.sharedThrough) && (
          <p className="ml-2 min-w-0 truncate text-sm text-muted-foreground">
            <ResourceOrigin resource={origin} />
          </p>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-1">
        {collaborators.length > 0 && (
          <ul
            aria-label="Also editing"
            className="mr-2 flex items-center gap-1">
            {collaborators.map(collaborator => (
              <li key={collaborator.clientId}>
                <button
                  type="button"
                  aria-label={`Follow ${collaboratorName(collaborator)}`}
                  aria-pressed={collaborator === followed}
                  title={`Follow ${collaboratorName(collaborator)}: see what they select and the code they open`}
                  disabled={viewing}
                  className={cn(
                    "block rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring",
                    collaborator === followed && "ring-2 ring-ring ring-offset-2 ring-offset-background"
                  )}
                  onClick={() => onFollow(collaborator === followed ? undefined : collaborator.clientId)}>
                  <CollaboratorAvatar collaborator={collaborator} />
                </button>
              </li>
            ))}
            {followed && <li className="ml-1 text-sm text-muted-foreground">Following {collaboratorName(followed)}</li>}
          </ul>
        )}
        {!onlyLooking && (
          <>
            <Button
              variant="ghost"
              size="icon"
              aria-label="Undo"
              disabled={!history.canUndo}
              onClick={onUndo}>
              <Undo2Icon />
            </Button>
            <Button
              variant="ghost"
              size="icon"
              aria-label="Redo"
              disabled={!history.canRedo}
              onClick={onRedo}>
              <Redo2Icon />
            </Button>
          </>
        )}
        {!viewing && (
          // What the workflow read and was made from, version by version, its executions and what they kept.
          <Button
            variant="ghost"
            size="icon"
            aria-label="Lineage"
            title="Lineage: what each version read, its executions and what they kept"
            asChild>
            <PageLink page={resourceKinds.workflow.lineagePage(workflow.id)}>
              <GitForkIcon />
            </PageLink>
          </Button>
        )}
        {!viewing && menu}
        {!viewing && toolbar}
      </div>
    </div>
  );
}
