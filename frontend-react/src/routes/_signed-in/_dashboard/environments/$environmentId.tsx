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
import { environmentQuery, environmentVersionsQuery } from "@/features/environment/api";
import { EnvironmentPage } from "@/features/environment/components/environment-page";

export const Route = createFileRoute("/_signed-in/_dashboard/environments/$environmentId")({
  params: {
    // An environment's id is a number; any other address is not found.
    parse: ({ environmentId }) => (/^\d+$/.test(environmentId) ? { environmentId: Number(environmentId) } : false),
    stringify: ({ environmentId }) => ({ environmentId: String(environmentId) }),
  },
  // The version to show, by its number within the environment: ?version=2. The newest, without one.
  validateSearch: ({ version }: Record<string, unknown>): { version?: number } => {
    const number = Number(version);
    return { version: Number.isInteger(number) && number > 0 ? number : undefined };
  },
  loader: ({ context: { queryClient }, params: { environmentId } }) =>
    Promise.all([
      queryClient.ensureQueryData(environmentQuery(environmentId)),
      queryClient.ensureQueryData(environmentVersionsQuery(environmentId)),
    ]),
  // Another environment is another page.
  remountDeps: ({ params }) => params,
  component: EnvironmentRoute,
});

function EnvironmentRoute() {
  const { environmentId } = Route.useParams();
  const { version } = Route.useSearch();
  const navigate = Route.useNavigate();
  return (
    <EnvironmentPage
      environmentId={environmentId}
      version={version}
      onVersion={number => void navigate({ search: { version: number } })}
      onDeleted={() => navigate({ to: "/environments" })}
    />
  );
}
