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
import type { ReactNode } from "react";
import { PageLink, type PageTarget } from "@/components/layout/page-link";
import { UserAvatar } from "@/components/user-avatar";
import { formatBytes, formatDate } from "@/lib/format";
import { isOwn, type Resource } from "@/lib/resource";
import { kindWord, resourceKinds } from "./kinds";
import { ResourceLink } from "./resource-origin";

// What a list says of one resource, as parts that every view lays out its own way (resource-views.ts): a view decides
// where each part stands, never what it says, so a resource reads the same in all of them. A view puts a space between
// two parts, so that an item read as text keeps their words apart.

/** One resource of a list, with what the list was given to say of it and to do with it. */
export interface ResourceListItem {
  /** What tells it from the others of the list, which may hold resources of several kinds. */
  key: string;
  resource: Resource;
  /** Whether to show the resource's kind, as a list of several kinds does. */
  showKind: boolean;
  /**
   * Whether to say whose the resource is to the user: their own, or shared by its owner. A list of everyone's, as an
   * administrator's, names the owner alone.
   */
  showSharing: boolean;
  /** Where its name leads, for a kind whose resources have a page. */
  page?: PageTarget;
  /** What else the list says of it beside its name, such as whether it is public. */
  details: ReactNode;
  /** Its buttons, such as its menu. */
  actions: ReactNode;
}

/** What every view of a list is given. */
export interface ResourceLayoutProps {
  /** What the list holds, for assistive technology, such as "Datasets". */
  label: string;
  /** In the order to show them. */
  items: ResourceListItem[];
  /** Whether the list gives its resources buttons: where a view lines them up, one without any keeps their place. */
  hasActions: boolean;
}

/** The resource's name, which opens its page, after its kind's icon in a list of several kinds. */
export function ResourceName({ item: { resource, showKind, page } }: { item: ResourceListItem }) {
  const { icon: KindIcon } = resourceKinds[resource.kind];
  const className = "truncate font-medium";
  return (
    <>
      {showKind && (
        <KindIcon
          aria-hidden
          className="size-4 shrink-0 text-muted-foreground"
        />
      )}
      {/* A name that is cut off shows whole on hover. */}
      {page ? (
        <PageLink
          page={page}
          title={resource.name}
          className={cn(className, "hover:underline")}>
          {resource.name}
        </PageLink>
      ) : (
        <span
          title={resource.name}
          className={className}>
          {resource.name}
        </span>
      )}
    </>
  );
}

/** The resource's description, if it has one, cut as the view says. */
export function ResourceDescription({ resource, className }: { resource: Resource; className: string }) {
  if (!resource.description) return null;
  return <p className={cn("text-muted-foreground", className)}>{resource.description}</p>;
}

/**
 * Whose the resource is: the user's own, or shared by its owner, through the chat or the project it reached the user
 * by where that is how it did. In a list of everyone's it is its owner's name alone. A long line is cut, and shows
 * whole on hover.
 */
function ResourceWhose({ item: { resource, showSharing } }: { item: ResourceListItem }) {
  const owner = ownerOf(resource);
  const through = showSharing ? resource.sharedThrough : undefined;
  const own = showSharing && isOwn(resource);
  const whose = own ? "Yours" : showSharing ? `Shared by ${owner}` : owner;
  return (
    <p
      title={through ? `${whose} through the ${kindWord(through.kind)} ${through.name}` : whose}
      className="truncate">
      {!own && showSharing && "Shared by "}
      <span className="font-medium text-foreground">{own ? "Yours" : owner}</span>
      {through && (
        <>
          {" "}
          through the {kindWord(through.kind)} <ResourceLink resource={through} />
        </>
      )}
    </p>
  );
}

/**
 * What else a list knows of the resource: when it was made, when it last changed where that was another day, and what
 * its files take, each where the list's answer says it.
 */
function ResourceFacts({ resource }: { resource: Resource }) {
  const made = formatDate(resource.createdAt);
  const changed = resource.changedAt === undefined ? made : formatDate(resource.changedAt);
  const facts = [
    `Made ${made}`,
    changed !== made && `changed ${changed}`,
    resource.size !== undefined && formatBytes(resource.size),
  ].filter(Boolean);
  return <p className="truncate">{facts.join(" · ")}</p>;
}

/** Who owns the resource, by their name where the backend says it, or as it names them. */
function ownerOf(resource: Resource): string {
  return resource.ownerName ?? resource.owner;
}

/**
 * Whose the resource is, over what else the list knows of it, beside its owner's disc. Every view shows this as one
 * part, so that an item says the same of its resource wherever the view puts it.
 */
export function ResourceByline({ item }: { item: ResourceListItem }) {
  return (
    <div className="flex min-w-0 items-center gap-3 text-muted-foreground">
      <UserAvatar name={ownerOf(item.resource)} />
      <div className="min-w-0 space-y-0.5">
        <ResourceWhose item={item} /> <ResourceFacts resource={item.resource} />
      </div>
    </div>
  );
}
