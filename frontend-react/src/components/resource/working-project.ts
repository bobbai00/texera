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

// The working project: the one project the user works in, which every page follows. The lists show what is in it, and
// what the user makes on a page goes into it. It is the user's own setting, kept by the Dashboard Service among their
// settings (UserConfigResource.scala), so it follows them to another browser. With none, the pages show everything.

import { type QueryClient, queryOptions, useSuspenseQuery } from "@tanstack/react-query";
import { api, ApiError } from "@/lib/api-client";
import type { NamedResourceRef } from "@/lib/resource";
import { getResourceOfKind } from "./catalog";

/** Where the Dashboard Service keeps the setting, for the signed-in user. */
const settingPath = "/user/config/working_project";

/** The key of the user's working project, which changes when they pick another. */
export const workingProjectKey = ["working-project"] as const;

/**
 * The user's working project, by its id and its name, or null for none. A project that was deleted, or that is no
 * longer shared with the user, is none: the pages show everything again.
 */
export function workingProjectQuery() {
  return queryOptions({
    queryKey: workingProjectKey,
    queryFn: async ({ signal }): Promise<NamedResourceRef | null> => {
      // A setting the user never made is no answer at all.
      const stored = (await api<string>(settingPath, { responseType: "text", signal })).trim();
      const id = Number(stored);
      if (stored === "" || !Number.isSafeInteger(id) || id <= 0) return null;
      try {
        const { data } = await getResourceOfKind({ path: { kind: "projects", rid: id }, signal, throwOnError: true });
        return { kind: "project", id, name: data.name };
      } catch (error) {
        if (error instanceof ApiError && error.status === 404) return null;
        throw error;
      }
    },
  });
}

/**
 * The project the signed-in user works in, or null for none. The route of the page loads it first, as every page
 * of a signed-in user does.
 */
export function useWorkingProject(): NamedResourceRef | null {
  return useSuspenseQuery(workingProjectQuery()).data;
}

/**
 * Makes a project the user's working project, here and wherever they sign in, or, with null, none: every list then
 * shows what is in it, by its own key.
 */
export async function chooseWorkingProject(client: QueryClient, project: NamedResourceRef | null): Promise<void> {
  if (project) await api(settingPath, { method: "PUT", body: String(project.id), responseType: "void" });
  else await api(settingPath, { method: "DELETE", responseType: "void" });
  client.setQueryData(workingProjectKey, project);
}
