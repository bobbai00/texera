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

import type { QueryClient } from "@tanstack/react-query";
import { resourceListQuery, type SearchableKind } from "@/components/resource/api";
import { workingProjectQuery } from "@/components/resource/working-project";
import { publicSettingsQuery } from "@/components/settings/api";
import { getSignedInUser, readerOf } from "@/lib/sign-in";
import { listsPublic } from "./navigation";
import { requireUser } from "./require-user";

/**
 * Loads what the page of a kind opens on, for whoever opens it: for the user, what they may open in the project they
 * work in; for a guest, the public ones, on a deployment that lists that kind's to guests. On any other, the page is
 * its users' alone, and a guest is sent to sign in.
 */
export async function loadResourceList(queryClient: QueryClient, location: { href: string }, kind: SearchableKind) {
  if (readerOf(getSignedInUser()) === "user") {
    const project = await queryClient.ensureQueryData(workingProjectQuery());
    return queryClient.fetchInfiniteQuery(resourceListQuery({ kind, project: project?.id }));
  }
  const settings = await queryClient.ensureQueryData(publicSettingsQuery());
  if (!listsPublic(settings, kind)) requireUser(location);
  return queryClient.fetchInfiniteQuery(resourceListQuery({ kind, reader: "guest" }));
}
