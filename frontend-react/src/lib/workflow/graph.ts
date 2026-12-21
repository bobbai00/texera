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

// How the operations of a workflow follow one another: an operation comes after every operation whose result it reads.
// What is executed, in what order, and what closes a cycle are read from here.

import type { WorkflowContent } from "./model";

type Graph = Pick<WorkflowContent, "operations" | "results" | "reads">;

/** The operation that makes each result, by the result's id. */
export function makersOf({ results }: Pick<WorkflowContent, "results">): Map<string, string> {
  return new Map(results.map(result => [result.id, result.operation]));
}

/** The operations that read a result of each operation, by its id, each once. */
function readersOf(graph: Graph): Map<string, string[]> {
  const makers = makersOf(graph);
  const readers = new Map<string, string[]>();
  for (const read of graph.reads) {
    const maker = makers.get(read.resource);
    if (maker === undefined) continue;
    const after = readers.get(maker) ?? [];
    if (!after.includes(read.operation)) readers.set(maker, [...after, read.operation]);
  }
  return readers;
}

/**
 * A cycle of the workflow's operations, by their ids, as each reads a result of the one before it and the first
 * comes again at the end; none where there is none, as the rules want (design/workflow-graph.md, rule 5).
 */
export function cycleIn(graph: Graph): string[] | undefined {
  const readers = readersOf(graph);
  const done = new Set<string>();
  const path: string[] = [];
  const visit = (id: string): string[] | undefined => {
    const at = path.indexOf(id);
    if (at >= 0) return [...path.slice(at), id];
    if (done.has(id)) return undefined;
    path.push(id);
    for (const next of readers.get(id) ?? []) {
      const found = visit(next);
      if (found) return found;
    }
    path.pop();
    done.add(id);
    return undefined;
  };
  for (const { id } of graph.operations) {
    const found = visit(id);
    if (found) return found;
  }
  return undefined;
}

/**
 * The workflow with each operation that cannot be executed disabled, as `problems` names them by id, and every
 * operation that reads a result of one, which cannot be executed either. The services leave a disabled operation out.
 */
export function executablePart<W extends Graph>(workflow: W, problems: Record<string, unknown>): W {
  const out = new Set(workflow.operations.map(operation => operation.id).filter(id => id in problems));
  const readers = readersOf(workflow);
  const waiting = [...out];
  for (let id = waiting.pop(); id !== undefined; id = waiting.pop()) {
    for (const reader of readers.get(id) ?? []) {
      if (out.has(reader)) continue;
      out.add(reader);
      waiting.push(reader);
    }
  }
  if (out.size === 0) return workflow;
  return {
    ...workflow,
    operations: workflow.operations.map(operation =>
      out.has(operation.id) ? { ...operation, disabled: true } : operation
    ),
  };
}

/**
 * The ids of a workflow's operations that are executed, each after those whose results it reads, and otherwise in
 * the workflow's order. Up to an operation, only it and those it needs, the operation last.
 */
export function upstreamFirst(workflow: Graph, upTo?: string): string[] {
  const executed = workflow.operations.filter(operation => operation.disabled !== true).map(operation => operation.id);
  // The makers of results an executed operation reads: a disabled one is left out, and what it reads with it.
  const makers = new Map([...makersOf(workflow)].filter(([, maker]) => executed.includes(maker)));
  const ordered: string[] = [];
  const visiting = new Set<string>();
  const place = (id: string) => {
    if (ordered.includes(id) || visiting.has(id)) return;
    visiting.add(id);
    for (const read of workflow.reads) {
      const maker = makers.get(read.resource);
      if (read.operation === id && maker !== undefined) place(maker);
    }
    visiting.delete(id);
    ordered.push(id);
  };
  if (upTo === undefined) executed.forEach(place);
  else if (executed.includes(upTo)) place(upTo);
  return ordered;
}

const origin = { x: 0, y: 0 };

/**
 * A workflow as the services are sent it. Where its nodes stand and its notes change nothing that is compiled or
 * executed, so each node stands at the origin and there are no notes: moving a node or writing a note asks the
 * services nothing again.
 */
export function sentWorkflow(content: WorkflowContent): WorkflowContent {
  const atOrigin = <T extends { position: unknown }>(nodes: T[]): T[] =>
    nodes.map(node => ({ ...node, position: origin }));
  return {
    versions: atOrigin(content.versions),
    externalResources: atOrigin(content.externalResources),
    results: atOrigin(content.results),
    operations: atOrigin(content.operations),
    reads: content.reads,
    notes: [],
    settings: content.settings,
  };
}
