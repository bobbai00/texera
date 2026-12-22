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
import { type LucideIcon, PackageIcon, Rows3Icon } from "lucide-react";
import { PageLink } from "@/components/layout/page-link";
import { resultVersionNodeQuery } from "@/components/resource/kept-results";
import { resourceKinds } from "@/components/resource/kinds";
import { ResourcePopover } from "@/components/resource/resource-popover";
import { versionNodeQuery } from "@/components/resource/version-node";
import { formatDate } from "@/lib/format";
import type { ExternalResource, ResultVersionResource, VersionResource } from "@/lib/resource-graph/graph";
import type { Reader } from "@/lib/sign-in";

/** How a capsule looks, whatever it names: as wide and as tall as the layout counts one (`graphSizes.named`). */
const capsuleLook =
  "nopan flex h-11 w-60 items-center gap-2 rounded-full border bg-card pr-4 pl-1.5 text-left shadow-xs outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring";

/** The disc each kind's picture is on, in a tint of the kind's color: written out in full, so the build finds each. */
const discs = {
  dataset: "bg-kind-dataset/15",
  model: "bg-kind-model/15",
  "external-resource": "bg-kind-external-resource/15",
};

export interface ResourceCapsuleProps {
  node: VersionResource | ExternalResource | ResultVersionResource;
  /** Who opens a version, among whose resources it is looked up then: the user's, or, for a guest, the public ones. */
  reader?: Reader;
  /** More classes for the capsule, as the canvas marks one that is selected, or how a version shown changed it. */
  className?: string;
}

/**
 * A resource that has a name of its own, on a graph of resources: a version of a dataset or of a model, a version of a
 * result a workflow keeps, or an external resource at a commit, as a capsule in its kind's color, with its kind's
 * picture, its name, and under it its kind and which version it is, which a long version's name may cut short. A
 * version is named by its ids on the workflow, and the catalog says what they name; until it does, or where the reader
 * may not read it, the capsule says which version of which resource it is. A version opens what the backend says of
 * it, with a link to its page at that version, as a chip of one does; an external resource opens its page.
 */
export function ResourceCapsule({ node, reader = "user", className }: ResourceCapsuleProps) {
  if (node.kind === "version") {
    return (
      <VersionCapsule
        node={node}
        reader={reader}
        className={className}
      />
    );
  }
  if (node.kind === "result-version") {
    return (
      <ResultVersionCapsule
        node={node}
        reader={reader}
        className={className}
      />
    );
  }
  const { singular, icon, tone, page } = resourceKinds["external-resource"];
  const { rid, name, revision } = node.node;
  return (
    <PageLink
      page={page(rid)}
      title={`${name}, at commit ${revision}`}
      className={cn(capsuleLook, tone.border, className)}>
      <Said
        icon={icon}
        disc={cn(discs["external-resource"], tone.text)}
        name={name}
        which={`${singular} · ${revision.slice(0, 7)}`}
      />
    </PageLink>
  );
}

function VersionCapsule({ node, reader, className }: ResourceCapsuleProps & { node: VersionResource; reader: Reader }) {
  const { rid, vno } = node.node;
  const { data: named, isError } = useQuery(versionNodeQuery({ rid, vno }, reader));
  if (!named) {
    return (
      <span
        title={`Version ${vno} of resource ${rid}`}
        className={cn(capsuleLook, "border-dashed hover:bg-card", className)}>
        <Said
          icon={PackageIcon}
          disc="bg-muted text-muted-foreground"
          name={isError ? "A version you may not read" : `Version ${vno}`}
          which={`Resource ${rid} · version ${vno}`}
        />
      </span>
    );
  }
  const { singular, icon, tone } = resourceKinds[named.kind];
  return (
    <ResourcePopover
      version={{ rid, vno }}
      named={named}
      reader={reader}>
      <button
        type="button"
        title={`${named.name} · ${named.version}`}
        className={cn(capsuleLook, tone?.border, className)}>
        <Said
          icon={icon}
          disc={cn(discs[named.kind], tone?.text)}
          name={named.name}
          which={`${singular} · ${named.version}`}
        />
      </button>
    </ResourcePopover>
  );
}

/**
 * A version of a result a workflow keeps, in the color of a kept result, as the catalog names it to the user: no result
 * is public, so a guest is told only which version of which result it is.
 */
function ResultVersionCapsule({
  node,
  reader,
  className,
}: ResourceCapsuleProps & { node: ResultVersionResource; reader: Reader }) {
  const { rid, vno } = node.node;
  const { data: named, isError } = useQuery({ ...resultVersionNodeQuery({ rid, vno }), enabled: reader === "user" });
  if (!named) {
    return (
      <span
        title={`Version ${vno} of result ${rid}`}
        className={cn(capsuleLook, "border-dashed hover:bg-card", className)}>
        <Said
          icon={Rows3Icon}
          disc="bg-muted text-muted-foreground"
          name={isError || reader === "guest" ? "A result you may not read" : `Version ${vno}`}
          which={`Result ${rid} · version ${vno}`}
        />
      </span>
    );
  }
  return (
    <span
      title={`${named.name} · ${named.version}, kept ${formatDate(named.createdAt)} · owned by ${named.owner}`}
      className={cn(capsuleLook, "border-primary hover:bg-card", className)}>
      <Said
        icon={Rows3Icon}
        disc="bg-primary/10 text-primary"
        name={named.name}
        which={`Kept result · ${named.version}`}
      />
    </span>
  );
}

/** What a capsule says: its kind's picture on its disc, its name, and its kind and which version it is. */
function Said({ icon: Icon, disc, name, which }: { icon: LucideIcon; disc: string; name: string; which: string }) {
  return (
    <>
      <span className={cn("flex size-8 shrink-0 items-center justify-center rounded-full", disc)}>
        <Icon
          aria-hidden
          className="size-4"
        />
      </span>
      <span className="flex min-w-0 flex-col">
        <span className="truncate text-sm leading-5 font-medium">{name}</span>
        <span className="truncate text-xs text-muted-foreground">{which}</span>
      </span>
    </>
  );
}
