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
import { lineageResultHistory } from "@/app/lineage-result-history";
import { lineageQuery } from "@/features/lineage/api";
import { LineagePage } from "@/features/lineage/components/lineage-page";

// The lineage of an external resource: what it came from and what came of it, version by version.
export const Route = createFileRoute("/_signed-in/_dashboard/external-resources/$resourceId_/lineage")({
  params: {
    // An external resource's id is a number; any other address is not found.
    parse: ({ resourceId }) => (/^\d+$/.test(resourceId) ? { resourceId: Number(resourceId) } : false),
    stringify: ({ resourceId }) => ({ resourceId: String(resourceId) }),
  },
  loader: ({ context: { queryClient }, params: { resourceId } }) =>
    queryClient.prefetchQuery(lineageQuery("external-resource", resourceId)),
  component: ExternalResourceLineageRoute,
});

function ExternalResourceLineageRoute() {
  const { resourceId } = Route.useParams();
  return (
    <LineagePage
      kind="external-resource"
      id={resourceId}
      history={lineageResultHistory}
    />
  );
}
