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

import { useQuery } from "@tanstack/react-query";
import { GitForkIcon } from "lucide-react";
import type { ReactNode } from "react";
import { EmptyState } from "@/components/feedback/empty-state";
import { ErrorAlert } from "@/components/feedback/error-alert";
import { PageHeader } from "@/components/layout/page";
import type { LineageResult } from "@/components/resource/catalog";
import { type LineageKind, resourceKinds } from "@/components/resource/kinds";
import { Skeleton } from "@/components/ui/skeleton";
import { lineageQuery } from "../api";
import { LineageGraph } from "./lineage-graph";

/** What a resource's lineage was empty of, in the words of its kind. */
const NOTHING_YET: Record<LineageKind, string> = {
  workflow: "Nothing it reads or was made from is recorded yet, and it has not been executed.",
  dataset: "No workflow reads it yet.",
  model: "No workflow reads it yet.",
  "external-resource": "No operator was made from it yet.",
};

export interface LineagePageProps {
  kind: LineageKind;
  id: number;
  /** Where a result on the graph came from, by the workflow whose execution kept it, which its tile opens. */
  history?: (result: LineageResult, workflow: number) => ReactNode;
}

/**
 * The page of a resource's lineage: what it came from and what came of it, version by version, drawn as one graph
 * that fills the page, where a result opens where it came from. Its own page is above it in the trail.
 */
export function LineagePage({ kind, id, history }: LineagePageProps) {
  const { data: lineage, error, isPending } = useQuery(lineageQuery(kind, id));
  const info = resourceKinds[kind];
  const name = lineage?.resources.find(resource => resource.rid === id)?.name ?? info.singular;
  const empty = lineage !== undefined && lineage.edges.length === 0 && lineage.executions.length === 0;
  return (
    // The window's height, less the room around the page, so that the graph fills the rest.
    <div
      className="flex min-h-112 flex-col gap-4"
      style={{ height: "calc(100svh - 3rem)" }}>
      <PageHeader
        parents={[
          { label: info.plural, page: info.listPage },
          { label: name, page: info.page(id) },
        ]}
        title="Lineage"
        icon={GitForkIcon}
        description={`What ${name} came from and what came of it, version by version.`}
      />
      {error ? (
        <ErrorAlert error={error} />
      ) : isPending ? (
        <Skeleton
          role="status"
          aria-label="Loading"
          className="flex-1 rounded-xl"
        />
      ) : empty ? (
        <EmptyState
          icon={GitForkIcon}
          title="No lineage yet"
          description={NOTHING_YET[kind]}
        />
      ) : (
        <LineageGraph
          lineage={lineage}
          className="flex-1"
          history={history}
        />
      )}
    </div>
  );
}
