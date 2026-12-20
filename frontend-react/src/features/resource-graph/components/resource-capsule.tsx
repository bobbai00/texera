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
import type { LucideIcon } from "lucide-react";
import { PageLink } from "@/components/layout/page-link";
import { resourceKinds } from "@/components/resource/kinds";
import { ResourcePopover } from "@/components/resource/resource-chip";
import type { ExternalNode, VersionNode } from "@/lib/resource-graph/graph";
import { resourcePath } from "@/lib/resource-path";
import type { Reader } from "@/lib/session";

/** How a capsule looks, whatever it names: as wide and as tall as the layout counts one (`graphSizes.named`). */
const capsuleLook =
  "nodrag nopan flex h-11 w-60 items-center gap-2 rounded-full border bg-card pr-4 pl-1.5 text-left shadow-xs outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring";

/** The disc each kind's picture is on, in a tint of the kind's color: written out in full, so the build finds each. */
const discs: Record<(VersionNode | ExternalNode)["kind"], string> = {
  dataset: "bg-kind-dataset/15",
  model: "bg-kind-model/15",
  "external-resource": "bg-kind-external-resource/15",
};

export interface ResourceCapsuleProps {
  node: VersionNode | ExternalNode;
  /** Who opens a version, among whose resources it is looked up then: the user's, or, for a guest, the public ones. */
  reader?: Reader;
}

/**
 * A resource that has a name of its own, on a graph of resources: a version of a dataset or of a model, or an
 * external resource at a commit, as a capsule in its kind's color, with its kind's picture, its name, and under it
 * its kind and which version it is, which a long version's name may cut short. A version opens what the backend says of it, with a link to its page at that
 * version, as a chip of one does; an external resource opens its page.
 */
export function ResourceCapsule({ node, reader = "user" }: ResourceCapsuleProps) {
  if (node.kind === "external-resource") {
    const { singular, icon, tone, page } = resourceKinds["external-resource"];
    return (
      <PageLink
        page={page(node.rid)}
        title={`${node.name}, at commit ${node.revision}`}
        className={cn(capsuleLook, tone.border)}>
        <Said
          icon={icon}
          disc={cn(discs[node.kind], tone.text)}
          name={node.name}
          which={`${singular} · ${node.revision.slice(0, 7)}`}
        />
      </PageLink>
    );
  }
  const { singular, icon, tone } = resourceKinds[node.kind];
  return (
    <ResourcePopover
      path={node.path}
      reader={reader}>
      <button
        type="button"
        title={resourcePath(node.path)}
        className={cn(capsuleLook, tone?.border)}>
        <Said
          icon={icon}
          disc={cn(discs[node.kind], tone?.text)}
          name={node.path.name}
          which={`${singular} · ${node.path.version}`}
        />
      </button>
    </ResourcePopover>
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
