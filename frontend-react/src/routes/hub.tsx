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

import { createFileRoute, notFound, Outlet } from "@tanstack/react-router";
import { useMainNavigation } from "@/app/use-main-navigation";
import { useSession } from "@/app/use-session";
import { Shell } from "@/components/layout/shell";
import { workingProjectQuery } from "@/components/resource/working-project";
import { isOn, publicSettingsQuery } from "@/components/settings/api";
import { getSession, isActive } from "@/lib/session";

// The hub's pages: anyone may open them, signed in or not, on a deployment that has a hub. For a user who works in
// a project, the navigation shows it, so it is loaded first.
export const Route = createFileRoute("/hub")({
  loader: async ({ context: { queryClient } }) => {
    const settings = await queryClient.ensureQueryData(publicSettingsQuery());
    if (!isOn(settings, "hub_enabled")) throw notFound();
    const session = getSession();
    if (session && isActive(session) && isOn(settings, "your_work_enabled")) {
      await queryClient.ensureQueryData(workingProjectQuery());
    }
  },
  component: Hub,
});

function Hub() {
  const session = useSession();
  const navigation = useMainNavigation();
  return (
    <Shell
      user={session ?? undefined}
      {...navigation}>
      <Outlet />
    </Shell>
  );
}
