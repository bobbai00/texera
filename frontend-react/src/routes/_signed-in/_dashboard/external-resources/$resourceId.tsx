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
import { externalFilesQuery, externalResourceQuery } from "@/features/external-resource/api";
import { ExternalResourcePage } from "@/features/external-resource/components/external-resource-page";

export const Route = createFileRoute("/_signed-in/_dashboard/external-resources/$resourceId")({
  params: {
    // An external resource's id is a number; any other address is not found.
    parse: ({ resourceId }) => (/^\d+$/.test(resourceId) ? { resourceId: Number(resourceId) } : false),
    stringify: ({ resourceId }) => ({ resourceId: String(resourceId) }),
  },
  // The file whose content to show, by its path from the resource's root: ?file=src%2Fanalysis.py
  validateSearch: ({ file }: Record<string, unknown>): { file?: string } => ({
    file: typeof file === "string" && file !== "" ? file : undefined,
  }),
  loader: ({ context: { queryClient }, params: { resourceId } }) =>
    Promise.all([
      queryClient.ensureQueryData(externalResourceQuery(resourceId)),
      queryClient.ensureQueryData(externalFilesQuery(resourceId)),
    ]),
  // Another external resource is another page.
  remountDeps: ({ params }) => params,
  component: ExternalResourceRoute,
});

function ExternalResourceRoute() {
  const { resourceId } = Route.useParams();
  const { file } = Route.useSearch();
  const navigate = Route.useNavigate();
  return (
    <ExternalResourcePage
      resourceId={resourceId}
      file={file}
      onFile={path => void navigate({ search: { file: path } })}
      onDeleted={() => navigate({ to: "/external-resources" })}
    />
  );
}
