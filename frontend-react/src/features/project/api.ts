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

// A project: a place for one piece of work that several people share. Whoever it is shared with reaches everything in
// it, at their access to the project, up to edit. It is a resource and nothing more, kept by the catalog alone: it is
// shared by its own access list, as every kind is (components/resource/api.ts), and what is in it is listed by the
// project filter of the catalog's search.

import { queryOptions } from "@tanstack/react-query";
import { fromCatalogResource, isAppKind, resourceKey } from "@/components/resource/api";
import {
  type CatalogResource,
  createProject as createCatalogProject,
  deleteResource,
  getResourceOfKind,
  searchCatalog,
  updateResource,
} from "@/components/resource/catalog";
import type { Resource, ResourceDeletion } from "@/lib/resource";

/** A project of a catalog's answer, as the app's own. */
function fromProject(project: CatalogResource): Resource & { kind: "project" } {
  return { ...fromCatalogResource({ ...project, kind: "project" }), kind: "project" };
}

/** Makes a project, which the user owns and shares with no one yet. */
export async function createProject(project: { name: string; description: string }): Promise<Resource> {
  const { data } = await createCatalogProject({
    body: { name: project.name, ...(project.description && { description: project.description }) },
    throwOnError: true,
  });
  return fromProject(data);
}

/** Deleting a project, which only its owner may: what is in it stays with the people who own it. */
export const projectDeletion: ResourceDeletion = {
  run: async id => {
    await deleteResource({ path: { kind: "projects", rid: id }, throwOnError: true });
  },
  consequence:
    "Nothing in it is deleted: each resource stays with its owner, in no project, and is no longer shared through it.",
};

/** Gives a project another name and description. Whoever may edit it may. */
export async function updateProject(id: number, details: { name: string; description: string }): Promise<void> {
  await updateResource({ path: { kind: "projects", rid: id }, body: details, throwOnError: true });
}

/** A project, as the signed-in user sees it. What it holds nests under it in the cache. */
export function projectQuery(id: number) {
  return queryOptions({
    queryKey: resourceKey({ kind: "project", id }),
    queryFn: async ({ signal }) => {
      const { data } = await getResourceOfKind({ path: { kind: "projects", rid: id }, signal, throwOnError: true });
      return fromProject(data);
    },
  });
}

/** The most resources the catalog answers at a time. */
const catalogPageSize = 200;

/**
 * Everything in a project that the user reaches, of every kind the app has, newest first: what anyone made while they
 * worked in it, what a chat in it made, and what its owners moved into it.
 */
export function projectContentsQuery(id: number) {
  return queryOptions({
    queryKey: [...resourceKey({ kind: "project", id }), "contents"],
    queryFn: async ({ signal }): Promise<Resource[]> => {
      const resources: Resource[] = [];
      let cursor: string | undefined;
      do {
        const { data } = await searchCatalog({
          query: { project: id, limit: catalogPageSize, cursor },
          signal,
          throwOnError: true,
        });
        for (const resource of data.items) {
          const { kind } = resource;
          if (isAppKind(kind)) resources.push(fromCatalogResource({ ...resource, kind }));
        }
        // It reads no further than a page that brings nothing, whatever the catalog says of more.
        cursor = data.items.length > 0 ? data.nextCursor : undefined;
      } while (cursor !== undefined);
      return resources.toSorted((a, b) => b.createdAt - a.createdAt);
    },
  });
}
