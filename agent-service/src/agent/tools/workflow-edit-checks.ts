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

// The steps in which a batch of edit_workflow is checked (workflow-edit-batch.ts), each on the copy of the workflow as
// the steps before it left it: what it deletes, the operations it writes, their names and settings, the deletes, what
// each operation reads, what the batch makes needs to read, what nothing reads any more, and circles. A step that finds
// a mistake says it and goes on, so that a batch's answer names every mistake it has.

import type {
  ExternalResourceNode,
  OperationNode,
  Read,
  ResultVersionNode,
  VersionNode,
  WorkflowContent,
} from "../../types/workflow";
import { newOperation } from "../util/workflow-utils";
import { newOperationId, resultIdOf } from "../util/workflow-ids";
import { fileSetting, parameterPort, portsOf, settingPort, versionParametersOf } from "../util/operation-ports";
import { heldValues, holdsValue, invalidSettings, settingProblems } from "../util/operation-validation";
import { cycleIn, inReadingOrder, resultsOf } from "../util/workflow-graph";
import { TOOL_NAME_LIST_OPERATOR_TYPES } from "./operator-tools";
import type { BatchContext, WrittenOperation } from "./workflow-edit-batch";
import { readsFor } from "./workflow-edit-reads";

export /** A batch as it is checked: the workflow before it, the copy it changes, and what the steps found so far. */
interface Checking {
  readonly content: WorkflowContent;
  readonly next: WorkflowContent;
  readonly written: WrittenOperation[];
  readonly deleting: ReadonlySet<string>;
  readonly context: BatchContext;
  /** The operations the batch writes, by the ids the batch names them by. */
  readonly batch: Map<string, OperationNode>;
  /** The ids its new operations have on the workflow. */
  readonly isNew: Set<string>;
  /** The nodes it puts on the workflow, by their ids. */
  readonly added: string[];
  readonly mistakes: string[];
}

export /** A read that lost what it read, as the batch deleted it: the answer says what its operation now reads nothing of. */
interface Bereft {
  reader: string;
  port: string;
  of: string;
}

const has = (nodes: { id: string }[], id: string) => nodes.some(node => node.id === id);

function mistaken(checking: Checking, id: string, why: string): void {
  checking.mistakes.push(`- ${id}: ${why}`);
}

/** What the batch deletes is an operation, a version, a version of a kept result or an external resource of the workflow. */
export function checkDeleted(checking: Checking): void {
  const { next, deleting } = checking;
  for (const id of deleting) {
    const { operations, versions, resultVersions, externalResources } = next;
    if ([operations, versions, resultVersions, externalResources].some(nodes => has(nodes, id))) continue;
    const result = next.results.find(each => each.id === id);
    mistaken(
      checking,
      id,
      result
        ? `is a result, which goes with the operation that makes it: delete ${result.operation} to remove it.`
        : "cannot be deleted: the workflow has nothing of this id."
    );
  }
}

/**
 * The operation each entry of the batch writes: one the workflow has, which an entry without an operatorType names by
 * its id, or a new one, which an entry with an operatorType names by a name that nothing on the workflow has.
 */
export function takeOperations(checking: Checking): void {
  const { next, written, deleting, batch } = checking;
  const { operations, results, resultVersions, versions, externalResources, notes } = next;
  const onWorkflow = new Set(
    [...operations, ...results, ...resultVersions, ...versions, ...externalResources, ...notes].map(node => node.id)
  );
  const seen = new Set<string>();
  for (const each of written) {
    const { id, operatorType } = each;
    if (seen.has(id)) {
      mistaken(checking, id, "is written twice in this batch. Write each operation once.");
      continue;
    }
    seen.add(id);
    if (operatorType !== undefined) {
      addOperation(checking, each, operatorType, onWorkflow);
      continue;
    }
    const existing = operations.find(operation => operation.id === id);
    if (!existing) {
      mistaken(
        checking,
        id,
        onWorkflow.has(id)
          ? "is a resource of the workflow, and a batch writes operations."
          : "is no operation of the workflow, and a new operation needs its operatorType."
      );
    } else if (deleting.has(id)) {
      mistaken(checking, id, "is both written and deleted in this batch. Write a replacement as a new operation.");
    } else batch.set(id, existing);
  }
}

/** A new operation of a type, put on the workflow with its results under an id of its own: the batch names it `id`. */
function addOperation(
  checking: Checking,
  { id, name }: WrittenOperation,
  operatorType: string,
  onWorkflow: ReadonlySet<string>
): void {
  const { next, batch, isNew, added } = checking;
  const { metadataStore } = checking.context;
  if (onWorkflow.has(id)) {
    mistaken(
      checking,
      id,
      has(next.operations, id)
        ? "is an operation of the workflow, and an entry with an operatorType adds a new one. Leave out operatorType " +
            "to change it, or name the new operation by a name that nothing on the workflow has, such as new1."
        : "is the id of something on the workflow. Name a new operation by a name that nothing on the workflow has, " +
            "such as new1."
    );
    return;
  }
  if (!metadataStore.getSchema(operatorType)) {
    mistaken(
      checking,
      id,
      `unknown operator type "${operatorType}". ${TOOL_NAME_LIST_OPERATOR_TYPES} names the types that exist.`
    );
    return;
  }
  // A blank name is none: the operation is then called by its type, as the app calls a new one.
  const operation = newOperation(metadataStore, operatorType, newOperationId(operatorType), name?.trim() || undefined);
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

/**
 * Names and settings. A new operation's settings are its type's defaults, with the batch's over them; one that is
 * there takes the batch's over its own. Either is checked as it will be.
 */
export function writeSettings(checking: Checking): void {
  const { written, batch, isNew } = checking;
  const { metadataStore } = checking.context;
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
      mistaken(checking, each.id, invalidSettings(metadataStore, operation.operatorType, problems));
    // A path written where a version is read: the compiler would refuse it.
    for (const [key, why] of Object.entries(heldValues(settings, readSettings)))
      mistaken(checking, each.id, `${key} ${why}`);
    // A setting that a version is read into, given empty, holds nothing, and is left out.
    for (const key of readSettings) if (!holdsValue(settings[key])) delete settings[key];
    operation.settings = settings;
  }
}

/**
 * What the batch deletes goes, with what it makes and every read of it or into it.
 *
 * @returns the ids of what went, and the reads of it by operations that stay
 */
export function deleteNodes(checking: Checking): { deleted: Set<string>; bereft: Bereft[] } {
  const { next, deleting } = checking;
  const deleted = new Set<string>();
  const bereft: Bereft[] = [];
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
    next.resultVersions = next.resultVersions.filter(version => version.id !== id);
    next.externalResources = next.externalResources.filter(resource => resource.id !== id);
    for (const each of gone) deleted.add(each);
  }
  return { deleted, bereft };
}

/**
 * What each operation reads, port by port, in place of what it read there.
 *
 * @returns the reads the batch gave, by the operation and the port they go into
 */
export async function writeReads(
  checking: Checking,
  deleted: ReadonlySet<string>
): Promise<Map<string, Map<string, Read[]>>> {
  const { content, next, written, batch, added, context } = checking;
  const scope = {
    content: next,
    batch,
    deleted,
    version: context.version,
    externalResource: context.externalResource,
    looked: new Map(),
    lookedVersions: new Map(),
    added,
  };
  const rewritten = new Map<string, Map<string, Read[]>>();
  for (const each of written) {
    const operation = batch.get(each.id);
    if (!operation) continue;
    const readSettings = context.metadataStore.getReadSettings(operation.operatorType);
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
        mistaken(checking, each.id, `has no port ${portId}. Its ports are ${[...portIds].join(", ")}.`);
        continue;
      }
      const found = await readsFor(scope, operation, port, reads);
      if ("mistake" in found) {
        mistaken(checking, each.id, found.mistake);
        continue;
      }
      next.reads = [
        ...next.reads.filter(read => read.operation !== operation.id || read.port !== portId),
        ...found.reads,
      ];
      rewritten.set(operation.id, (rewritten.get(operation.id) ?? new Map()).set(portId, found.reads));
    }
  }
  return rewritten;
}

/**
 * What the batch makes reads what it needs: a new operation that loads a file or lists a version reads it, as its type
 * requires, and a parameter that takes a version, which the batch gives an operation, reads one. What an operation
 * had before the batch is left as it was. A port the batch gave reads is left alone here: where those reads are
 * wrong, their mistake is said already.
 */
export function requireReads(checking: Checking): void {
  const { content, next, written, batch, isNew } = checking;
  const { metadataStore } = checking.context;
  for (const each of written) {
    const operation = batch.get(each.id);
    if (!operation) continue;
    const required = isNew.has(operation.id) ? (metadataStore.getSchema(operation.operatorType)?.required ?? []) : [];
    const before = content.operations.find(original => original.id === operation.id);
    const had = new Set(before ? versionParametersOf(before.settings).map(parameter => parameter.name) : []);
    const needs = [
      ...metadataStore
        .getReadSettings(operation.operatorType)
        .filter(key => required.includes(key))
        .map(key =>
          key === fileSetting
            ? { port: settingPort(key), what: "the file it loads", file: true }
            : { port: settingPort(key), what: "the version it lists", file: false }
        ),
      ...versionParametersOf(operation.settings)
        .filter(parameter => !had.has(parameter.name))
        .map(({ name, inputType }) => ({
          port: parameterPort(name),
          what: `the version of a ${inputType} that its parameter ${name} takes`,
          file: false,
        })),
    ];
    for (const { port, what, file } of needs) {
      if ((each.reads?.[port] ?? []).length > 0) continue;
      if (next.reads.some(read => read.operation === operation.id && read.port === port)) continue;
      const read = file ? '{"rid": …, "vno": …, "file": …}' : '{"rid": …, "vno": …}';
      mistaken(checking, each.id, `reads ${what} into ${port}: give {"${port}": [${read}]} in its reads.`);
    }
  }
}

/**
 * A version, a version of a kept result or an external resource that an operation read before the batch, and that
 * nothing reads after it, is taken off the workflow.
 *
 * @returns those taken off
 */
export function takeOffUnread(checking: Checking): (VersionNode | ResultVersionNode | ExternalResourceNode)[] {
  const { content, next } = checking;
  const readBefore = new Set(content.reads.map(read => read.resource));
  const readAfter = new Set(next.reads.map(read => read.resource));
  const unread = [...next.versions, ...next.resultVersions, ...next.externalResources].filter(
    node => readBefore.has(node.id) && !readAfter.has(node.id)
  );
  const unreadIds = new Set(unread.map(node => node.id));
  next.versions = next.versions.filter(version => !unreadIds.has(version.id));
  next.resultVersions = next.resultVersions.filter(version => !unreadIds.has(version.id));
  next.externalResources = next.externalResources.filter(resource => !unreadIds.has(resource.id));
  return unread;
}

/** No operations read one another in a circle once the batch is made. */
export function checkCycle(checking: Checking): void {
  const circle = cycleIn(checking.next);
  if (!circle) return;
  checking.mistakes.push(
    `- ${circle.map(id => batchIdOf(checking, id)).join(" → ")}: these read one another in a circle. An operation ` +
      "cannot read a result made from its own."
  );
}

/** The new operations come after the workflow's own, each after those it reads, and their results likewise. */
export function orderNew(checking: Checking): void {
  const { next, isNew } = checking;
  const ordered = inReadingOrder(next).filter(operation => isNew.has(operation.id));
  const newResults = ordered.flatMap(operation => resultsOf(next, operation.id));
  next.operations = [...next.operations.filter(operation => !isNew.has(operation.id)), ...ordered];
  next.results = [...next.results.filter(result => !isNew.has(result.operation)), ...newResults];
}

/** An operation's id as the batch names it, for its mistakes and its lines. */
export function batchIdOf(checking: Checking, id: string): string {
  for (const [batchId, operation] of checking.batch) if (operation.id === id) return batchId;
  return id;
}
