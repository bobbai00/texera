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

import { keepPreviousData, useInfiniteQuery } from "@tanstack/react-query";
import { SearchIcon } from "lucide-react";
import { type ReactNode, useState } from "react";
import { EmptyState } from "@/components/feedback/empty-state";
import { ErrorAlert } from "@/components/feedback/error-alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { useDelayed } from "@/components/use-delayed";
import type { ResourceDeletion } from "@/lib/resource";
import type { Reader } from "@/lib/session";
import {
  type ListedKind,
  type ResourceOf,
  type ResourceOrder,
  resourceListQuery,
  resourceOrders,
  resourceVisibilities,
  type ResourceVisibility,
} from "./api";
import { resourceKinds } from "./kinds";
import { ResourceActions } from "./resource-actions";
import { ResourceList } from "./resource-list";
import { ResourceReception } from "./resource-reception";
import { ResourceViewSwitch } from "./resource-view-switch";
import { ResourceVisibilityFilter } from "./resource-visibility-filter";
import { useResourceView } from "./use-resource-view";

export interface ResourceBrowserProps<K extends ListedKind> {
  kind: K;
  /**
   * Who reads the list. By default the user, who has what they may open, to share and delete as their access allows.
   * A guest has what anyone may open, and changes nothing.
   */
  reader?: Reader;
  /** The id of the project whose resources alone the user's list holds: the project they work in. */
  project?: number;
  /** What the list holds, such as "Datasets". */
  label: string;
  /** How a resource of this kind is deleted. Without it, a resource's menu has no "Delete". */
  deletion?: ResourceDeletion;
  /** What else each item says about its resource. */
  itemDetails?: (resource: ResourceOf<K>) => ReactNode;
  /** What to show when there is no resource at all, such as the way to create the first. */
  empty: ReactNode;
}

/** How long the search waits after the last key before it asks the server. */
const searchDelayMs = 300;

/**
 * Resources of one kind: a search box, the choice between the public ones and the others for a kind that has both, an
 * order, the views of a list, and more of them on request. It is the same for every kind and every reader, and asks
 * again for each change. A public resource says how it was received.
 */
export function ResourceBrowser<K extends ListedKind>({
  kind,
  reader = "user",
  project,
  label,
  deletion,
  itemDetails,
  empty,
}: ResourceBrowserProps<K>) {
  const [search, setSearch] = useState("");
  const keywords = useDelayed(search.trim(), searchDelayMs);
  const [visibility, setVisibility] = useState<ResourceVisibility>("all");
  const [orderBy, setOrderBy] = useState<ResourceOrder>("CreateTimeDesc");
  const [view, setView] = useResourceView();
  const { data, error, isPlaceholderData, hasNextPage, isFetchingNextPage, fetchNextPage } = useInfiniteQuery({
    ...resourceListQuery({ kind, reader, keywords, orderBy, visibility, project }),
    // The last answer stays on screen until the next one is there.
    placeholderData: keepPreviousData,
  });
  const resources = data?.pages.flatMap(page => page.resources);
  // How many like or copied a public one is said of the kinds that can be public, as the built-in environments cannot.
  const publicIds = resourceKinds[kind].canBePublic
    ? (resources?.filter(resource => resource.isPublic).map(resource => resource.id) ?? [])
    : [];
  // A guest's list is public throughout, so only the user chooses, and only of a kind that can be public.
  const chooses = reader === "user" && resourceKinds[kind].canBePublic;
  const narrowed = keywords !== "" || visibility !== "all";

  if (resources?.length === 0 && !narrowed && !isPlaceholderData) return empty;

  // What the list is narrowed to, as its words say it: "private datasets", or "datasets" where it holds them all.
  const asked = `${visibility === "all" ? "" : `${resourceVisibilities[visibility].toLowerCase()} `}${label.toLowerCase()}`;
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative w-full max-w-sm">
          <SearchIcon
            aria-hidden
            className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
          />
          <Input
            type="search"
            aria-label={`Search ${label.toLowerCase()}`}
            placeholder="Search by name or description"
            className="pl-8"
            value={search}
            onChange={event => setSearch(event.target.value)}
          />
        </div>
        {chooses && (
          <ResourceVisibilityFilter
            visibility={visibility}
            onChange={setVisibility}
          />
        )}
        <div className="ml-auto flex items-center gap-2">
          <Select
            value={orderBy}
            onValueChange={order => setOrderBy(order as ResourceOrder)}>
            <SelectTrigger aria-label="Order">
              <SelectValue />
            </SelectTrigger>
            <SelectContent
              position="popper"
              align="end">
              {Object.entries(resourceOrders).map(([order, orderLabel]) => (
                <SelectItem
                  key={order}
                  value={order}>
                  {orderLabel}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <ResourceViewSwitch
            view={view}
            onChange={setView}
          />
        </div>
      </div>
      <ErrorAlert error={error} />
      {resources === undefined ? (
        !error && <Skeleton className="h-32" />
      ) : resources.length === 0 ? (
        <EmptyState
          icon={keywords === "" ? resourceKinds[kind].icon : SearchIcon}
          title={keywords === "" ? `No ${asked}` : `No ${asked} match “${keywords}”`}
        />
      ) : (
        <div
          aria-busy={isPlaceholderData}
          className="space-y-3 aria-busy:opacity-60">
          <ResourceList
            label={label}
            resources={resources}
            view={view}
            publicOnly={reader === "guest"}
            itemDetails={resource => (
              <>
                {publicIds.includes(resource.id) && (
                  <ResourceReception
                    kind={kind}
                    id={resource.id}
                    shown={publicIds}
                  />
                )}{" "}
                {itemDetails?.(resource)}
              </>
            )}
            itemActions={
              reader === "user"
                ? resource => (
                    <ResourceActions
                      compact
                      resource={resource}
                      deletion={deletion}
                    />
                  )
                : undefined
            }
          />
          {hasNextPage && (
            <Button
              variant="outline"
              disabled={isFetchingNextPage}
              onClick={() => void fetchNextPage()}>
              Show more
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
