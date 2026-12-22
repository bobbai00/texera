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

import { LayersIcon, XIcon } from "lucide-react";
import { type ReactNode, useMemo } from "react";
import { useResultVersionWords } from "@/components/canvas/use-result-version-words";
import { useVersionWords } from "@/components/canvas/use-version-words";
import { EmptyState } from "@/components/feedback/empty-state";
import { Button } from "@/components/ui/button";
import type { OperatorProgress, OperatorResults } from "@/lib/execution/client";
import {
  type ExternalResource,
  resourceGraphOf,
  type ResultVersionResource,
  type VersionResource,
} from "@/lib/resource-graph/graph";
import { resultStatusesOf } from "@/lib/resource-graph/states";
import type { Reader } from "@/lib/sign-in";
import type { PortSchemas } from "@/lib/workflow/compilation";
import { placesOf, type WorkflowContent } from "@/lib/workflow/model";
import type { OperatorSchema } from "@/lib/workflow/operator-schema";
import { ResourceCapsule } from "./resource-capsule";
import { ResultTile } from "./result-tile";

export interface ResourceGraphListProps {
  /** The workflow, as it is now: the list follows it as anyone changes it. */
  content: WorkflowContent;
  /** Each operator type the backend offers, by its name: what an operation is called where it names none. */
  schemas: Map<string, OperatorSchema>;
  /** The columns each operation puts out on each of its outputs, as the compiling service last said. */
  outputSchemas?: PortSchemas;
  /** What each operation is doing in the execution being shown, by its id. */
  progress?: Record<string, OperatorProgress>;
  /** What the execution being shown kept of each operation's outputs, by its id and then each output's index. */
  results?: Record<string, OperatorResults>;
  /** Who opens a version, among whose resources it is looked up then: the user's, or, for a guest, the public ones. */
  reader?: Reader;
  /**
   * Takes a version, a version of a result or an external resource off the workflow, by its id there: offered for each
   * that no operation reads. Without it, nothing is taken off here.
   */
  onRemoveResource?: (id: string) => void;
}

/**
 * What is on a graph of resources, as a list beside it: the resources it reads, each once, drawn as on the graph, and
 * the results its operations make, each under the name of the operation that makes it, with where it stands, each in
 * the order the graph reads from left to right. It is read from the same document as the graph, so the two agree. A
 * resource put on the workflow that no operation reads is taken off it here, where that is offered.
 */
export function ResourceGraphList({
  content,
  schemas,
  outputSchemas,
  progress,
  results,
  reader = "user",
  onRemoveResource,
}: ResourceGraphListProps) {
  const graph = useMemo(() => resourceGraphOf(content, schemas), [content, schemas]);
  // In the order the graph is read in: from left to right, and down each column, where the workflow keeps them.
  const places = useMemo(() => placesOf(content), [content]);
  const statuses = useMemo(
    () => resultStatusesOf(graph, { progress, results, outputSchemas }),
    [graph, progress, results, outputSchemas]
  );
  const inReadingOrder = graph.resources.toSorted((a, b) => {
    const [first, second] = [places[a.id], places[b.id]];
    return first && second ? first.x - second.x || first.y - second.y : 0;
  });
  const named = inReadingOrder.flatMap(node => (node.kind === "result" ? [] : [node]));
  const made = inReadingOrder.flatMap(node => (node.kind === "result" ? [node] : []));
  if (named.length === 0 && made.length === 0) {
    return (
      <EmptyState
        icon={LayersIcon}
        title="Nothing here yet"
        description="What the graph reads, and what is made of it, is listed here."
      />
    );
  }
  const operations = new Map(graph.operations.map(operation => [operation.id, operation]));
  // What an operation reads is on the graph for it: only what none reads is taken off the workflow as it is.
  const read = new Set(graph.operations.flatMap(operation => operation.reads.map(({ resource }) => resource)));
  return (
    <div className="flex flex-col gap-5">
      {named.length > 0 && (
        <Section title="Resources">
          {named.map(node => (
            <li
              key={node.id}
              className="relative w-fit">
              <ResourceCapsule
                node={node}
                reader={reader}
              />
              {onRemoveResource && !read.has(node.id) && (
                <RemoveResource
                  node={node}
                  reader={reader}
                  onRemove={() => onRemoveResource(node.id)}
                />
              )}
            </li>
          ))}
        </Section>
      )}
      {made.length > 0 && (
        <Section title="Results">
          {made.map(result => {
            const operation = operations.get(result.operation)!;
            // Of several outputs, each says which it is: by the name its operation gives it, or by its place.
            const port = operation.makes.length > 1 ? result.portName || `Output ${result.port + 1}` : undefined;
            return (
              <li
                key={result.id}
                className="flex flex-col gap-1">
                <span className="truncate text-xs font-medium text-muted-foreground">
                  {port ? `${operation.name} · ${port}` : operation.name}
                </span>
                {/* Which output it is is said above it already, where the tile would say it over itself. */}
                <ResultTile
                  status={statuses[result.id]}
                  name={operation.name}
                />
              </li>
            );
          })}
        </Section>
      )}
    </div>
  );
}

/** The button on a capsule's corner that takes what it is off the workflow, as a chip's own button takes it away. */
function Remove({ name, onRemove }: { name: string; onRemove: () => void }) {
  return (
    <Button
      variant="outline"
      size="icon-xs"
      aria-label={`Remove ${name}`}
      title={`Remove ${name} from this workflow`}
      className="absolute -top-2 -right-2 rounded-full bg-card shadow-xs"
      onClick={onRemove}>
      <XIcon />
    </Button>
  );
}

interface RemoveResourceProps<T> {
  node: T;
  reader: Reader;
  onRemove: () => void;
}

/** The button that takes a resource off the workflow, named as the resource is: by the catalog's names, or its own. */
function RemoveResource({
  node,
  reader,
  onRemove,
}: RemoveResourceProps<VersionResource | ResultVersionResource | ExternalResource>) {
  switch (node.kind) {
    case "version":
      return (
        <RemoveVersion
          node={node}
          reader={reader}
          onRemove={onRemove}
        />
      );
    case "result-version":
      return (
        <RemoveResultVersion
          node={node}
          reader={reader}
          onRemove={onRemove}
        />
      );
    case "external-resource":
      return (
        <Remove
          name={node.node.name}
          onRemove={onRemove}
        />
      );
  }
}

/** The button that takes a version off the workflow, named by the names the catalog gives the version. */
function RemoveVersion({ node, reader, onRemove }: RemoveResourceProps<VersionResource>) {
  return (
    <Remove
      name={useVersionWords(node.node, reader)}
      onRemove={onRemove}
    />
  );
}

/** The button that takes a version of a result off the workflow, named by the names the catalog gives it. */
function RemoveResultVersion({ node, reader, onRemove }: RemoveResourceProps<ResultVersionResource>) {
  return (
    <Remove
      name={useResultVersionWords(node.node, reader)}
      onRemove={onRemove}
    />
  );
}

/** One part of the list, with how many it holds. */
function Section({ title, children }: { title: string; children: ReactNode[] }) {
  return (
    <section
      aria-label={title}
      className="flex flex-col gap-2">
      <h2 className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground uppercase">
        {title}
        <span className="tabular-nums">{children.length}</span>
      </h2>
      <ul className="flex flex-col gap-2">{children}</ul>
    </section>
  );
}
