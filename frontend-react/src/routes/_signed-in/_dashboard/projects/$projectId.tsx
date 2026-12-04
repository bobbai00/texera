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
import { projectQuery } from "@/features/project/api";
import { ProjectPage } from "@/features/project/components/project-page";

export const Route = createFileRoute("/_signed-in/_dashboard/projects/$projectId")({
  params: {
    // A project's id is a number; any other address is not found.
    parse: ({ projectId }) => (/^\d+$/.test(projectId) ? { projectId: Number(projectId) } : false),
    stringify: ({ projectId }) => ({ projectId: String(projectId) }),
  },
  loader: ({ context: { queryClient }, params: { projectId } }) => queryClient.ensureQueryData(projectQuery(projectId)),
  // Another project is another page.
  remountDeps: ({ params }) => params,
  component: ProjectRoute,
});

function ProjectRoute() {
  const { projectId } = Route.useParams();
  const navigate = Route.useNavigate();
  return (
    <ProjectPage
      projectId={projectId}
      onDeleted={() => navigate({ to: "/projects" })}
    />
  );
}
