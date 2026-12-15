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

import { useMutation, useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { FolderOpenIcon } from "lucide-react";
import { EmptyState } from "@/components/feedback/empty-state";
import { ErrorAlert } from "@/components/feedback/error-alert";
import { FilePreview } from "@/components/files/file-preview";
import { FileTree } from "@/components/files/file-tree";
import { filePath, filesInOrder, firstFileOf, pathFrom, type ResourceFile } from "@/components/files/files";
import { Page } from "@/components/layout/page";
import { Section } from "@/components/layout/section";
import { can, type ResourceDeletion } from "@/lib/resource";
import { type VersionedResource, versionedResourceQuery, versionListQuery } from "./api";
import { LineageButton } from "./lineage-button";
import { NewVersionDialog } from "./new-version-dialog";
import { ResourceActions } from "./resource-actions";
import { ResourcePageHeader } from "./resource-page-header";
import {
  downloadVersionFile,
  filePreviewQuery,
  fileTreeQuery,
  type VersionedRef,
  type VersionedSearch,
} from "./version-files";
import { VersionSelect } from "./version-select";

export interface VersionedResourcePageProps extends VersionedRef {
  /** The version to show, which the route picks: the one in the address, or else the newest. None without versions. */
  versionId?: number;
  /** The file to show what is in, by its path in the version, as the address names it. */
  file?: string;
  /** How a resource of the kind is deleted, which only its owner may. */
  deletion: ResourceDeletion;
  /**
   * Shows another version, or another file, by what the address says: what is not given stays as the address has it,
   * so a file is shown in the version the address names, or in the newest, whichever that is then.
   */
  onShow: (search: VersionedSearch) => void;
  /** Leaves the page, once the resource is deleted. */
  onDeleted: () => void | Promise<void>;
}

/**
 * The page of a dataset or of a model, the same for both: the files of one of its versions, with what is in the one
 * chosen, and for those who may change it, sharing and new versions. A model also says what it was made with and how
 * it is saved, where its owner said.
 */
export function VersionedResourcePage({
  kind,
  id,
  versionId,
  file,
  deletion,
  onShow,
  onDeleted,
}: VersionedResourcePageProps) {
  const { data: resource } = useSuspenseQuery(versionedResourceQuery({ kind, id }));
  const { data: versions } = useSuspenseQuery(versionListQuery({ kind, id }));
  const mayEdit = can(resource, "edit");

  // Another version shows the same file, where it has one.
  const showVersion = (version: number) => onShow({ version, file });

  return (
    <Page>
      <ResourcePageHeader
        resource={resource}
        details={madeWith(resource)}
        actions={
          <>
            <LineageButton
              kind={kind}
              id={id}
            />
            <ResourceActions
              resource={resource}
              deletion={deletion}
              onDeleted={onDeleted}
            />
          </>
        }
      />
      <Section
        title="Files"
        actions={
          <>
            {versionId !== undefined && (
              <VersionSelect
                versions={versions}
                selectedId={versionId}
                onSelect={showVersion}
              />
            )}
            {mayEdit && (
              <NewVersionDialog
                resource={resource}
                onVersionCreated={showVersion}
              />
            )}
          </>
        }>
        {versionId === undefined ? (
          <EmptyState
            icon={FolderOpenIcon}
            title="No versions yet"
            description={mayEdit ? "Add files to make the first version." : undefined}
          />
        ) : (
          <VersionFiles
            resource={{ kind, id }}
            versionId={versionId}
            file={file}
            onFile={path => onShow({ file: path })}
          />
        )}
      </Section>
    </Page>
  );
}

/** What a model was made with and how it is saved, as far as its owner said: nothing for a dataset. */
function madeWith({ framework, format }: VersionedResource): string | undefined {
  const facts = [framework && `Framework: ${framework}`, format && `Format: ${format}`].filter(Boolean);
  return facts.length > 0 ? facts.join(" · ") : undefined;
}

/**
 * The files of a version, and what is in the one chosen: the one the address names, or else the version's README,
 * or its first file. A file's own button downloads it.
 */
function VersionFiles({
  resource,
  versionId,
  file,
  onFile,
}: {
  resource: VersionedRef;
  versionId: number;
  file?: string;
  onFile: (path: string) => void;
}) {
  const { data: nodes } = useSuspenseQuery(fileTreeQuery(resource, versionId));
  const download = useMutation({ mutationFn: (chosen: ResourceFile) => downloadVersionFile(resource.kind, chosen) });

  if (nodes.length === 0) return <EmptyState title="This version has no files" />;
  // Every path in a version starts with the version's own folder, which the address leaves out.
  const root = nodes[0].parentDir;
  const shown = filesInOrder(nodes).find(each => pathFrom(root, each) === file) ?? firstFileOf(nodes);
  return (
    <div className="@container space-y-3">
      <ErrorAlert error={download.error} />
      <div className="flex flex-col gap-4 @3xl:flex-row @3xl:items-start">
        {/* The rows' own padding goes outside the section's, so their icons start under its title. */}
        <FileTree
          aria-label="Files"
          nodes={nodes}
          chosen={shown && filePath(shown)}
          onChoose={chosen => onFile(pathFrom(root, chosen))}
          onDownload={download.mutate}
          className="-mx-2 @3xl:w-72 @3xl:shrink-0"
        />
        {shown && (
          <VersionFilePreview
            resource={resource}
            file={shown}
            onDownload={() => download.mutate(shown)}
          />
        )}
      </div>
    </div>
  );
}

/** What is in a file of a version, read from the link the File Service gives to it. */
function VersionFilePreview({
  resource,
  file,
  onDownload,
}: {
  resource: VersionedRef;
  file: ResourceFile;
  onDownload: () => void;
}) {
  const { data: preview, error } = useQuery(filePreviewQuery(resource, file));
  return (
    <FilePreview
      file={file}
      preview={preview}
      error={error}
      onDownload={onDownload}
    />
  );
}
