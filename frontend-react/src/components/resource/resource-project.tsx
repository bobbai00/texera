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
import { ChevronDownIcon } from "lucide-react";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { can, type NamedResourceRef, type Resource } from "@/lib/resource";
import { moveResource, resourceKey, resourceListKey, resourceListQuery } from "./api";
import { ResourceLink } from "./resource-origin";

export interface ResourceProjectProps {
  resource: Pick<Resource, "kind" | "id" | "project" | "access" | "builtin">;
  /** What goes before it on its line, such as a separator, which shows only when it does. */
  prefix?: ReactNode;
  /** The class of what holds it, where it stands apart, as in a header of its own. */
  className?: string;
}

/** What the menu calls being in no project. */
const none = "No project";

/**
 * The project a resource is in, beside its owner on its page, which opens the project. Its owner moves it there, in
 * place, into another project they may edit in or out of any: whoever the project is shared with has what is in it.
 * Nothing, for a resource in no project that the user may not move, or has no project to move into, for a project, and
 * for what comes with Texera, which is in none.
 */
export function ResourceProject({ resource, prefix, className }: ResourceProjectProps) {
  if (resource.kind === "project" || resource.builtin) return null;
  if (can(resource, "move"))
    return (
      <ProjectMenu
        resource={resource}
        prefix={prefix}
        className={className}
      />
    );
  if (!resource.project) return null;
  return (
    <span className={className}>
      {prefix}Project: <ResourceLink resource={resource.project} />
    </span>
  );
}

/** The project a resource of the user's own is in, and beside it the menu of the projects it may go into. */
function ProjectMenu({ resource, prefix, className }: ResourceProjectProps) {
  const queryClient = useQueryClient();
  const { data } = useInfiniteQuery(resourceListQuery({ kind: "project", orderBy: "NameAsc" }));
  // A resource goes only into a project the user may edit in, and stays listed in the one it is in.
  const projects = (data?.pages.flatMap(page => page.resources) ?? []).filter(
    project => can(project, "edit") || project.id === resource.project?.id
  );
  const move = useMutation({
    mutationFn: (project: NamedResourceRef | null) => moveResource(resource, project?.id ?? null),
    // The resource's page says where it is, and the lists of its kind and what each project holds follow it.
    onSettled: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: resourceKey(resource) }),
        queryClient.invalidateQueries({ queryKey: resourceListKey(resource.kind) }),
        queryClient.invalidateQueries({ queryKey: ["resources", "project"] }),
      ]),
  });
  // Where it was moved shows at once, while the server moves it.
  const shown = move.isPending ? move.variables : (resource.project ?? null);
  // Someone who works in no project is not told of projects.
  if (!shown && projects.length === 0) return null;

  function pick(value: string) {
    const project = projects.find(each => String(each.id) === value);
    move.mutate(project ? { kind: "project", id: project.id, name: project.name } : null);
  }

  return (
    <span className={className}>
      {prefix}Project: {shown ? <ResourceLink resource={shown} /> : "None"}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label="Move it into another project"
            title="Move it into another project"
            className="ml-0.5 align-middle text-muted-foreground hover:text-foreground">
            <ChevronDownIcon className="size-4" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="start"
          className="w-60">
          <DropdownMenuLabel>Move it into</DropdownMenuLabel>
          <DropdownMenuRadioGroup
            value={shown ? String(shown.id) : none}
            onValueChange={pick}>
            <DropdownMenuRadioItem value={none}>{none}</DropdownMenuRadioItem>
            {projects.length > 0 && <DropdownMenuSeparator />}
            {projects.map(project => (
              <DropdownMenuRadioItem
                key={project.id}
                value={String(project.id)}>
                <span className="truncate">{project.name}</span>
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
      {move.error && (
        <span
          role="alert"
          className="text-destructive">
          {" "}
          Not moved: {move.error.message}
        </span>
      )}
    </span>
  );
}
