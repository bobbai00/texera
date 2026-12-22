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

// The lineage of a workflow: what it came from and what came of it, version by version.
export const Route = createFileRoute("/_signed-in/_dashboard/workflows/$workflowId/lineage")({
  params: {
    // A workflow's id is a number; any other address is not found.
    parse: ({ workflowId }) => (/^\d+$/.test(workflowId) ? { workflowId: Number(workflowId) } : false),
    stringify: ({ workflowId }) => ({ workflowId: String(workflowId) }),
  },
  loader: ({ context: { queryClient }, params: { workflowId } }) =>
    queryClient.prefetchQuery(lineageQuery("workflow", workflowId)),
  component: WorkflowLineageRoute,
});

function WorkflowLineageRoute() {
  const { workflowId } = Route.useParams();
  return (
    <LineagePage
      kind="workflow"
      id={workflowId}
      history={lineageResultHistory}
    />
  );
}
