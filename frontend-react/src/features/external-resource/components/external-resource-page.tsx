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

import { useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { ExternalLinkIcon, FolderOpenIcon } from "lucide-react";
import { lazy, type ReactNode, Suspense, useMemo } from "react";
import { EmptyState } from "@/components/feedback/empty-state";
import { ErrorAlert } from "@/components/feedback/error-alert";
import { FilePreview } from "@/components/files/file-preview";
import { FileTree } from "@/components/files/file-tree";
import { filePath, filesInOrder, pathFrom, readmeOf, type ResourceFile, treeOf } from "@/components/files/files";
import { type FilePreview as Preview, sourcePreview } from "@/components/files/preview";
import { Page, PagePending } from "@/components/layout/page";
import { Section } from "@/components/layout/section";
import type { ExternalResource } from "@/components/resource/api";
import { LineageButton } from "@/components/resource/lineage-button";
import { ResourceActions } from "@/components/resource/resource-actions";
import { ResourcePageHeader } from "@/components/resource/resource-page-header";
import { externalFileQuery, externalFilesQuery, externalResourceDeletion, externalResourceQuery } from "../api";

// The README is drawn with what draws Markdown, which is loaded when the first is shown.
const MarkdownView = lazy(() =>
  import("@/components/files/markdown-view").then(module => ({ default: module.MarkdownView }))
);

export interface ExternalResourcePageProps {
  resourceId: number;
  /** The file to show what is in, by its path from the resource's root, as the address names it. */
  file?: string;
  /** A name the file defines, such as a function, which the file's text opens at, as the address names it. */
  symbol?: string;
  /** Shows a file, by its path, which the address then names. */
  onFile: (path: string) => void;
  /** Leaves the page, once the resource is deleted. */
  onDeleted: () => void | Promise<void>;
}

/** The names of the places an external resource is kept, by the catalog's word for each. */
const providers: Record<string, string> = { github: "GitHub" };

/**
 * An external resource's page: what it is and who has it, where it is kept, at the revision Texera refers to it at,
 * its files, with what is in the one the address names, and its README. What is read of it is read at that revision,
 * whatever has happened to it since.
 */
export function ExternalResourcePage({ resourceId, file, symbol, onFile, onDeleted }: ExternalResourcePageProps) {
  const { data: resource } = useSuspenseQuery(externalResourceQuery(resourceId));
  const { data: listed } = useSuspenseQuery(externalFilesQuery(resourceId));
  const nodes = useMemo(() => treeOf(listed.files), [listed.files]);
  const readme = readmeOf(nodes);
  // A path that names no file of the resource shows none.
  const chosen = filesInOrder(nodes).find(each => pathFrom("", each) === file);

  return (
    <Page>
      <ResourcePageHeader
        resource={resource}
        actions={
          <>
            <LineageButton
              kind="external-resource"
              id={resource.id}
            />
            <ResourceActions
              resource={resource}
              deletion={externalResourceDeletion}
              onDeleted={onDeleted}
            />
          </>
        }
      />
      <Section title="Where it is from">
        <Origin resource={resource} />
      </Section>
      <Section title="Files">
        {nodes.length === 0 ? (
          <EmptyState
            icon={FolderOpenIcon}
            title="It has no files at this revision"
          />
        ) : (
          <div className="@container space-y-3">
            {listed.truncated && (
              <p className="text-sm text-muted-foreground">
                It has more files than {providers[resource.provider] ?? resource.provider} lists at once: some are not
                shown.
              </p>
            )}
            <div className="flex flex-col gap-4 @3xl:flex-row @3xl:items-start">
              {/* The rows' own padding goes outside the section's, so their icons start under its title. */}
              <FileTree
                aria-label="Files"
                nodes={nodes}
                chosen={chosen && filePath(chosen)}
                onChoose={each => onFile(pathFrom("", each))}
                className="-mx-2 max-h-160 overflow-y-auto @3xl:w-72 @3xl:shrink-0"
              />
              {chosen ? (
                <ExternalFilePreview
                  resourceId={resourceId}
                  file={chosen}
                  symbol={symbol}
                />
              ) : (
                <div className="min-w-0 flex-1">
                  <EmptyState
                    title={file === undefined ? "Choose a file to read it" : `It has no file ${file}`}
                    description="Each file is read at the revision Texera refers to."
                  />
                </div>
              )}
            </div>
          </div>
        )}
      </Section>
      {readme && (
        <Section title={readme.name}>
          <Readme
            resourceId={resourceId}
            file={readme}
          />
        </Section>
      )}
    </Page>
  );
}

/**
 * Where an external resource is kept, and at what: the provider, its address at the revision Texera refers to, which
 * opens it there in a tab of its own, the revision, shortened, and the branch or tag it was the head of when it was
 * added.
 */
function Origin({ resource }: { resource: ExternalResource }) {
  const { provider, url, revision, ref, fileCount } = resource;
  return (
    <dl className="space-y-1.5 text-sm">
      <Fact name="Kept on">{providers[provider] ?? provider}</Fact>
      <Fact name="Address">
        <a
          href={`${url}/tree/${revision}`}
          target="_blank"
          rel="noreferrer"
          title={`${url} at ${revision}`}
          className="inline-flex max-w-full items-center gap-1 font-medium underline underline-offset-2 hover:text-primary">
          <span className="truncate">{url.replace(/^https?:\/\//, "")}</span>
          <ExternalLinkIcon
            aria-hidden
            className="size-3.5 shrink-0"
          />
        </a>
      </Fact>
      <Fact name="Commit">
        <span
          title={revision}
          className="font-mono">
          {revision.slice(0, 7)}
        </span>
        {ref && <span className="text-muted-foreground"> · the head of {ref} when it was added</span>}
      </Fact>
      <Fact name="Files">{fileCount.toLocaleString("en-US")}</Fact>
    </dl>
  );
}

/** One thing said of where a resource is from, by its name. */
function Fact({ name, children }: { name: string; children: ReactNode }) {
  return (
    <div className="flex gap-3">
      <dt className="w-20 shrink-0 text-muted-foreground">{name}</dt>
      <dd className="min-w-0 flex-1 wrap-anywhere">{children}</dd>
    </div>
  );
}

/** What a file read from an external resource shows: its text as code, or as Markdown, or why there is none. */
function previewOf(name: string, read: { text: string } | { withheld: string }): Preview {
  return "text" in read ? sourcePreview(name, read.text) : { kind: "withheld", reason: read.withheld };
}

/** What is in a file of an external resource, read at the resource's revision. */
function ExternalFilePreview({
  resourceId,
  file,
  symbol,
}: {
  resourceId: number;
  file: ResourceFile;
  symbol?: string;
}) {
  const { data: read, error } = useQuery(externalFileQuery(resourceId, pathFrom("", file)));
  return (
    <FilePreview
      file={file}
      preview={read && previewOf(file.name, read)}
      error={error}
      focus={symbol}
    />
  );
}

/** The README at the resource's root, formatted, as its page on GitHub shows it. */
function Readme({ resourceId, file }: { resourceId: number; file: ResourceFile }) {
  const { data: read, error } = useQuery(externalFileQuery(resourceId, pathFrom("", file)));
  if (error) return <ErrorAlert error={error} />;
  if (!read) return <PagePending />;
  if (!("text" in read)) return <p className="text-sm text-muted-foreground">{read.withheld}</p>;
  return (
    <Suspense fallback={<PagePending />}>
      <MarkdownView
        label={`Text of ${file.name}`}
        text={read.text}
        // The section keeps room around it.
        padded={false}
      />
    </Suspense>
  );
}
