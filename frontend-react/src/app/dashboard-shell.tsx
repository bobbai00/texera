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

import { Outlet } from "@tanstack/react-router";
import { Shell } from "@/components/layout/shell";
import { useMainNavigation } from "./use-main-navigation";
import { useSession } from "./use-session";

/**
 * A page of the dashboard: shown in the shell, beside the main navigation, for whoever reads it. The route loads the
 * public settings first, which say what areas the navigation has.
 */
export function DashboardShell() {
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
