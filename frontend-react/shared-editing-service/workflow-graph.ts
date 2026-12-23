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

// A workflow as the Texera API tells it to whoever is not at its canvas (WorkflowGraph in
// api/catalog/kinds/workflow.tsp): the resources on it, and each operation in the shape it is written in, with its
// settings and what it reads by port, and with what it makes and what is wrong with it. The columns of a result, the
// problems that only compiling finds, and the execution that still has a result are asked of the backend (findingsOf):
// the rest is the workflow's own.

import type {
  OperationRead,
  OperationResult,
  ResultColumn,
  WorkflowOperation,
  WorkflowResource,
} from "@/lib/contract/gen/types.gen";
import { type Compilation, noCompilation, readCompilation } from "@/lib/workflow/compilation";
import { executablePart, sentWorkflow } from "@/lib/workflow/graph";
import {
  type OperationNode,
  portIndex,
  type Read,
  readsInto,
  resultIdOf,
  resultsOf,
  type WorkflowContent,
} from "@/lib/workflow/model";
import { versionSettings } from "@/lib/workflow/property-schema";
import { operatorProblems, workflowProblems } from "@/lib/workflow/validation";
import { type Backend, BackendError, type SavedResult } from "./backend";
import { holdsValue } from "./settings";

/** What the backend finds of a workflow as it stands. */
export interface Findings extends Pick<Compilation, "outputSchemas"> {
  /** Why each operation that cannot be executed cannot, by its id. */
  problems: Record<string, string>;
  /** Of each result, by its id, the one an execution of the caller's still has. */
  saved: ReadonlyMap<string, SavedResult>;
  /** Why the workflow could not be compiled, where it could not. */
  notCompiled?: string;
}

/**
 * Asks the backend what it finds of a workflow. A workflow that could not be compiled, as where the compiling service
 * is out of reach, is told without what compiling finds, and one whose saved results could not be found without them.
 */
export async function findingsOf(
  workflowId: number,
  content: WorkflowContent,
  backend: Backend,
  token: string
): Promise<Findings> {
  const schemas = await backend.operatorTypes();
  // What is not complete yet is left out, and with it what reads only from it: the rest is compiled, as in the editor.
  const workflow = executablePart(sentWorkflow(content), operatorProblems(content, schemas));
  const nothing = workflow.operations.every(operation => operation.disabled === true);
  const [compiled, saved] = nothing
    ? [{ compilation: noCompilation }, []]
    : await Promise.all([compile(workflow, backend, token), savedResults(workflowId, workflow, backend, token)]);
  return {
    outputSchemas: compiled.compilation.outputSchemas,
    problems: workflowProblems(content, schemas, compiled.compilation),
    saved: new Map(saved.map(each => [resultIdOf(each.operatorId, `output-${each.portIndex}`), each])),
    ...(compiled.notCompiled !== undefined && { notCompiled: compiled.notCompiled }),
  };
}

/** What compiling a workflow finds, or why it could not be compiled. */
interface Compiled {
  compilation: Compilation;
  notCompiled?: string;
}

async function compile(workflow: WorkflowContent, backend: Backend, token: string): Promise<Compiled> {
  try {
    return { compilation: readCompilation(await backend.compile(workflow, token), workflow) };
  } catch (error) {
    const said = error instanceof BackendError ? error.said : undefined;
    return { compilation: noCompilation, notCompiled: said ?? "The workflow could not be compiled." };
  }
}

/** The results that still hold, of those kept where an execution of the caller's keeps them (usualWarehouse). */
async function savedResults(
  workflowId: number,
  workflow: WorkflowContent,
  backend: Backend,
  token: string
): Promise<SavedResult[]> {
  try {
    const { enabled, warehouses } = await backend.warehouses(token);
    const warehouse = warehouses.at(0);
    // Without a warehouse on a deployment that keeps results in them, no execution of the caller's kept any.
    if (enabled && !warehouse) return [];
    return await backend.savedResults(workflowId, workflow, enabled ? warehouse?.whid : undefined, token);
  } catch {
    return [];
  }
}

/** The resources on a workflow, which its operations read. */
export function resourcesOf(content: WorkflowContent): WorkflowResource[] {
  return [
    ...content.versions.map(({ id, rid, vno }) => ({ id, kind: "version" as const, rid, vno })),
    ...content.resultVersions.map(({ id, rid, vno }) => ({ id, kind: "result-version" as const, rid, vno })),
    ...content.externalResources.map(({ id, rid, name, revision }) => ({
      id,
      kind: "external-resource" as const,
      rid,
      ...(name && { name }),
      ...(revision && { revision }),
    })),
  ];
}

/** The settings of an operation that hold something, without those that a version is read into: its reads tell those. */
export const settingsOf = ({ settings }: OperationNode): Record<string, unknown> =>
  Object.fromEntries(
    Object.entries(settings).filter(([key, value]) => holdsValue(value) && !versionSettings.includes(key))
  );

/** An operation of a workflow, but for its settings (settingsOf), with what the backend found of it. */
export function operationOf(
  content: WorkflowContent,
  operation: OperationNode,
  { problems, outputSchemas, saved }: Findings
): Omit<WorkflowOperation, "settings"> {
  const { id, operatorType, name, disabled } = operation;
  const reads: Record<string, OperationRead[]> = {};
  // The inputs first, in their order; then the settings, the parameters and the code that something is read into.
  for (const { portID } of operation.inputPorts) reads[portID] = [];
  for (const read of readsInto(content, id)) (reads[read.port] ??= []).push(readOf(content, read));
  return {
    id,
    operatorType,
    ...(name && { name }),
    reads,
    results: resultsOf(content, operation).map(result => {
      const columns = outputSchemas[id]?.[portIndex(result.port).index];
      const holds = saved.get(resultIdOf(id, result.port));
      return {
        id: result.id,
        kept: result.kept,
        ...(columns && { columns: columnsOf(columns) }),
        ...(holds && { execution: holds.executionId }),
        // A chart has no rows to read.
        ...(holds && !isChart(holds) && { rows: holds.rowCount }),
      } satisfies OperationResult;
    }),
    ...(disabled && { disabled }),
    ...(id in problems && { problem: problems[id] }),
  };
}

/** What a read reads, as an edit writes it: a result by its id on the workflow, and any other resource by its rid. */
function readOf(content: WorkflowContent, { resource, file, symbol }: Read): OperationRead {
  const version = content.versions.find(each => each.id === resource);
  if (version) return { rid: version.rid, vno: version.vno, ...(file && { file }) };
  const external = content.externalResources.find(each => each.id === resource);
  if (external) return { rid: external.rid, ...(file && { file }), ...(symbol && { symbol }) };
  return { result: resource };
}

/** The columns of a result, as the Texera API names them. */
export const columnsOf = (attributes: { attributeName: string; attributeType: string }[]): ResultColumn[] =>
  attributes.map(({ attributeName, attributeType }) => ({ name: attributeName, type: attributeType }));

/** Whether a result is a visualization, a page of HTML in one cell, by how it was written. */
export const isChart = ({ outputMode }: { outputMode: string | null }): boolean => outputMode === "SINGLE_SNAPSHOT";
