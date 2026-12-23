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

import type { OperationNode, Read, WorkflowContent } from "./model";

type Graph = Pick<WorkflowContent, "operations" | "results" | "reads">;

/** The operation that makes each result, by the result's id. */
function makersOf({ results }: Pick<WorkflowContent, "results">): Map<string, string> {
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
 * The operations from one operation to another, by their ids, each reading a result of the one before it, both ends
 * included: the one alone where they are the same. None where the second does not come after the first. A read from
 * the second into the first closes a cycle exactly then (design/workflow-graph.md, rule 5).
 */
export function pathBetween(graph: Graph, from: string, to: string): string[] | undefined {
  const readers = readersOf(graph);
  const seen = new Set<string>();
  const walk = (id: string): string[] | undefined => {
    if (id === to) return [id];
    if (seen.has(id)) return undefined;
    seen.add(id);
    for (const next of readers.get(id) ?? []) {
      const rest = walk(next);
      if (rest) return [id, ...rest];
    }
    return undefined;
  };
  return walk(from);
}

/**
 * The workflow with each operation an execution leaves out disabled, as the services leave a disabled operation out,
 * and with it what it makes. Left out is an operation that is disabled, one that `problems` names by its id, and one
 * that reads into one of its data ports only results of operations that are left out: the services could connect that
 * port to nothing. A port that also reads a result of an operation that is executed keeps its operation in, as the
 * agent has it.
 */
export function executablePart<W extends Graph>(workflow: W, problems: Record<string, unknown>): W {
  const out = new Set(
    workflow.operations.filter(each => each.disabled === true || each.id in problems).map(each => each.id)
  );
  const makers = makersOf(workflow);
  const madeByOneOut = (read: Read) => {
    const maker = makers.get(read.resource);
    return maker !== undefined && out.has(maker);
  };
  const readsOnlyWhatIsOut = ({ id, inputPorts }: OperationNode) =>
    inputPorts.some(({ portID }) => {
      const reads = workflow.reads.filter(read => read.operation === id && read.port === portID);
      return reads.length > 0 && reads.every(madeByOneOut);
    });
  // Each operation left out can leave out those that read from it, and they theirs in turn.
  let more: OperationNode[];
  do {
    more = workflow.operations.filter(each => !out.has(each.id) && readsOnlyWhatIsOut(each));
    more.forEach(each => out.add(each.id));
  } while (more.length > 0);
  if (workflow.operations.every(each => each.disabled === true || !out.has(each.id))) return workflow;
  return {
    ...workflow,
    operations: workflow.operations.map(each => (out.has(each.id) ? { ...each, disabled: true } : each)),
  };
}

/**
 * The ids of a workflow's operations that are executed, each after those whose results it reads, and otherwise in
 * the workflow's order. Up to an operation, only it and those it needs, the operation last.
 */
export function upstreamFirst(workflow: Graph, upTo?: string): string[] {
  // A disabled operation is left out, and what it reads with it.
  const executed = workflow.operations.filter(operation => operation.disabled !== true).map(operation => operation.id);
  if (upTo === undefined) return inOrder(workflow, executed);
  return executed.includes(upTo) ? inOrder(workflow, executed, [upTo]) : [];
}

/** The ids of all the operations of a workflow, disabled ones too, each after those whose results it reads. */
export function readingOrder(workflow: Graph): string[] {
  return inOrder(
    workflow,
    workflow.operations.map(operation => operation.id)
  );
}

/**
 * The operations of `from`, each after those of `among` whose results it reads, which come with it, and otherwise in
 * the order of `from`.
 */
function inOrder(workflow: Graph, among: string[], from: string[] = among): string[] {
  const makers = new Map([...makersOf(workflow)].filter(([, maker]) => among.includes(maker)));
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
  from.forEach(place);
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
    resultVersions: atOrigin(content.resultVersions),
    operations: atOrigin(content.operations),
    reads: content.reads,
    notes: [],
    settings: content.settings,
  };
}
