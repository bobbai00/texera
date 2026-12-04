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
import { cn } from "cn";
import { ChevronsUpDownIcon, LayersIcon, type LucideIcon, PlusIcon } from "lucide-react";
import { useState } from "react";
import { ErrorAlert } from "@/components/feedback/error-alert";
import { resourceListQuery } from "@/components/resource/api";
import { resourceKinds } from "@/components/resource/kinds";
import { chooseWorkingProject, useWorkingProject } from "@/components/resource/working-project";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { NamedResourceRef } from "@/lib/resource";
import { NewProjectDialog } from "./new-project-dialog";

export interface ProjectPickerProps {
  /** Whether it is the project's icon alone, as in the folded navigation, rather than its icon and its name. */
  compact?: boolean;
}

/** What the menu calls no project: the pages then show everything the user has, in any project or in none. */
const all = "All";

/**
 * The top of the navigation: the project the user works in, which every page follows. Its menu has "All", for no
 * project, then the projects the user may read, and "New project" at the end.
 */
export function ProjectPicker({ compact = false }: ProjectPickerProps) {
  const queryClient = useQueryClient();
  const working = useWorkingProject();
  const [creating, setCreating] = useState(false);
  const { data } = useInfiniteQuery(resourceListQuery({ kind: "project", orderBy: "NameAsc" }));
  const projects = data?.pages.flatMap(page => page.resources) ?? [];
  const choose = useMutation({
    mutationFn: (project: NamedResourceRef | null) => chooseWorkingProject(queryClient, project),
  });
  // What was picked shows at once, while the server keeps it.
  const shown = choose.isPending ? choose.variables : working;
  const label = shown?.name ?? all;

  function pick(value: string) {
    const project = projects.find(each => String(each.id) === value);
    choose.mutate(project ? { kind: "project", id: project.id, name: project.name } : null);
  }

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="outline"
            aria-label={`Project: ${label}`}
            title={label}
            className={cn("bg-card", compact ? "size-9 p-0" : "h-11 w-full justify-start gap-2.5 px-2")}>
            <ProjectIcon icon={shown ? resourceKinds.project.icon : LayersIcon} />
            {!compact && (
              <>
                <span className="min-w-0 flex-1 truncate text-left font-medium">{label}</span>
                <ChevronsUpDownIcon className="text-muted-foreground" />
              </>
            )}
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          side={compact ? "right" : "bottom"}
          align="start"
          className="w-56">
          <DropdownMenuRadioGroup
            value={shown ? String(shown.id) : all}
            onValueChange={pick}>
            <DropdownMenuRadioItem value={all}>
              <LayersIcon />
              {all}
            </DropdownMenuRadioItem>
            {projects.length > 0 && <DropdownMenuSeparator />}
            {projects.map(project => (
              <DropdownMenuRadioItem
                key={project.id}
                value={String(project.id)}>
                <ProjectIcon icon={resourceKinds.project.icon} />
                <span className="truncate">{project.name}</span>
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => setCreating(true)}>
            <PlusIcon />
            New project
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {choose.error && !compact && <ErrorAlert error={choose.error} />}
      <NewProjectDialog
        open={creating}
        onOpenChange={setCreating}
      />
    </>
  );
}

/** A project's icon on a tile of its own color, as the page of a project draws it larger. */
function ProjectIcon({ icon: Icon }: { icon: LucideIcon }) {
  return (
    <span
      aria-hidden
      className="inline-flex size-6 shrink-0 items-center justify-center rounded-md bg-primary/12 text-primary">
      <Icon className="size-4" />
    </span>
  );
}
