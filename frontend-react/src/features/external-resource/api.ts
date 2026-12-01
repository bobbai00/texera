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

// The calls the app makes about external resources, which the catalog alone keeps (/api/v1/external-resources): one
// of them, its files at its revision, the text of one file, and deleting it. Listing them, sharing them and the chat
// one came from are what every kind shares (components/resource/api.ts). The catalog's words stop here.

import { queryOptions } from "@tanstack/react-query";
import { fromExternalResource, resourceKey } from "@/components/resource/api";
import {
  deleteExternalResource,
  getExternalResource,
  listExternalResourceFiles,
  readExternalResourceFile,
} from "@/components/resource/catalog";
import type { ResourceDeletion } from "@/lib/resource";

/** The key every query about one external resource starts with. */
const keyOf = (id: number) => resourceKey({ kind: "external-resource", id });

/** One external resource, as the signed-in user sees it, with the chat it was made in, if one made it. */
export function externalResourceQuery(id: number) {
  return queryOptions({
    queryKey: keyOf(id),
    queryFn: async ({ signal }) =>
      fromExternalResource((await getExternalResource({ path: { rid: id }, signal, throwOnError: true })).data),
  });
}

/** A file of an external resource at its revision: its path from the resource's root, and its size in bytes. */
export interface ExternalFile {
  path: string;
  size: number;
}

/** The files of an external resource at its revision, and whether the provider gave fewer than the resource has. */
export interface ExternalFiles {
  files: ExternalFile[];
  truncated: boolean;
}

/** The files of an external resource at its revision, all at once, in the order of their paths. */
export function externalFilesQuery(id: number) {
  return queryOptions({
    queryKey: [...keyOf(id), "files"],
    queryFn: async ({ signal }): Promise<ExternalFiles> => {
      const { data } = await listExternalResourceFiles({ path: { rid: id }, signal, throwOnError: true });
      return { files: data.items.map(({ path, size }) => ({ path, size })), truncated: data.truncated };
    },
    // What a revision holds never changes.
    staleTime: Infinity,
  });
}

/** What is read of one file of an external resource: its text, or, where there is none, why not, in the catalog's words. */
export type ExternalFileText = { text: string } | { withheld: string };

/** One file of an external resource at its revision, by its path from the resource's root. */
export function externalFileQuery(id: number, path: string) {
  return queryOptions({
    queryKey: [...keyOf(id), "file", path],
    queryFn: async ({ signal }): Promise<ExternalFileText> => {
      const { data } = await readExternalResourceFile({
        path: { rid: id },
        query: { path },
        signal,
        throwOnError: true,
      });
      return data.text === undefined
        ? { withheld: data.withheld ?? "Its text cannot be read here." }
        : { text: data.text };
    },
    // A file at one revision never changes.
    staleTime: Infinity,
  });
}

/** Deleting an external resource, which only its owner may: Texera forgets it, and it stays where it is kept. */
export const externalResourceDeletion: ResourceDeletion = {
  run: async id => {
    await deleteExternalResource({ path: { rid: id }, throwOnError: true });
  },
  consequence: "Only Texera's record of it is deleted: the repository stays where it is kept.",
};
