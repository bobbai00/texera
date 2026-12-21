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
import { requireUser } from "@/app/require-user";
import { useSignedInUser } from "@/app/use-signed-in-user";
import { workingProjectQuery } from "@/components/resource/working-project";

// Every page under this route needs an active account. Each follows the project the user works in, which is loaded
// first: what a page lists, and where what it makes goes, depend on it.
export const Route = createFileRoute("/_signed-in")({
  beforeLoad: ({ location }) => requireUser(location),
  loader: ({ context: { queryClient } }) => queryClient.ensureQueryData(workingProjectQuery()),
  component: SignedIn,
});

function SignedIn() {
  const signedIn = useSignedInUser();
  // The sign-in has just ended, and the guard is on its way to the sign-in page (see __root.tsx).
  if (!signedIn) return null;
  // When another tab signs in as someone else, the page starts afresh, without the last user's work.
  return <Outlet key={signedIn.userId} />;
}
