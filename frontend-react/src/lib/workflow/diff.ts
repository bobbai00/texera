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

// What changed between two states of a workflow, in the terms a person reads it: the operations added, removed and
// changed (setting by setting), the resources put on it and taken off, the results kept, the reads, the comments and
// the settings. Everything is matched by its id, and what is in it is compared as JSON, whatever order its keys are
// in. Where a node stands is not a change: moving one changes nothing that is read or made.

import type {
  ExternalResourceNode,
  Note,
  OperationNode,
  Point,
  Read,
  ResultNode,
  VersionNode,
  WorkflowContent,
} from "./model";

/** One value that changed: a setting of an operation, a setting of the workflow, or one of an operation's own. */
export interface ValueChange {
  key: string;
  before: unknown;
  after: unknown;
}

export interface OperationChange {
  /** The operation as it is after. */
  operation: OperationNode;
  /** Its settings that changed, as its JSON schema names them. */
  settings: ValueChange[];
  /** The operation's own values that changed, such as its name, whether it is disabled, and its ports. */
  fields: ValueChange[];
}

/** A resource that is put on a workflow: a version or an external resource. */
export type PutResource = VersionNode | ExternalResourceNode;

export interface WorkflowDiff {
  /** What was compared: the changes lead from before to after. */
  before: WorkflowContent;
  after: WorkflowContent;
  added: OperationNode[];
  removed: OperationNode[];
  changed: OperationChange[];
  /** The versions and external resources put on the workflow, and those taken off. */
  put: PutResource[];
  takenOff: PutResource[];
  /** The results whose keeping changed, as they are after. */
  kept: ResultNode[];
  addedReads: Read[];
  removedReads: Read[];
  notes: { added: Note[]; removed: Note[]; changed: Note[] };
  settings: ValueChange[];
}

/** How something on the canvas differs from what it is compared with. */
export type Mark = "added" | "removed" | "changed";

/** How each node and each read that is drawn differs, by its id. What did not change has no mark. */
export type Marks = Record<string, Mark>;

// Neither is the user's change: the backend sets an operation's version to its build, and its place is not read.
const notChanges = new Set(["id", "operatorType", "settings", "operatorVersion", "position"]);

export function diffContent(before: WorkflowContent, after: WorkflowContent): WorkflowDiff {
  const beforeOperations = byId(before.operations);
  const afterOperations = byId(after.operations);
  const changed: OperationChange[] = [];
  for (const operation of after.operations) {
    const old = beforeOperations.get(operation.id);
    if (!old) continue;
    const settings = valueChanges(old.settings, operation.settings);
    const fields = valueChanges(ownValues(old), ownValues(operation));
    if (settings.length + fields.length > 0) changed.push({ operation, settings, fields });
  }
  const beforePut: PutResource[] = [...before.versions, ...before.externalResources];
  const afterPut: PutResource[] = [...after.versions, ...after.externalResources];
  const beforeResults = byId(before.results);
  const beforeReads = byId(before.reads);
  const afterReads = byId(after.reads);
  const beforeNotes = byId(before.notes);
  const afterNotes = byId(after.notes);
  return {
    before,
    after,
    added: after.operations.filter(operation => !beforeOperations.has(operation.id)),
    removed: before.operations.filter(operation => !afterOperations.has(operation.id)),
    changed,
    put: afterPut.filter(node => !beforePut.some(other => other.id === node.id && sameResource(other, node))),
    takenOff: beforePut.filter(node => !afterPut.some(other => other.id === node.id && sameResource(other, node))),
    kept: after.results.filter(result => {
      const old = beforeResults.get(result.id);
      return old ? old.kept !== result.kept : result.kept;
    }),
    addedReads: after.reads.filter(read => !sameValue(read, beforeReads.get(read.id))),
    removedReads: before.reads.filter(read => !sameValue(read, afterReads.get(read.id))),
    notes: {
      added: after.notes.filter(note => !beforeNotes.has(note.id)),
      removed: before.notes.filter(note => !afterNotes.has(note.id)),
      changed: after.notes.filter(note => {
        const old = beforeNotes.get(note.id);
        return old !== undefined && !sameValue(old.comments, note.comments);
      }),
    },
    settings: valueChanges(before.settings, after.settings),
  };
}

export function isUnchanged(diff: WorkflowDiff): boolean {
  return summaryOf(diff)[0] === noChange;
}

const noChange = "No change";

/** The changes in a few words each, most telling first, such as ["Added Sort", "Changed Filter"]. */
export function summaryOf(diff: WorkflowDiff): string[] {
  const { added, removed, changed, put, takenOff, kept, addedReads, removedReads, notes, settings } = diff;
  const phrases = [
    named("Added", added.map(nameOf)),
    named("Removed", removed.map(nameOf)),
    named(
      "Changed",
      changed.map(change => nameOf(change.operation))
    ),
    counted("Put on", put.length, "resource"),
    counted("Took off", takenOff.length, "resource"),
    counted("Added", addedReads.length, "read"),
    counted("Removed", removedReads.length, "read"),
    counted("Changed the keeping of", kept.length, "result"),
    counted("Added", notes.added.length, "comment"),
    counted("Removed", notes.removed.length, "comment"),
    counted("Changed", notes.changed.length, "comment"),
    settings.length > 0 ? "Changed the settings" : undefined,
  ].filter(phrase => phrase !== undefined);
  return phrases.length > 0 ? phrases : [noChange];
}

/**
 * What to draw to show the changes: the workflow after them, with what they removed put back where it was, so that it
 * can be drawn as removed: the operations with the results they made, the resources and the reads.
 */
export function shownWith(diff: WorkflowDiff): WorkflowContent {
  const { before, after, removed, takenOff, removedReads } = diff;
  const gone = new Set(removed.map(operation => operation.id));
  const off = new Set(takenOff.map(node => node.id));
  const unread = new Set(removedReads.map(read => read.id));
  return {
    ...after,
    versions: [
      ...after.versions.filter(node => !off.has(node.id)),
      ...before.versions.filter(node => off.has(node.id)),
    ],
    externalResources: [
      ...after.externalResources.filter(node => !off.has(node.id)),
      ...before.externalResources.filter(node => off.has(node.id)),
    ],
    results: [...after.results, ...before.results.filter(result => gone.has(result.operation))],
    operations: [...after.operations, ...removed],
    reads: [...after.reads.filter(read => !unread.has(read.id)), ...removedReads],
  };
}

/** How each node and read that shownWith() draws differs. */
export function marksOf(diff: WorkflowDiff): Marks {
  const marks: Marks = {};
  const mark = (ids: string[], how: Mark) => ids.forEach(id => (marks[id] = how));
  const gone = new Set(diff.removed.map(operation => operation.id));
  mark(
    diff.addedReads.map(read => read.id),
    "added"
  );
  mark(
    diff.removedReads.map(read => read.id),
    "removed"
  );
  mark(
    diff.put.map(node => node.id),
    "added"
  );
  mark(
    diff.takenOff.map(node => node.id),
    "removed"
  );
  mark(
    diff.kept.map(result => result.id),
    "changed"
  );
  mark(
    diff.changed.map(change => change.operation.id),
    "changed"
  );
  mark(
    diff.added.map(operation => operation.id),
    "added"
  );
  const made = new Set(diff.added.map(operation => operation.id));
  mark(
    diff.after.results.filter(result => made.has(result.operation)).map(result => result.id),
    "added"
  );
  mark(
    diff.removed.map(operation => operation.id),
    "removed"
  );
  mark(
    diff.before.results.filter(result => gone.has(result.operation)).map(result => result.id),
    "removed"
  );
  return marks;
}

/** Whether two JSON values are the same, whatever order their keys are in. A key that is undefined is absent. */
export function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    return (
      Array.isArray(a) &&
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((each, index) => sameValue(each, b[index]))
    );
  }
  const [left, right] = [a as Record<string, unknown>, b as Record<string, unknown>];
  return [...new Set([...Object.keys(left), ...Object.keys(right)])].every(key => sameValue(left[key], right[key]));
}

/**
 * Whether two states of a workflow are the same but for where their nodes stand, as the backend tells whether a save
 * makes a version (WorkflowContents.differBeyondPlaces): nodes and reads are matched by their ids, whatever order a list
 * has them in.
 */
export function sameButPlaces(a: WorkflowContent, b: WorkflowContent): boolean {
  return sameValue(unplaced(a), unplaced(b));
}

/** A workflow with every node at the same place and each list in the order of its ids, so that comparing it compares
 * all but places. */
function unplaced(content: WorkflowContent): WorkflowContent {
  const origin: Point = { x: 0, y: 0 };
  const byId = <T extends { id: string }>(nodes: T[]) =>
    nodes.toSorted((one, other) => (one.id < other.id ? -1 : one.id > other.id ? 1 : 0));
  const at = <T extends { id: string; position: Point }>(nodes: T[]) =>
    byId(nodes).map(node => ({ ...node, position: origin }));
  return {
    ...content,
    versions: at(content.versions),
    externalResources: at(content.externalResources),
    results: at(content.results),
    operations: at(content.operations),
    reads: byId(content.reads),
    notes: at(content.notes),
  };
}

/**
 * The name an operation goes by in the summary of what a version changed, which knows no operator type: the one it
 * was given, or else its type's id. The canvas and the list of changes name it by its type's name where it has none.
 */
export function nameOf(operation: Pick<OperationNode, "name" | "operatorType">): string {
  return operation.name || operation.operatorType;
}

/** Whether two resources put on a workflow are the same, wherever they stand. */
function sameResource(a: PutResource, b: PutResource): boolean {
  return sameValue({ ...a, position: undefined }, { ...b, position: undefined });
}

function valueChanges(before: object = {}, after: object = {}): ValueChange[] {
  const [left, right] = [before as Record<string, unknown>, after as Record<string, unknown>];
  return [...new Set([...Object.keys(left), ...Object.keys(right)])]
    .sort()
    .filter(key => !sameValue(left[key], right[key]))
    .map(key => ({ key, before: left[key], after: right[key] }));
}

/** An operation's own values, which a person changes: not its id, its type, its settings, its build or its place. */
function ownValues(operation: OperationNode): Record<string, unknown> {
  return Object.fromEntries(Object.entries(operation).filter(([key]) => !notChanges.has(key)));
}

function byId<T extends { id: string }>(items: T[]): Map<string, T> {
  return new Map(items.map(item => [item.id, item]));
}

/** "Added Sort", "Added Sort and Filter", or "Added 3 operations". Nothing for no operations. */
function named(verb: string, names: string[]): string | undefined {
  if (names.length === 0) return undefined;
  if (names.length <= 2) return `${verb} ${names.join(" and ")}`;
  return `${verb} ${names.length} operations`;
}

/** "Added a read", or "Added 3 reads". Nothing for none. */
function counted(verb: string, count: number, noun: string): string | undefined {
  if (count === 0) return undefined;
  return count === 1 ? `${verb} a ${noun}` : `${verb} ${count} ${noun}s`;
}
