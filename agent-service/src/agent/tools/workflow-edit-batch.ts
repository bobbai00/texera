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
// nothing but its mistakes, every one of them, so that the model fixes them in one more call. It is checked in steps
// (workflow-edit-checks.ts), each on the copy as the steps before it left it.

import type { ExternalResource, Version } from "../../api/v1/gen";
import type { ExternalResourceNode, OperationNode, Read, VersionNode, WorkflowContent } from "../../types/workflow";
import { resultsOf } from "../util/workflow-graph";
import type { WorkflowSystemMetadata } from "../util/workflow-system-metadata";
import { formatRead } from "./tools-utility";
import type { WrittenRead } from "./workflow-edit-reads";
import {
  batchIdOf,
  checkCycle,
  checkDeleted,
  deleteNodes,
  orderNew,
  requireReads,
  takeOffUnread,
  takeOperations,
  writeReads,
  writeSettings,
  type Bereft,
  type Checking,
} from "./workflow-edit-checks";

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
  /** A line for each operation, version or external resource it adds, changes, deletes or takes off, for the person
   *  asked. */
  asked: string[];
  /** How many operations it adds. */
  adding: number;
}

export interface BatchContext {
  metadataStore: WorkflowSystemMetadata;
  /**
   * Version `vno` of the dataset or the model `rid`, as the person may read it: a version a read names is one they
   * may read. It throws, in words, when there is none they may read.
   */
  version: (rid: number, vno: number) => Promise<Version>;
  /** The external resource `rid`, as the person may read it. Without it, no code is read into an operation. */
  externalResource?: (rid: number) => Promise<ExternalResource>;
}

const count = (many: number, one: string) => `${many} ${one}${many === 1 ? "" : "s"}`;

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
  const checking: Checking = {
    content,
    next: structuredClone(content),
    written: args.operations ?? [],
    deleting: new Set(args.delete ?? []),
    context,
    batch: new Map(),
    isNew: new Set(),
    added: [],
    mistakes: [],
  };
  checkDeleted(checking);
  takeOperations(checking);
  writeSettings(checking);
  const { deleted, bereft } = deleteNodes(checking);
  const rewritten = await writeReads(checking, deleted);
  requireReads(checking);
  const unread = takeOffUnread(checking);
  checkCycle(checking);
  if (checking.mistakes.length > 0) return { mistakes: checking.mistakes };
  orderNew(checking);
  return { planned: plannedOf(checking, rewritten, bereft, unread) };
}

/** The checked batch, with a line for each thing it does: for the model, and for the person asked. */
function plannedOf(
  checking: Checking,
  rewritten: Map<string, Map<string, Read[]>>,
  bereft: Bereft[],
  unread: (VersionNode | ExternalResourceNode)[]
): PlannedBatch {
  const { content, next, written, deleting, batch, isNew, added } = checking;
  const { metadataStore } = checking.context;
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
      .map(({ reader, port }) => `${batchIdOf(checking, reader)} now reads nothing into ${port}`);
    lines.push(
      `- ${id}: deleted${operation ? `, with ${count(resultsOf(content, id).length, "result")}` : ""}` +
        (lacking.length > 0 ? `. ${lacking.join("; ")}` : "")
    );
    asked.push(`Delete ${operation ? called(metadataStore, operation) : resourceWords(content, id)}`);
  }
  for (const node of unread) {
    lines.push(`- ${node.id} (${resourceWords(content, node.id)}): taken off the workflow, as nothing reads it now`);
    asked.push(`Take off ${resourceWords(content, node.id)}, which nothing reads now`);
  }
  return {
    content: next,
    written: written.map(each => batch.get(each.id)!.id),
    added,
    reshaped: added.length > 0 || rewritten.size > 0 || deleting.size > 0 || unread.length > 0,
    lines,
    asked,
    adding: isNew.size,
  };
}

/** An operation as a person knows it: its name on the canvas, with its type's where that says more. */
function called(metadataStore: WorkflowSystemMetadata, operation: OperationNode): string {
  const type = metadataStore.getAdditionalMetadata(operation.operatorType)?.userFriendlyName;
  const name = operation.name?.trim();
  return name && type && name !== type ? `${name} (${type})` : name || type || operation.operatorType;
}

/** A version, a version of a kept result or an external resource of a workflow, in words. */
function resourceWords(content: WorkflowContent, id: string): string {
  const version = content.versions.find(each => each.id === id);
  if (version) return `version ${version.vno} of resource ${version.rid}`;
  const kept = content.resultVersions.find(each => each.id === id);
  if (kept) return `version ${kept.vno} of kept result ${kept.rid}`;
  const external = content.externalResources.find(each => each.id === id);
  return external ? `the code of ${external.name}` : id;
}
