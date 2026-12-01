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

// The files of the versions of datasets and models, which the File Service keeps alike, by the same routes under each
// kind's own path (/dataset/..., /model/..., ResourceUploadService.scala): the files of a version, what is in one,
// downloading one, and uploading files to make a new version. Only the words the service uses for each kind differ,
// in its answers and its uploads, and they stop here.

import { type QueryClient, queryOptions } from "@tanstack/react-query";
import { type FileNode, filePath, type ResourceFile } from "@/components/files/files";
import { readPreview } from "@/components/files/preview";
import type { Settings } from "@/components/settings/api";
import { api } from "@/lib/api-client";
import { downloadFile } from "@/lib/download";
import type { Resource, ResourceVersion } from "@/lib/resource";
import {
  fromVersionAnswer,
  resourceKey,
  type VersionAnswer,
  type VersionedKind,
  versionedResourceQuery,
  versionListQuery,
} from "./api";

/** A dataset or a model, by its kind and its id. */
export interface VersionedRef {
  kind: VersionedKind;
  id: number;
}

/** What the File Service calls a kind's resource and its version in an upload's address and in a new version. */
const words = {
  dataset: { name: "datasetName", version: "datasetVersion" },
  model: { name: "modelName", version: "modelVersion" },
} as const satisfies Record<VersionedKind, { name: string; version: string }>;

/** What the address of a dataset's or a model's page says: the version to show, by its id, and a file of it. */
export interface VersionedSearch {
  /** The id of the version to show. Without it, the page shows the newest. */
  version?: number;
  /** The path in the version of the file whose content to show. Without it, the page shows the README, or the first. */
  file?: string;
}

/** What an address says of a version and a file, as a page of a dataset or of a model reads it: what is not one, none. */
export function versionedSearch({ version, file }: Record<string, unknown>): VersionedSearch {
  return {
    version: typeof version === "number" ? version : undefined,
    file: typeof file === "string" && file !== "" ? file : undefined,
  };
}

/**
 * What the page of a dataset or of a model loads before it shows: the resource, its versions, and the files of the
 * version it shows, the one the address names, or else the newest, which the list of versions starts with, also when
 * the address names a version that the resource does not have. It gives that version's id: none without versions.
 */
export async function loadVersionedPage(
  queryClient: QueryClient,
  resource: VersionedRef,
  version: number | undefined
): Promise<{ versionId?: number }> {
  const [, versions] = await Promise.all([
    queryClient.ensureQueryData(versionedResourceQuery(resource)),
    queryClient.ensureQueryData(versionListQuery(resource)),
  ]);
  const versionId = versions.find(({ id }) => id === version)?.id ?? versions.at(0)?.id;
  if (versionId !== undefined) await queryClient.ensureQueryData(fileTreeQuery(resource, versionId));
  return { versionId };
}

/** The files and folders at the top of a version. */
export function fileTreeQuery(resource: VersionedRef, versionId: number) {
  const { kind, id } = resource;
  return queryOptions({
    queryKey: [...resourceKey(resource), "versions", versionId, "files"],
    queryFn: async () =>
      (await api<{ fileNodes: FileNode[] }>(`/${kind}/${id}/version/${versionId}/rootFileNodes`)).fileNodes,
  });
}

const mebibyte = 1024 * 1024;

/** The largest file a kind takes, in bytes, by the settings. An admin sets it: a new install takes 20 MiB, 2 GiB of a model. */
export function maxFileSize(kind: VersionedKind, settings: Settings): number {
  return Number(settings[`${kind}_single_file_upload_max_size_mib`]) * mebibyte;
}

/** Files go up in parts of 50 MiB, as the Angular app sends them. */
const partSize = 50 * mebibyte;

/**
 * Uploads a file to a dataset or a model, where it waits for the next version: start a multipart upload, send the
 * parts the server asks for, one after another, and finish. When a part or the finish fails, or the signal aborts the
 * upload, the upload is cancelled. The server finds the resource by its owner and name, not by its id.
 */
export async function uploadFile(
  { kind, name, owner: ownerEmail }: Pick<Resource, "name" | "owner"> & { kind: VersionedKind },
  file: File,
  signal?: AbortSignal
): Promise<void> {
  // The server decodes filePath twice (as a query parameter, then with URLDecoder), so it is encoded twice:
  // once here, once by api(). Encoded only once, a name with "+" or "%" would be read as another name.
  const upload = { ownerEmail, [words[kind].name]: name, filePath: encodeURIComponent(file.name) };
  const endUpload = (type: "finish" | "abort") =>
    api(`/${kind}/multipart-upload`, {
      method: "POST",
      query: { type, ...upload },
      json: {},
      responseType: "void",
      // The abort is sent even after the signal has fired: it is what frees the upload on the server.
      signal: type === "finish" ? signal : undefined,
    });

  // Always a new upload: the server would otherwise resume an unfinished one of the same name and size, and keep
  // the bytes it already has.
  const { missingParts } = await api<{ missingParts: number[] }>(`/${kind}/multipart-upload`, {
    method: "POST",
    query: { type: "init", ...upload, fileSizeBytes: file.size, partSizeBytes: partSize, restart: true },
    json: {},
    signal,
  });
  try {
    for (const partNumber of missingParts) {
      await api(`/${kind}/multipart-upload/part`, {
        method: "POST",
        query: { ...upload, partNumber },
        body: file.slice((partNumber - 1) * partSize, partNumber * partSize),
        responseType: "void",
        signal,
      });
    }
    await endUpload("finish");
  } catch (error) {
    // Free what the server holds for the upload. Its failure, if any, matters less than the one being reported.
    await endUpload("abort").catch(() => {});
    throw error;
  }
}

/** Makes a version of every file uploaded since the last one. The server names it "v<n> - <description>". */
export async function createVersion({ kind, id }: VersionedRef, description: string): Promise<ResourceVersion> {
  const made = await api<Record<string, VersionAnswer>>(`/${kind}/${id}/version/create`, {
    method: "POST",
    body: description,
  });
  return fromVersionAnswer(made[words[kind].version]);
}

/** A link to a file of a version on the storage server, which the File Service signs: it grants access for a while. */
async function fileLink(kind: VersionedKind, file: ResourceFile): Promise<string> {
  // Encoded twice, as for uploads: the server decodes this path twice too.
  const { presignedUrl } = await api<{ presignedUrl: string }>(`/${kind}/presign-download`, {
    query: { filePath: encodeURIComponent(filePath(file)) },
  });
  return presignedUrl;
}

/** Downloads a file of a version: the server gives a link to it on the storage server, and the file is saved. */
export async function downloadVersionFile(kind: VersionedKind, file: ResourceFile): Promise<void> {
  await downloadFile(await fileLink(kind, file), file.name);
}

/** How long a link that LakeFS signs is used for: less than the 15 minutes it lasts. */
const linkUseMs = 10 * 60_000;

/**
 * What is shown of a file of a version (preview.ts). Images, videos and sound are shown from the file's link, so the
 * preview is asked for again, with a new link, before the link runs out.
 */
export function filePreviewQuery(resource: VersionedRef, file: ResourceFile) {
  return queryOptions({
    queryKey: [...resourceKey(resource), "preview", filePath(file)],
    queryFn: async () => readPreview({ name: file.name, size: file.size, url: await fileLink(resource.kind, file) }),
    staleTime: linkUseMs,
    gcTime: linkUseMs,
    retry: false,
  });
}
