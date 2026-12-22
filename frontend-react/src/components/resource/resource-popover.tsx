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

import { useQuery } from "@tanstack/react-query";
import { cn } from "cn";
import { type ReactElement, type ReactNode, useId } from "react";
import { ErrorAlert } from "@/components/feedback/error-alert";
import { PageLink, type PageTarget } from "@/components/layout/page-link";
import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
} from "@/components/ui/popover";
import { UserAvatar } from "@/components/user-avatar";
import type { Reader } from "@/lib/sign-in";
import {
  type NamedVersion,
  publicVersionedResourceQuery,
  type VersionedResource,
  versionedResourceQuery,
  versionListQuery,
} from "./api";
import { type ResourceKindInfo, resourceKinds, resourcePage } from "./kinds";

/** A version of a dataset or a model by its ids, as a workflow names it. */
export interface VersionIds {
  rid: number;
  vno: number;
}

export interface ResourcePopoverProps {
  /** The version that is read, by its ids. */
  version: VersionIds;
  /** What the catalog names it, and the file in it that is read, where one is. */
  named: NamedVersion;
  /** Who opens it, among whose resources it is looked up then: the user's, or, for a guest, the public ones. */
  reader?: Reader;
  /** What opens it: a button that draws the resource, as a chip does. */
  children: ReactElement;
}

/**
 * What a version that something reads says once what draws it is clicked, whatever draws it: what the catalog names
 * it, and what the backend says of the resource, asked only then, with a link to its page at that version. A resource
 * on a graph of resources opens it.
 */
export function ResourcePopover({ version, named, reader = "user", children }: ResourcePopoverProps) {
  const title = useId();
  return (
    <Popover>
      <PopoverTrigger asChild>{children}</PopoverTrigger>
      <PopoverContent aria-labelledby={title}>
        <Details
          version={version}
          named={named}
          reader={reader}
          title={title}
        />
      </PopoverContent>
    </Popover>
  );
}

/**
 * What an opened version says: what the catalog names it, whole, which is there at once, and what the backend says of
 * the resource, once it has answered. How the lookup ends is said in one place, there from the moment it is asked,
 * which a screen reader reads out when it changes: what the resource is, and a link to its page, or why there is none.
 */
function Details({ version, named, reader, title }: Omit<ResourcePopoverProps, "children"> & { title: string }) {
  const { singular, icon: Icon, tone }: ResourceKindInfo = resourceKinds[named.kind];
  const { looking, found, error, line, page } = useLookup(version, named, reader ?? "user");
  return (
    <>
      <PopoverHeader>
        <PopoverTitle
          id={title}
          className="flex items-center gap-1.5">
          <Icon
            aria-hidden
            className={cn("size-4 shrink-0", tone?.text)}
          />
          <span className="min-w-0 wrap-anywhere">{named.name}</span>
        </PopoverTitle>
        <PopoverDescription>
          {singular} · {named.version}
        </PopoverDescription>
      </PopoverHeader>
      <dl className="space-y-1">
        {named.file && <Term name="File">{named.file}</Term>}
        <Term name="Owner">
          <span className="flex items-center gap-1.5">
            <UserAvatar name={named.owner} />
            <span className="min-w-0 wrap-anywhere">{named.owner}</span>
          </span>
        </Term>
        {found?.framework && <Term name="Framework">{found.framework}</Term>}
        {found?.format && <Term name="Format">{found.format}</Term>}
      </dl>
      <div
        role="status"
        className="flex flex-col gap-2.5 empty:hidden">
        {looking ? (
          <Quiet>Looking it up…</Quiet>
        ) : (
          <>
            {found?.description && <p className="wrap-anywhere">{found.description}</p>}
            {line && <Quiet>{line}</Quiet>}
            {page && (
              <Button
                asChild
                variant="outline"
                size="sm"
                className="self-start">
                <PageLink page={page}>Open</PageLink>
              </Button>
            )}
          </>
        )}
      </div>
      <ErrorAlert error={error} />
    </>
  );
}

/** What the backend says of the resource of a version. */
interface Lookup {
  /** Whether it is still being asked. */
  looking: boolean;
  /** The resource, once it is found. */
  found?: VersionedResource;
  /** Why it could not be asked. */
  error?: Error | null;
  /**
   * What to say once it has answered, beside what the resource says of itself: that nothing was found, or that the
   * resource has the version no more.
   */
  line?: string;
  /** The page to open the resource on. */
  page?: PageTarget;
}

/**
 * What the backend says of the resource of a version, asked once it is opened: the resource, as the user may read it
 * or, for a guest, as anyone may, and then its versions, so that its page opens at the version. While either is asked,
 * it is looking; once both have answered, it says what it found, or why there is nothing to open, or that the resource
 * has the version no more, whose page then opens at its newest; or what went wrong.
 */
function useLookup({ rid, vno }: VersionIds, { kind, file }: NamedVersion, reader: Reader): Lookup {
  const { versionPage } = resourceKinds[kind];
  const resource = { kind, id: rid };
  const asUser = useQuery({ ...versionedResourceQuery(resource), enabled: reader === "user" });
  const asGuest = useQuery({ ...publicVersionedResourceQuery(resource), enabled: reader === "guest" });
  const lookup = reader === "guest" ? asGuest : asUser;
  const found = lookup.data ?? undefined;
  const versions = useQuery({ ...versionListQuery(resource, reader), enabled: found !== undefined });
  const looking = lookup.isPending || (found !== undefined && versions.isPending);
  const error = lookup.error ?? versions.error;
  if (looking || error) return { looking, found, error };
  if (!found) return { looking, found, line: "Not found, or you cannot read it." };
  const version = versions.data?.find(each => each.vno === vno);
  if (!version) return { looking, found, line: `It has no version ${vno} any more.`, page: resourcePage(found) };
  return { looking, found, page: versionPage(found.id, version.id, file) };
}

/** One thing an opened version says, by its name, whole: what is long takes more lines. */
function Term({ name, children }: { name: string; children: ReactNode }) {
  return (
    <div className="flex gap-2">
      <dt className="w-20 shrink-0 text-muted-foreground">{name}</dt>
      <dd className="min-w-0 flex-1 wrap-anywhere">{children}</dd>
    </div>
  );
}

/** A line that says where the lookup stands, or what it found of nothing. */
function Quiet({ children }: { children: ReactNode }) {
  return <p className="text-muted-foreground">{children}</p>;
}
