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
import { loadVersionedPage, versionedSearch } from "@/components/resource/version-files";
import { ModelPage } from "@/features/model/components/model-page";

export const Route = createFileRoute("/_signed-in/_dashboard/models/$modelId")({
  params: {
    // A model id is a number; any other address is not found.
    parse: ({ modelId }) => (/^\d+$/.test(modelId) ? { modelId: Number(modelId) } : false),
    stringify: ({ modelId }) => ({ modelId: String(modelId) }),
  },
  // The version to show, by its id, and the file of it whose content to show, by its path in it: ?version=3&file=a.pt
  validateSearch: versionedSearch,
  loaderDeps: ({ search: { version } }) => ({ version }),
  loader: ({ context: { queryClient }, params: { modelId }, deps: { version } }) =>
    loadVersionedPage(queryClient, { kind: "model", id: modelId }, version),
  // Another model is another page, so files picked for one never show on the next.
  remountDeps: ({ params }) => params,
  component: ModelRoute,
});

function ModelRoute() {
  const { modelId } = Route.useParams();
  const { versionId } = Route.useLoaderData();
  const { file } = Route.useSearch();
  const navigate = Route.useNavigate();
  return (
    <ModelPage
      id={modelId}
      versionId={versionId}
      file={file}
      onShow={search => void navigate({ search: previous => ({ ...previous, ...search }) })}
      onDeleted={() => navigate({ to: "/models" })}
    />
  );
}
