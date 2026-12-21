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
import { loadResourceList } from "@/app/load-resource-list";
import { useReader } from "@/app/use-signed-in-user";
import { PublicResourceListPage } from "@/components/resource/public-resource-list-page";
import { WorkflowListPage } from "@/features/workflow/components/workflow-list-page";

export const Route = createFileRoute("/_anyone/_dashboard/workflows/")({
  loader: ({ context: { queryClient }, location }) => loadResourceList(queryClient, location, "workflow"),
  component: WorkflowsRoute,
});

// One page for everyone: a user has what they may open and the button that starts a workflow, a guest the public ones.
function WorkflowsRoute() {
  return useReader() === "user" ? <WorkflowListPage /> : <PublicResourceListPage kind="workflow" />;
}
