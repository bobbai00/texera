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

// A session: a graph of resources that people and agents work on together, where each operation leads from what it
// reads to what it makes (design/session.md). It is a resource, kept by the catalog, which makes it with its draft:
// for now the workflow document with the session's own id, which the session's room fills and saves, and which the
// Dashboard Service opens, saves, executes and deletes as it does a workflow's. It is shared by its own access list,
// as every kind is (components/resource/api.ts).

import { queryOptions } from "@tanstack/react-query";
import { fromCatalogResource, resourceKey } from "@/components/resource/api";
import {
  type CatalogResource,
  createSession as createCatalogSession,
  getResourceOfKind,
  updateResource,
} from "@/components/resource/catalog";
import { api } from "@/lib/api-client";
import type { Resource, ResourceDeletion } from "@/lib/resource";

/** A session of a catalog's answer, as the app's own. */
function fromSession(session: CatalogResource): Resource & { kind: "session" } {
  return { ...fromCatalogResource({ ...session, kind: "session" }), kind: "session" };
}

/** Makes a session with nothing on it yet, which the user owns and shares with no one, in a project or in none. */
export async function createSession(name: string, { project }: { project?: number } = {}): Promise<Resource> {
  const { data } = await createCatalogSession({
    body: { name },
    headers: project === undefined ? {} : { "Texera-Project": project },
    throwOnError: true,
  });
  return fromSession(data);
}

/** Gives a session another name. Whoever may edit it may. */
export async function renameSession(id: number, name: string): Promise<void> {
  await updateResource({ path: { kind: "sessions", rid: id }, body: { name }, throwOnError: true });
}

/** A session, as the signed-in user sees it. */
export function sessionQuery(id: number) {
  return queryOptions({
    queryKey: resourceKey({ kind: "session", id }),
    queryFn: async ({ signal }) => {
      const { data } = await getResourceOfKind({ path: { kind: "sessions", rid: id }, signal, throwOnError: true });
      return fromSession(data);
    },
  });
}

/**
 * Deleting a session, which only its owner may. It is deleted as a workflow is, by the Dashboard Service, which drops
 * what the executions of its draft keep. What it reads is not its own, and stays.
 */
export const sessionDeletion: ResourceDeletion = {
  run: id => api("/workflow/delete", { method: "POST", json: { wids: [id] }, responseType: "void" }),
  consequence: "Its versions and the results of its executions are deleted too. What it reads stays as it is.",
};
