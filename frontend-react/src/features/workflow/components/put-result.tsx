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
import { ArrowLeftIcon, Rows3Icon } from "lucide-react";
import { EmptyState } from "@/components/feedback/empty-state";
import { ErrorAlert } from "@/components/feedback/error-alert";
import { workflowResultsQuery } from "@/components/resource/kept-results";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { formatDate, formatRows } from "@/lib/format";
import type { Resource } from "@/lib/resource";
import type { ResultVersionNode } from "@/lib/workflow/model";

export interface KeptResultsProps {
  /** The workflow whose kept results are chosen from. */
  workflow: Resource;
  onBack: () => void;
  /** Puts the version chosen on the workflow being edited. */
  onPut: (version: Pick<ResultVersionNode, "rid" | "vno">) => void;
}

/**
 * The results a workflow keeps that the user may read, each with its versions, newest first: choosing a version puts it
 * on the workflow being edited, where an operation reads it as it reads a result of its own.
 */
export function KeptResults({ workflow, onBack, onPut }: KeptResultsProps) {
  const kept = useQuery(workflowResultsQuery(workflow.id));
  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2">
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="Back to the workflows"
          onClick={onBack}>
          <ArrowLeftIcon />
        </Button>
        <h3 className="truncate text-sm font-medium">{workflow.name}</h3>
      </div>
      <ErrorAlert error={kept.error} />
      {kept.isPending ? (
        <Skeleton className="h-24" />
      ) : kept.data?.length === 0 ? (
        <EmptyState
          icon={Rows3Icon}
          title="No results kept yet"
          description="A result the workflow keeps has a version once an execution of it computed the result."
        />
      ) : (
        <ul
          aria-label="Kept results"
          className="max-h-80 space-y-3 overflow-y-auto">
          {kept.data?.map(result => (
            <li key={result.id}>
              <h4 className="truncate px-2 text-sm font-medium">{result.name}</h4>
              <ul aria-label={`Versions of ${result.name}`}>
                {result.versions.map(version => (
                  <li key={version.vno}>
                    <button
                      type="button"
                      className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-muted/60"
                      onClick={() => onPut({ rid: result.id, vno: version.vno })}>
                      <span className="shrink-0">v{version.vno}</span>
                      <span className="truncate text-muted-foreground">
                        {version.visualization ? "Visualization" : formatRows(version.rowCount)} · {version.creatorName}
                      </span>
                      <span className="ml-auto shrink-0 text-muted-foreground">{formatDate(version.createdAt)}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
