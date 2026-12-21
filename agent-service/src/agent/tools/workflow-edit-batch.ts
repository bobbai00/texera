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

// A batch of edit_workflow, checked against the workflow as a whole before anything changes: what it writes, new
// operations and changes to ones that are there, with what each reads, and what it deletes. Checking it makes the
// workflow as the batch leaves it, in a copy, which the tool then makes in one change; a batch with a mistake leaves
// nothing but its mistakes, every one of them, so that the model fixes them in one more call.

import type { ExternalResource } from "../../api/v1/gen";
import type { OperationNode, Read, WorkflowContent } from "../../types/workflow";
import { newOperation } from "../util/workflow-utils";
import { newOperatorId, resultIdOf } from "../util/workflow-ids";
import { fileSetting, portsOf, settingPort } from "../util/operation-ports";
import { heldValues, holdsValue, invalidSettings, settingProblems } from "../util/operation-validation";
import { cycleIn, inReadingOrder, resultsOf } from "../util/workflow-graph";
import type { WorkflowSystemMetadata } from "../util/workflow-system-metadata";
import { TOOL_NAME_LIST_OPERATOR_TYPES } from "./operator-tools";
import { formatRead } from "./tools-utility";
import { readsFor, type ReadScope, type WrittenRead } from "./workflow-edit-reads";

/** An operation of a batch, as the model writes it. */
export interface WrittenOperation {
  id: string;
  operatorType?: string;
  name?: string;
  settings?: Record<string, unknown>;
  reads?: Record<string, WrittenRead[]>;
}

export interface EditArguments {
  operations?: WrittenOperation[];
  delete?: string[];
}

/** A batch once it is checked: the workflow as it leaves it, and what it does. */
export interface PlannedBatch {
  content: WorkflowContent;
  /** The operations it writes, by their ids on the workflow, in the batch's order. */
  written: string[];
  /** The nodes it puts on the workflow: its new operations with their results, and the versions and the external
   *  resources they read that were not on it. */
  added: string[];
  /** Whether it adds, deletes, or changes what reads what: a workflow laid out whole is then laid out anew. */
  reshaped: boolean;
  /** A line for each thing it does, as the model reads it. */
  lines: string[];
  /** A line for each operation, version or external resource it adds, changes or deletes, for the person asked. */
  asked: string[];
  /** How many operations it adds. */
  adding: number;
}

export interface BatchContext {
  metadataStore: WorkflowSystemMetadata;
  /** The external resource `rid`, as the person may read it. Without it, no code is read into an operation. */
  externalResource?: (rid: number) => Promise<ExternalResource>;
}

const count = (many: number, one: string) => `${many} ${one}${many === 1 ? "" : "s"}`;

/** An operation as a person knows it: its name on the canvas, with its type's where that says more. */
function called(metadataStore: WorkflowSystemMetadata, operation: OperationNode): string {
  const type = metadataStore.getAdditionalMetadata(operation.operatorType)?.userFriendlyName;
  const name = operation.name?.trim();
  return name && type && name !== type ? `${name} (${type})` : name || type || operation.operatorType;
}

/**
 * Checks a batch against `content`, and changes nothing of it.
 *
 * @returns the workflow as the batch leaves it, with what the batch does; or its mistakes, each by what it is of
 */
export async function planBatch(
  content: WorkflowContent,
  args: EditArguments,
  context: BatchContext
): Promise<{ planned: PlannedBatch } | { mistakes: string[] }> {
  const { metadataStore } = context;
  const next = structuredClone(content);
  const mistakes: string[] = [];
  const mistaken = (id: string, why: string) => mistakes.push(`- ${id}: ${why}`);
  const written = args.operations ?? [];
  const deleting = new Set(args.delete ?? []);
  const has = (nodes: { id: string }[], id: string) => nodes.some(node => node.id === id);

  for (const id of deleting) {
    if (has(next.operations, id) || has(next.versions, id) || has(next.externalResources, id)) continue;
    const result = next.results.find(each => each.id === id);
    mistaken(
      id,
      result
        ? `is a result, which goes with the operation that makes it: delete ${result.operation} to remove it.`
        : "cannot be deleted: the workflow has nothing of this id."
    );
  }

  // The operations the batch writes, by the ids the batch names them by: the workflow's own, and new ones.
  const batch = new Map<string, OperationNode>();
  const added: string[] = [];
  const isNew = new Set<string>();
  const seen = new Set<string>();
  for (const each of written) {
    const { id, operatorType } = each;
    if (seen.has(id)) {
      mistaken(id, "is written twice in this batch. Write each operation once.");
      continue;
    }
    seen.add(id);
    const existing = next.operations.find(operation => operation.id === id);
    if (existing) {
      if (deleting.has(id)) {
        mistaken(id, "is both written and deleted in this batch. Write a replacement as a new operation.");
      } else if (operatorType !== undefined && operatorType !== existing.operatorType) {
        mistaken(
          id,
          `is a ${existing.operatorType}, and an operation keeps its type. Delete it and write a new operation instead.`
        );
      } else batch.set(id, existing);
    } else if (has(next.results, id) || has(next.versions, id) || has(next.externalResources, id)) {
      mistaken(id, "is a resource of the workflow, and a batch writes operations.");
    } else if (!/^op\d+$/.test(id)) {
      mistaken(
        id,
        'is no operation of the workflow, and a new operation is named in its batch by "op" and a number that no ' +
          "operation has, such as op1."
      );
    } else if (operatorType === undefined) {
      mistaken(id, "is not in the workflow, and a new operation needs an operatorType.");
    } else if (!metadataStore.getSchema(operatorType)) {
      mistaken(
        id,
        `unknown operator type "${operatorType}". ${TOOL_NAME_LIST_OPERATOR_TYPES} names the types that exist.`
      );
    } else {
      // A blank name is none: the operation is then called by its type, as the app calls a new one.
      const operation = newOperation(
        metadataStore,
        operatorType,
        newOperatorId(operatorType),
        each.name?.trim() || undefined
      );
      const results = operation.outputPorts.map(({ portID }) => ({
        id: resultIdOf(operation.id, portID),
        operation: operation.id,
        port: portID,
        kept: false,
        position: { x: 0, y: 0 },
      }));
      next.operations.push(operation);
      next.results.push(...results);
      batch.set(id, operation);
      isNew.add(operation.id);
      added.push(operation.id, ...results.map(result => result.id));
    }
  }

  // Names and settings. A new operation's settings are its type's defaults, with the batch's over them; one that is
  // there takes the batch's over its own. Either is checked as it will be.
  for (const each of written) {
    const operation = batch.get(each.id);
    if (!operation) continue;
    const name = each.name?.trim();
    if (name) operation.name = name;
    if (!each.settings && !isNew.has(operation.id)) continue;
    const readSettings = metadataStore.getReadSettings(operation.operatorType);
    const settings = { ...operation.settings, ...each.settings };
    const problems = settingProblems(metadataStore, operation.operatorType, settings);
    if (Object.keys(problems).length > 0)
      mistaken(each.id, invalidSettings(metadataStore, operation.operatorType, problems));
    // A path written where a version is read: the compiler would refuse it.
    for (const [key, why] of Object.entries(heldValues(settings, readSettings))) mistaken(each.id, `${key} ${why}`);
    // A setting that a version is read into, given empty, holds nothing, and is left out.
    for (const key of readSettings) if (!holdsValue(settings[key])) delete settings[key];
    operation.settings = settings;
  }

  // What is deleted goes with what it makes and every read of it or into it. Whoever read it is told of.
  const deleted = new Set<string>();
  const bereft: { reader: string; port: string; of: string }[] = [];
  for (const id of deleting) {
    const gone = new Set([id, ...resultsOf(next, id).map(result => result.id)]);
    for (const read of next.reads) {
      if (gone.has(read.resource) && !deleting.has(read.operation))
        bereft.push({ reader: read.operation, port: read.port, of: id });
    }
    next.reads = next.reads.filter(read => !gone.has(read.resource) && read.operation !== id);
    next.results = next.results.filter(result => result.operation !== id);
    next.operations = next.operations.filter(operation => operation.id !== id);
    next.versions = next.versions.filter(version => version.id !== id);
    next.externalResources = next.externalResources.filter(resource => resource.id !== id);
    for (const each of gone) deleted.add(each);
  }

  // What each operation reads, port by port, in place of what it read there.
  const scope: ReadScope = {
    content: next,
    batch,
    deleted,
    externalResource: context.externalResource,
    looked: new Map(),
    added,
  };
  const rewritten = new Map<string, Map<string, Read[]>>();
  for (const each of written) {
    const operation = batch.get(each.id);
    if (!operation) continue;
    const readSettings = metadataStore.getReadSettings(operation.operatorType);
    const ports = portsOf(operation, readSettings);
    const portIds = new Set(ports.map(port => port.id));
    // A parameter that the batch's settings took away is read into no more.
    const before = content.operations.find(original => original.id === operation.id);
    if (before && each.settings) {
      const gone = new Set(portsOf(before, readSettings).map(port => port.id));
      for (const id of portIds) gone.delete(id);
      next.reads = next.reads.filter(read => read.operation !== operation.id || !gone.has(read.port));
    }
    for (const [portId, reads] of Object.entries(each.reads ?? {})) {
      const port = ports.find(candidate => candidate.id === portId);
      if (!port) {
        mistaken(each.id, `has no port ${portId}. Its ports are ${[...portIds].join(", ")}.`);
        continue;
      }
      const found = await readsFor(scope, operation, port, reads);
      if ("mistake" in found) {
        mistaken(each.id, found.mistake);
        continue;
      }
      next.reads = [
        ...next.reads.filter(read => read.operation !== operation.id || read.port !== portId),
        ...found.reads,
      ];
      rewritten.set(operation.id, (rewritten.get(operation.id) ?? new Map()).set(portId, found.reads));
    }
  }

  // A new operation that loads a file, or lists a version, reads it: its type requires it. A port the batch gave reads
  // is left alone here: where those reads are wrong, their mistake is said already.
  for (const each of written) {
    const operation = batch.get(each.id);
    if (!operation || !isNew.has(operation.id)) continue;
    const required = metadataStore.getSchema(operation.operatorType)?.required ?? [];
    for (const key of metadataStore.getReadSettings(operation.operatorType).filter(key => required.includes(key))) {
      const port = settingPort(key);
      if ((each.reads?.[port] ?? []).length > 0) continue;
      if (next.reads.some(read => read.operation === operation.id && read.port === port)) continue;
      mistaken(
        each.id,
        key === fileSetting
          ? `reads the file it loads into ${port}: give {"${port}": [{"rid": …, "vno": …, "file": …}]} in its reads.`
          : `reads the version it lists into ${port}: give {"${port}": [{"rid": …, "vno": …}]} in its reads.`
      );
    }
  }

  // A version or an external resource that the batch leaves unread is taken off the workflow.
  const readBefore = new Set(content.reads.map(read => read.resource));
  const readAfter = new Set(next.reads.map(read => read.resource));
  const unread = [...next.versions, ...next.externalResources].filter(
    node => readBefore.has(node.id) && !readAfter.has(node.id)
  );
  const unreadIds = new Set(unread.map(node => node.id));
  next.versions = next.versions.filter(version => !unreadIds.has(version.id));
  next.externalResources = next.externalResources.filter(resource => !unreadIds.has(resource.id));

  // Each operation's id as the batch names it, for its mistakes and its lines.
  const batchIdOf = new Map([...batch].map(([batchId, operation]) => [operation.id, batchId]));
  const named = (id: string) => batchIdOf.get(id) ?? id;
  const circle = cycleIn(next);
  if (circle) {
    mistakes.push(
      `- ${circle.map(named).join(" → ")}: these read one another in a circle. An operation cannot read a result ` +
        "made from its own."
    );
  }
  if (mistakes.length > 0) return { mistakes };

  // The new operations come after the workflow's own, each after those it reads.
  const ordered = inReadingOrder(next).filter(operation => isNew.has(operation.id));
  const newResults = ordered.flatMap(operation => resultsOf(next, operation.id));
  next.operations = [...next.operations.filter(operation => !isNew.has(operation.id)), ...ordered];
  next.results = [...next.results.filter(result => !isNew.has(result.operation)), ...newResults];

  const lines: string[] = [];
  const asked: string[] = [];
  for (const each of written) {
    const operation = batch.get(each.id)!;
    const ports = rewritten.get(operation.id) ?? new Map<string, Read[]>();
    const made = resultsOf(next, operation.id).map(result => result.id);
    lines.push(
      (isNew.has(operation.id)
        ? `- ${each.id} (${operation.operatorType}): added as ${operation.id}, makes ${made.join(", ") || "no result"}`
        : `- ${operation.id} (${operation.operatorType}): changed`) +
        [...ports]
          .map(
            ([port, reads]) => `\n  ${port} reads ${reads.map(read => formatRead(next, read)).join("; ") || "nothing"}`
          )
          .join("")
    );
    asked.push(`${isNew.has(operation.id) ? "Add" : "Change"} ${called(metadataStore, operation)}`);
  }
  for (const id of deleting) {
    const operation = content.operations.find(each => each.id === id);
    const lacking = bereft
      .filter(
        ({ of, reader, port }) => of === id && !next.reads.some(read => read.operation === reader && read.port === port)
      )
      .map(({ reader, port }) => `${named(reader)} now reads nothing into ${port}`);
    lines.push(
      `- ${id}: deleted${operation ? `, with ${count(resultsOf(content, id).length, "result")}` : ""}` +
        (lacking.length > 0 ? `. ${lacking.join("; ")}` : "")
    );
    asked.push(`Delete ${operation ? called(metadataStore, operation) : resourceWords(content, id)}`);
  }
  for (const node of unread)
    lines.push(`- ${node.id} (${resourceWords(content, node.id)}): taken off the workflow, as nothing reads it now`);

  return {
    planned: {
      content: next,
      written: written.map(each => batch.get(each.id)!.id),
      added: added.filter(id => !unreadIds.has(id)),
      reshaped: added.length > 0 || rewritten.size > 0 || deleting.size > 0 || unread.length > 0,
      lines,
      asked,
      adding: isNew.size,
    },
  };
}

/** A version or an external resource of a workflow, in words. */
function resourceWords(content: WorkflowContent, id: string): string {
  const version = content.versions.find(each => each.id === id);
  if (version) return `version ${version.vno} of resource ${version.rid}`;
  const external = content.externalResources.find(each => each.id === id);
  return external ? `the code of ${external.name}` : id;
}
