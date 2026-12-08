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

import { useMutation, useQuery, useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { XIcon } from "lucide-react";
import { type FormEvent, type ReactNode, useId, useState } from "react";
import { EmptyState } from "@/components/feedback/empty-state";
import { ErrorAlert } from "@/components/feedback/error-alert";
import { Page, PageHeader } from "@/components/layout/page";
import {
  accessQuery,
  changeAccess,
  resourceKey,
  resourceListKey,
  type SharedAccess,
  type SharedWith,
  unshareResource,
} from "@/components/resource/api";
import { resourceKinds, unlistedKinds } from "@/components/resource/kinds";
import { ResourceActions } from "@/components/resource/resource-actions";
import { AccessBadge } from "@/components/resource/resource-badges";
import { ResourceList } from "@/components/resource/resource-list";
import { ResourceViewSwitch } from "@/components/resource/resource-view-switch";
import { useResourceView } from "@/components/resource/use-resource-view";
import { workingProjectKey } from "@/components/resource/working-project";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { UserAvatar } from "@/components/user-avatar";
import { formText } from "@/lib/form";
import { formatDate } from "@/lib/format";
import { accessLabels, can, type Resource } from "@/lib/resource";
import { projectContentsQuery, projectDeletion, projectQuery, updateProject } from "../api";

export interface ProjectPageProps {
  projectId: number;
  /** Called once the project is deleted, for the page to leave. */
  onDeleted: () => void | Promise<void>;
}

/**
 * A project's own page: its name and description, which whoever may edit it changes in place, its members with
 * what each may do, and everything in it. "Share" adds a member.
 */
export function ProjectPage({ projectId, onDeleted }: ProjectPageProps) {
  const { data: project } = useSuspenseQuery(projectQuery(projectId));
  const [editing, setEditing] = useState(false);
  const kind = resourceKinds.project;
  return (
    <Page>
      <PageHeader
        parents={[{ label: kind.plural, page: kind.listPage }]}
        title={project.name}
        icon={kind.icon}
        badges={<AccessBadge resource={project} />}
        description={project.description}
        meta={
          <>
            Owner: {project.owner} · Created {formatDate(project.createdAt)}
          </>
        }
        editor={
          editing ? (
            <ProjectDetailsForm
              project={project}
              onDone={() => setEditing(false)}
            />
          ) : undefined
        }
        actions={
          <ResourceActions
            resource={project}
            deletion={projectDeletion}
            onRename={() => setEditing(true)}
            onDeleted={onDeleted}
          />
        }
      />
      <Members project={project} />
      <Contents project={project} />
    </Page>
  );
}

/**
 * The project's name and description, typed over where they are shown: saving gives the project both, and Escape
 * leaves them as they were.
 */
function ProjectDetailsForm({ project, onDone }: { project: Resource; onDone: () => void }) {
  const queryClient = useQueryClient();
  const save = useMutation({
    mutationFn: (details: { name: string; description: string }) => updateProject(project.id, details),
    onSuccess: async () => {
      // Its name shows on its page, in the lists of projects, and in the navigation while the user works in it.
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: resourceKey(project) }),
        queryClient.invalidateQueries({ queryKey: resourceListKey("project") }),
        queryClient.invalidateQueries({ queryKey: workingProjectKey }),
      ]);
      onDone();
    },
  });

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    save.mutate({ name: formText(form, "name"), description: formText(form, "description") });
  }

  return (
    <form
      noValidate
      aria-label={`Change ${project.name}`}
      onSubmit={handleSubmit}
      onKeyDown={event => {
        if (event.key === "Escape") onDone();
      }}
      className="space-y-2">
      <Input
        name="name"
        aria-label="Name"
        defaultValue={project.name}
        maxLength={256}
        // The form takes the place of the name the user asked to change, so the keyboard goes where they were looking.
        autoFocus
        className="text-lg font-semibold"
      />
      <Textarea
        name="description"
        aria-label="Description"
        defaultValue={project.description}
        placeholder="What the project is for"
      />
      <ErrorAlert error={save.error} />
      <div className="flex gap-2">
        <Button
          type="submit"
          disabled={save.isPending}>
          Save
        </Button>
        <Button
          type="button"
          variant="outline"
          onClick={onDone}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

/**
 * The people the project is shared with, each with what they may do: its owner first. Whoever may share the project
 * changes what each other member may do, or takes the project back from them, in place.
 */
function Members({ project }: { project: Resource }) {
  const headingId = useId();
  const queryClient = useQueryClient();
  const access = useQuery(accessQuery(project));
  const mayShare = can(project, "share");
  const refresh = () => queryClient.invalidateQueries({ queryKey: accessQuery(project).queryKey });
  const change = useMutation({
    mutationFn: ({ person, level }: { person: SharedWith; level: SharedAccess }) =>
      changeAccess(project, person, level),
    onSettled: refresh,
  });
  const remove = useMutation({
    mutationFn: (person: SharedWith) => unshareResource(project, person),
    onSuccess: refresh,
  });

  return (
    <section
      aria-labelledby={headingId}
      className="space-y-3">
      <h2
        id={headingId}
        className="text-base font-semibold">
        Members
      </h2>
      <ErrorAlert error={access.error ?? change.error ?? remove.error} />
      {access.isPending && <Skeleton className="h-16" />}
      {access.isSuccess && (
        <Card className="gap-0 py-0">
          <ul
            aria-labelledby={headingId}
            className="divide-y">
            <Member
              name={access.data.ownerName}
              email={access.data.owner}>
              <span className="text-sm">{accessLabels.owner}</span>
            </Member>
            {access.data.people.map(person => (
              <Member
                key={person.uid}
                name={person.name}
                email={person.email}>
                {mayShare ? (
                  <>
                    <Select
                      // What was asked for shows at once, while the server makes it so.
                      value={
                        change.isPending && change.variables.person.uid === person.uid
                          ? change.variables.level
                          : person.access
                      }
                      onValueChange={level => change.mutate({ person, level: level as SharedAccess })}>
                      <SelectTrigger
                        size="sm"
                        aria-label={`What ${person.name} may do`}>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent position="popper">
                        <SelectItem value="view">{accessLabels.view}</SelectItem>
                        <SelectItem value="edit">{accessLabels.edit}</SelectItem>
                      </SelectContent>
                    </Select>
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label={`Remove ${person.name}`}
                      disabled={remove.isPending}
                      onClick={() => remove.mutate(person)}>
                      <XIcon />
                    </Button>
                  </>
                ) : (
                  <span className="text-sm">{accessLabels[person.access]}</span>
                )}
              </Member>
            ))}
          </ul>
        </Card>
      )}
    </section>
  );
}

/** A member of the project: who they are, and what they may do. */
function Member({ name, email, children }: { name: string; email: string; children: ReactNode }) {
  return (
    <li className="flex items-center gap-3 px-4 py-3">
      <UserAvatar name={name} />
      <div className="min-w-0 flex-1">
        <p className="truncate font-medium">{name}</p>
        {email !== name && <p className="truncate text-sm text-muted-foreground">{email}</p>}
      </div>
      <div className="flex shrink-0 items-center gap-1">{children}</div>
    </li>
  );
}

/** Everything in the project that the user reaches, newest first, in the view they have their lists in. */
function Contents({ project }: { project: Resource }) {
  const headingId = useId();
  const [view, setView] = useResourceView();
  const contents = useQuery(projectContentsQuery(project.id));
  // On the project's own page, that something reached the user through this project goes without saying. A kind the
  // app does not list among a user's work for now is not listed here either.
  const resources = contents.data
    ?.filter(({ kind }) => !unlistedKinds.has(kind))
    .map(({ sharedThrough, ...resource }) =>
      sharedThrough && sharedThrough.id !== project.id ? { ...resource, sharedThrough } : resource
    );
  return (
    <section
      aria-labelledby={headingId}
      className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <h2
          id={headingId}
          className="text-base font-semibold">
          In this project
        </h2>
        {resources && resources.length > 0 && (
          <ResourceViewSwitch
            view={view}
            onChange={setView}
          />
        )}
      </div>
      <ErrorAlert error={contents.error} />
      {contents.isPending && <Skeleton className="h-16" />}
      {resources?.length === 0 && (
        <EmptyState
          icon={resourceKinds.project.icon}
          title="Nothing in it yet"
          description="What anyone makes while they work in this project goes here, and so does what a chat in it makes."
        />
      )}
      {resources && resources.length > 0 && (
        <ResourceList
          label="In this project"
          resources={resources}
          view={view}
        />
      )}
    </section>
  );
}
