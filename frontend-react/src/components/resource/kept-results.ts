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

// The results workflows keep (design/workflow-graph.md, "Step 3: A Result Is A Resource"). A result a workflow keeps is
// a resource of its own, owned by whoever executed it first and read by whoever may read everything it was made from,
// with a version for each execution that computed it anew. The Result Service says which a workflow keeps, with their
// versions; a workflow reads a version of one by its ids (ResultVersionNode in api/workflow.tsp), which the catalog
// names.

import { queryOptions } from "@tanstack/react-query";
import { api } from "@/lib/api-client";
import { resourceKey } from "./api";
import { getResource, getVersion } from "./catalog";

/** A version of a result a workflow keeps: what one execution computed. */
export interface ResultVersion {
  vno: number;
  rowCount: number;
  /** Whether it is a visualization, which an execution writes whole, rather than a table. */
  visualization: boolean;
  /** Who executed it. */
  creatorName: string;
  /** In epoch milliseconds. */
  createdAt: number;
  /** The execution that computed it, while the execution is there. */
  executionId?: number;
}

/** A result a workflow keeps, with its versions, newest first. */
export interface WorkflowResult {
  /** Its rid in the catalog. */
  id: number;
  /** The result on the workflow it is kept for, by its id there. */
  node: string;
  name: string;
  versions: ResultVersion[];
}

/** A result a workflow keeps as the Result Service answers it (ResultResource.WorkflowResult). */
interface WorkflowResultAnswer {
  rid: number;
  node: string;
  name: string;
  versions: ResultVersionAnswer[];
}

/** A version as the Result Service answers it (ResultResource.ResultVersion). */
interface ResultVersionAnswer {
  vno: number;
  rowCount: number;
  outputMode: string | null;
  creatorName: string;
  creationTime: number;
  executionId: number | null;
}

const fromResultVersion = (answer: ResultVersionAnswer): ResultVersion => ({
  vno: answer.vno,
  rowCount: answer.rowCount,
  visualization: answer.outputMode === "SINGLE_SNAPSHOT",
  creatorName: answer.creatorName,
  createdAt: answer.creationTime,
  ...(answer.executionId !== null && { executionId: answer.executionId }),
});

/** The results a workflow keeps that the user may read, by their nodes, each with its versions, newest first. */
export function workflowResultsQuery(workflowId: number) {
  return queryOptions({
    queryKey: [...resourceKey({ kind: "workflow", id: workflowId }), "keptResults"],
    queryFn: async (): Promise<WorkflowResult[]> =>
      (await api<WorkflowResultAnswer[]>(`/results/workflows/${workflowId}/kept`)).map(answer => ({
        id: answer.rid,
        node: answer.node,
        name: answer.name,
        versions: answer.versions.map(fromResultVersion),
      })),
  });
}

/** A version of a result on a workflow as people name it: by the result's name and owner, and which version it is. */
export interface NamedResultVersion {
  name: string;
  /** Who owns the result: whoever executed it first. */
  owner: string;
  /** Which version it is, as "v2". */
  version: string;
  /** In epoch milliseconds. */
  createdAt: number;
}

/**
 * How a version of a result on a workflow is named, by its ids, as the catalog says it to the signed-in user. It fails
 * for one the user may not read, and for a resource that is no result. No result is public, so a guest asks nothing.
 */
export function resultVersionNodeQuery({ rid, vno }: { rid: number; vno: number }) {
  return queryOptions({
    queryKey: ["resultVersionNode", rid, vno],
    queryFn: async ({ signal }): Promise<NamedResultVersion> => {
      const { data: resource } = await getResource({ path: { rid }, signal, throwOnError: true });
      if (resource.kind !== "result") throw new Error(`Resource ${rid} is a ${resource.kind}, not a result.`);
      const { data: version } = await getVersion({ path: { kind: "results", rid, vno }, signal, throwOnError: true });
      return {
        name: resource.name,
        owner: resource.owner.name,
        version: version.name ?? `v${vno}`,
        createdAt: Date.parse(version.creationTime),
      };
    },
    // A version stays as it was made; a rename of its result shows when the page is opened again.
    staleTime: Infinity,
    retry: false,
  });
}
