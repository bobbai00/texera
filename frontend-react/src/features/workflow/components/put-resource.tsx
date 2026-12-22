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

import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { ArrowLeftIcon, PlusIcon } from "lucide-react";
import { useState } from "react";
import { EmptyState } from "@/components/feedback/empty-state";
import { ErrorAlert } from "@/components/feedback/error-alert";
import { resourceListQuery, versionListQuery } from "@/components/resource/api";
import { resourceKinds } from "@/components/resource/kinds";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { formatDate } from "@/lib/format";
import type { Resource } from "@/lib/resource";
import type { ExternalResourceNode, ResultVersionNode, VersionNode } from "@/lib/workflow/model";
import { KeptResults } from "./put-result";

/**
 * What is put on a workflow: a version of a dataset or of a model, or a version of a result a workflow keeps, by its
 * ids, or an external resource at a commit.
 */
export type PutChoice =
  | ({ kind: "version" } & Pick<VersionNode, "rid" | "vno">)
  | ({ kind: "result-version" } & Pick<ResultVersionNode, "rid" | "vno">)
  | ({ kind: "external-resource" } & Pick<ExternalResourceNode, "rid" | "name" | "revision">);

/**
 * The kinds of resource whose lists a resource is put on a workflow from: a version of a dataset or of a model, an
 * external resource, and the workflows whose kept results a version of one is chosen from.
 */
const kinds = ["dataset", "model", "external-resource", "workflow"] as const;
type PutKind = (typeof kinds)[number];

/** What each list is called in its tab: a workflow is opened for the results it keeps. */
const tabNames: Record<PutKind, string> = {
  dataset: resourceKinds.dataset.plural,
  model: resourceKinds.model.plural,
  "external-resource": resourceKinds["external-resource"].plural,
  workflow: "Results",
};

export interface PutResourceProps {
  /** Puts the resource chosen on the workflow. */
  onPut: (resource: PutChoice) => void;
}

/**
 * The button that puts a resource on a workflow, and the dialog it opens: the user's datasets, models and external
 * resources, and the results of their workflows, each in a tab, those they own and those shared with them. A dataset or
 * a model opens its versions, newest first, to choose one; an external resource is put on at the commit it is pinned
 * at; a workflow opens the results it keeps, each with its versions.
 */
export function PutResource({ onPut }: PutResourceProps) {
  const [open, setOpen] = useState(false);

  function put(resource: PutChoice) {
    onPut(resource);
    setOpen(false);
  }

  return (
    <Dialog
      open={open}
      onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="Put a resource on this workflow"
          title="Put a resource on this workflow">
          <PlusIcon />
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Put a resource on this workflow</DialogTitle>
          <DialogDescription>
            A version of a dataset, a model or a result a workflow keeps, or an external resource at its commit.
          </DialogDescription>
        </DialogHeader>
        <Tabs defaultValue="dataset">
          <TabsList>
            {kinds.map(kind => (
              <TabsTrigger
                key={kind}
                value={kind}>
                {tabNames[kind]}
              </TabsTrigger>
            ))}
          </TabsList>
          {kinds.map(kind => (
            <TabsContent
              key={kind}
              value={kind}>
              <Chooser
                kind={kind}
                onPut={put}
              />
            </TabsContent>
          ))}
        </Tabs>
      </DialogContent>
    </Dialog>
  );
}

/** The resources of one kind to choose from, found by their words, and the versions of the one opened. */
function Chooser({ kind, onPut }: { kind: PutKind; onPut: (resource: PutChoice) => void }) {
  const [keywords, setKeywords] = useState("");
  const [opened, setOpened] = useState<Resource>();
  const listed = useInfiniteQuery(resourceListQuery({ kind, keywords: keywords.trim() }));
  const { plural, singular, icon: Icon } = resourceKinds[kind];

  if (opened && kind === "workflow") {
    return (
      <KeptResults
        workflow={opened}
        onBack={() => setOpened(undefined)}
        onPut={choice => onPut({ kind: "result-version", ...choice })}
      />
    );
  }
  if (opened && (kind === "dataset" || kind === "model")) {
    return (
      <Versions
        kind={kind}
        resource={opened}
        onBack={() => setOpened(undefined)}
        onPut={onPut}
      />
    );
  }
  const resources = listed.data?.pages.flatMap(page => page.resources) ?? [];
  return (
    <div className="space-y-3">
      <Input
        type="search"
        aria-label={`Search ${plural.toLowerCase()}`}
        placeholder="Search by name or description"
        value={keywords}
        onChange={event => setKeywords(event.target.value)}
      />
      <ErrorAlert error={listed.error} />
      {listed.isPending ? (
        <Skeleton className="h-24" />
      ) : resources.length === 0 ? (
        <EmptyState
          icon={Icon}
          title={`No ${plural.toLowerCase()} found`}
          description={
            kind === "workflow"
              ? "The results a workflow you own or that is shared with you keeps are put on a workflow."
              : `A ${singular.toLowerCase()} you own or that is shared with you is put on a workflow.`
          }
        />
      ) : (
        <ul
          aria-label={plural}
          className="max-h-80 space-y-1 overflow-y-auto">
          {resources.map(each => (
            <li key={each.id}>
              <button
                type="button"
                className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-muted/60"
                onClick={() =>
                  "revision" in each
                    ? onPut({ kind: "external-resource", rid: each.id, name: each.name, revision: each.revision })
                    : setOpened(each)
                }>
                <Icon className="size-4 shrink-0 text-muted-foreground" />
                <span className="truncate">{each.name}</span>
                <span className="ml-auto shrink-0 truncate text-muted-foreground">
                  {"revision" in each ? each.revision.slice(0, 7) : (each.ownerName ?? each.owner)}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {listed.hasNextPage && (
        <Button
          variant="outline"
          size="sm"
          disabled={listed.isFetchingNextPage}
          onClick={() => void listed.fetchNextPage()}>
          Show more
        </Button>
      )}
    </div>
  );
}

/** A dataset's or a model's versions, newest first: choosing one puts it on the workflow. */
function Versions({
  kind,
  resource,
  onBack,
  onPut,
}: {
  kind: "dataset" | "model";
  resource: Resource;
  onBack: () => void;
  onPut: (resource: PutChoice) => void;
}) {
  const versions = useQuery(versionListQuery({ kind, id: resource.id }));
  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2">
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={`Back to the ${resourceKinds[kind].plural.toLowerCase()}`}
          onClick={onBack}>
          <ArrowLeftIcon />
        </Button>
        <h3 className="truncate text-sm font-medium">{resource.name}</h3>
      </div>
      <ErrorAlert error={versions.error} />
      {versions.isPending ? (
        <Skeleton className="h-24" />
      ) : versions.data?.length === 0 ? (
        <EmptyState
          icon={resourceKinds[kind].icon}
          title="No versions yet"
          description="A version is what is put on a workflow: make one of its files first."
        />
      ) : (
        <ul
          aria-label="Versions"
          className="max-h-80 space-y-1 overflow-y-auto">
          {versions.data?.map(version => (
            <li key={version.id}>
              <button
                type="button"
                className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-muted/60"
                onClick={() => onPut({ kind: "version", rid: resource.id, vno: version.vno })}>
                <span className="truncate">{version.name}</span>
                <span className="ml-auto shrink-0 text-muted-foreground">{formatDate(version.createdAt)}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
