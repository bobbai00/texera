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

import { createFileRoute, Outlet } from "@tanstack/react-router";
import { useSignedInUser } from "@/app/use-signed-in-user";
import { workingProjectQuery } from "@/components/resource/working-project";
import { getSignedInUser, readerOf } from "@/lib/sign-in";

// Every page under this route is open to anyone, signed in or not, and shows whoever reads it what they may open: a
// user, or a guest. It is loaded for the one or the other. A user's pages follow the project they work in, which is
// loaded first: what a page lists, and where what it makes goes, depend on it.
export const Route = createFileRoute("/_anyone")({
  loader: async ({ context: { queryClient } }) => {
    const reader = readerOf(getSignedInUser());
    if (reader === "user") await queryClient.ensureQueryData(workingProjectQuery());
    return { reader };
  },
  component: Anyone,
});

function Anyone() {
  const { reader } = Route.useLoaderData();
  const signedIn = useSignedInUser();
  // The sign-in has just changed, and the page is being loaded again for whoever reads it now (see __root.tsx).
  if (readerOf(signedIn) !== reader) return null;
  // When someone else signs in, in this tab or another, the page starts afresh, without the last reader's work.
  return <Outlet key={signedIn?.userId ?? "guest"} />;
}
