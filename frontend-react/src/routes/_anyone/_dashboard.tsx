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

import { createFileRoute } from "@tanstack/react-router";
import { DashboardShell } from "@/app/dashboard-shell";
import { publicSettingsQuery } from "@/components/settings/api";

// The pages of the dashboard that anyone may open: the page of each kind that can be public. The navigation beside
// them shows the areas that the settings leave on.
export const Route = createFileRoute("/_anyone/_dashboard")({
  loader: ({ context: { queryClient } }) => queryClient.ensureQueryData(publicSettingsQuery()),
  component: DashboardShell,
});
