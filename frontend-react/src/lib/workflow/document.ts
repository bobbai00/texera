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

// The workflow being edited, as a Yjs document, so that several people can edit it at once and each of them can
// undo their own changes. Everything on the canvas is read and changed through this module; nothing else touches
// the Yjs types. The shared editing service fills the document from the saved workflow and saves what it holds
// (readContent, writeContent); the app changes it (WorkflowDocument). A change that would break a rule of the
// workflow's shape (rules.ts) is refused, wherever it comes from: here, before it is made, and in the room, where
// the part of a change that breaks one all the same, as two made at once can, is taken back (keepRules).
//
// How much of a change is kept when two people change the same thing at once:
//   nodes, reads, places          one by one: adding, moving or removing one leaves the others
//   an operation's settings       one by one: two people changing different settings both keep their change
//   an operation's code           letter by letter: two people typing in one piece of code both keep their typing
//   the comments of a note        one by one: two people commenting at once both keep their comment

import * as Y from "yjs";
import { codeLanguage, codeProperty } from "./code";
import { sameValue } from "./diff";
import {
  emptyContent,
  emptyPiece,
  type ExternalResourceNode,
  type Note,
  type NoteComment,
  type OperationNode,
  type Point,
  placesOf,
  type Read,
  type ResultNode,
  type ResultVersionNode,
  type VersionNode,
  type WorkflowContent,
  type WorkflowPiece,
  type WorkflowSettings,
} from "./model";
import { kindOfPort } from "./resources";
import { type BrokenRule, brokenRules, changeProblem, newlyBroken } from "./rules";

/** The parts of an operation that are changed as a whole. Its settings are changed with setSetting. */
export type OperationPatch = Partial<Pick<OperationNode, "name" | "disabled" | "operatorVersion">>;

/** Which comment of a note: the one its author made at that moment. */
export type CommentRef = Pick<NoteComment, "creatorID" | "creationTime">;

/** Whether there is a change of this user's to undo or to redo. */
export interface History {
  canUndo: boolean;
  canRedo: boolean;
}

/** The last change the room refused, and why: every canvas in the room says so. */
export interface RefusedChange {
  message: string;
  /** When, in epoch milliseconds, by the room's clock. */
  at: number;
}

/** A node as the document keeps it: its place is kept apart, so that moving it and changing it never clash. */
type Unplaced<T> = Omit<T, "position">;

/** Where each part of a workflow is kept in a Yjs document. */
function partsOf(doc: Y.Doc) {
  return {
    versions: doc.getMap<Unplaced<VersionNode>>("versions"),
    externalResources: doc.getMap<Unplaced<ExternalResourceNode>>("externalResources"),
    results: doc.getMap<Unplaced<ResultNode>>("results"),
    resultVersions: doc.getMap<Unplaced<ResultVersionNode>>("resultVersions"),
    /** Each operation as a map, its settings as a map in it, and its code as text in that. */
    operations: doc.getMap<Y.Map<unknown>>("operations"),
    reads: doc.getMap<Read>("reads"),
    /** Each note as a map, its comments as an array in it. */
    notes: doc.getMap<Y.Map<unknown>>("notes"),
    /** The place of every node, by its id. */
    positions: doc.getMap<Point>("positions"),
    settings: doc.getMap<unknown>("settings"),
  };
}

const origin: Point = { x: 0, y: 0 };

/** The workflow a Yjs document holds, as it is saved: each part in the order of its ids. */
export function readContent(doc: Y.Doc): WorkflowContent {
  const parts = partsOf(doc);
  const placed = <T>(node: T & { id: string }) => ({ ...node, position: parts.positions.get(node.id) ?? origin });
  const values = <T>(map: Y.Map<T>) =>
    [...map.keys()]
      .sort()
      .map(id => (map.get(id) instanceof Y.Map ? (map.get(id) as Y.Map<unknown>).toJSON() : map.get(id)) as T);
  return {
    versions: values(parts.versions).map(placed),
    externalResources: values(parts.externalResources).map(placed),
    results: values(parts.results).map(placed),
    resultVersions: values(parts.resultVersions).map(placed),
    operations: values(parts.operations as Y.Map<unknown>).map(each => placed(each as Unplaced<OperationNode>)),
    reads: values(parts.reads),
    notes: values(parts.notes as Y.Map<unknown>).map(each => placed(each as Unplaced<Note>)),
    settings: { ...emptyContent.settings, ...(parts.settings.toJSON() as Partial<WorkflowSettings>) },
  };
}

/** What a change that fills a document is made by: it starts what the room keeps to the rules from (keepRules). */
const filling = Symbol("filling");

/**
 * Puts a saved workflow into a Yjs document, in place of what it holds. It is nobody's change to undo.
 *
 * Each filling starts a lineage. Two documents filled from the same saved workflow hold the same workflow, but
 * Yjs cannot know that: bringing them together keeps one filling's nodes or the other's by chance, and with the
 * loser goes whatever was changed in it. So a document is only ever brought together with documents of its own
 * lineage, which lineageOf() names.
 */
export function writeContent(doc: Y.Doc, content: WorkflowContent): void {
  const parts = partsOf(doc);
  doc.transact(() => {
    doc.getMap<string>("room").set("lineage", crypto.randomUUID());
    for (const map of Object.values(parts)) map.clear();
    fill(parts, content);
    for (const [key, value] of Object.entries(content.settings)) parts.settings.set(key, value);
  }, filling);
}

/** Puts a piece of a workflow into a document's parts, beside what they hold. */
function fill(parts: ReturnType<typeof partsOf>, piece: Partial<WorkflowPiece>): void {
  for (const node of piece.versions ?? []) parts.versions.set(node.id, withoutPlace(node));
  for (const node of piece.externalResources ?? []) parts.externalResources.set(node.id, withoutPlace(node));
  for (const node of piece.results ?? []) parts.results.set(node.id, withoutPlace(node));
  for (const node of piece.resultVersions ?? []) parts.resultVersions.set(node.id, withoutPlace(node));
  for (const operation of piece.operations ?? []) parts.operations.set(operation.id, sharedOperation(operation));
  for (const read of piece.reads ?? []) parts.reads.set(read.id, read);
  for (const note of piece.notes ?? []) parts.notes.set(note.id, sharedNote(note));
  for (const [id, position] of Object.entries(placesOf(emptyPieceOf(piece)))) parts.positions.set(id, position);
}

/** A piece with every part, those it leaves out empty. */
function emptyPieceOf(piece: Partial<WorkflowPiece>): WorkflowPiece {
  return { ...emptyPiece, ...piece };
}

/**
 * Makes in a document the changes that turn one workflow into another, and only those, as one change: what anyone
 * else changed in the document since `base` was read stays, unless they changed the very same thing. This is how
 * someone who is not in the room changes the workflow, as an agent does: it reads what the room holds, changes its
 * own copy, and gives back what it started from with what it made of it. Code is retyped where it differs, a note's
 * comments are changed one by one, and what someone else removed meanwhile stays removed: a node, a read, a place, a
 * comment. It checks no rule: refusalOf() says whether the room takes it.
 */
export function applyChanges(doc: Y.Doc, base: WorkflowContent, next: WorkflowContent, by?: unknown): void {
  const parts = partsOf(doc);
  doc.transact(() => {
    changeEntries(parts.versions, unplaced(base.versions), unplaced(next.versions));
    changeEntries(parts.externalResources, unplaced(base.externalResources), unplaced(next.externalResources));
    changeEntries(parts.results, unplaced(base.results), unplaced(next.results));
    changeEntries(parts.resultVersions, unplaced(base.resultVersions), unplaced(next.resultVersions));
    changeEntries(parts.reads, byId(base.reads), byId(next.reads));
    changeEntries(parts.positions, placesOf(base), placesOf(next));
    const before = new Map(base.operations.map(operation => [operation.id, operation]));
    for (const id of before.keys())
      if (!next.operations.some(operation => operation.id === id)) parts.operations.delete(id);
    for (const operation of next.operations) {
      const was = before.get(operation.id);
      const shared = parts.operations.get(operation.id);
      if (!was) parts.operations.set(operation.id, sharedOperation(operation));
      else if (shared) changeOperation(shared, was, operation);
    }
    const notesBefore = unplaced(base.notes);
    for (const id of Object.keys(notesBefore)) if (!next.notes.some(note => note.id === id)) parts.notes.delete(id);
    for (const [id, note] of Object.entries(unplaced(next.notes))) {
      const was = notesBefore[id];
      const shared = parts.notes.get(id);
      if (!was) parts.notes.set(id, sharedNote({ ...note, position: origin }));
      else if (shared) changeNote(shared, was, note);
    }
    changeEntries(parts.settings, { ...base.settings }, { ...next.settings });
  }, by);
}

/**
 * Why the room would refuse the changes that turn `base` into `next`, made in a document as it is now (applyChanges):
 * the first rule of the workflow's shape that they would break (rules.ts). None where it would take them. Both are in
 * the shape the rules read (formProblem). The document is not changed.
 */
export function refusalOf(doc: Y.Doc, base: WorkflowContent, next: WorkflowContent): string | undefined {
  const trial = new Y.Doc();
  Y.applyUpdate(trial, Y.encodeStateAsUpdate(doc));
  applyChanges(trial, base, next);
  const problem = changeProblem(readContent(doc), readContent(trial));
  trial.destroy();
  return problem;
}

/** What takes back a change that breaks a rule, so that it does not take back its own, and says why. */
const keeper = Symbol("keeper");

/**
 * Keeps a document to the rules of the workflow's shape, as the room does for everyone in it: the part of a change
 * that breaks one, whoever made it, is taken back at once (takenBack), and the room says why (WorkflowDocument.refused).
 * Each person's canvas offers no such change, but two changes made at once can break one together, as two reads that
 * close a cycle between them, and what someone changed while their connection was down comes back as one change.
 * `by` is what a change that takes one back is made by, so that whoever keeps the document can tell it from anyone's.
 * Returns what stops it.
 */
export function keepRules(doc: Y.Doc, by: unknown = keeper): () => void {
  // The workflow as it last kept the rules, and the rules it broke all the same, as a workflow saved so may.
  let good = readContent(doc);
  let goodBreaks = brokenRules(good);
  const guard = (transaction: Y.Transaction) => {
    if (transaction.origin === by) return;
    const now = readContent(doc);
    const nowBreaks = brokenRules(now);
    const broken = transaction.origin === filling ? [] : newlyBroken(good, now, goodBreaks, nowBreaks);
    if (broken.length > 0) {
      doc.transact(() => {
        applyChanges(doc, now, takenBack(good, now, broken));
        refuse(doc, broken[0].words);
      }, by);
    }
    good = broken.length > 0 ? readContent(doc) : now;
    goodBreaks = broken.length > 0 ? brokenRules(good) : nowBreaks;
  };
  doc.on("afterTransaction", guard);
  return () => doc.off("afterTransaction", guard);
}

/**
 * A workflow as it is now, with the part of its change since `before` that breaks rules taken back: each node and edge
 * a broken rule names is made what it was before, with what cannot be without it, an operation's results and the reads
 * of and into what is taken back. Everything else stays as it is now. Where that still breaks a rule anew, or a rule
 * names nothing to take back, the whole workflow is made what it was.
 */
function takenBack(before: WorkflowContent, now: WorkflowContent, broken: BrokenRule[]): WorkflowContent {
  if (broken.some(rule => rule.by.length === 0)) return before;
  const ids = new Set(broken.flatMap(rule => rule.by));
  for (const result of [...before.results, ...now.results]) if (ids.has(result.operation)) ids.add(result.id);
  for (const read of [...before.reads, ...now.reads]) {
    if (ids.has(read.operation) || ids.has(read.resource)) ids.add(read.id);
  }
  const part = <T extends { id: string }>(was: T[], is: T[]) => [
    ...is.filter(node => !ids.has(node.id)),
    ...was.filter(node => ids.has(node.id)),
  ];
  const taken: WorkflowContent = {
    versions: part(before.versions, now.versions),
    externalResources: part(before.externalResources, now.externalResources),
    results: part(before.results, now.results),
    resultVersions: part(before.resultVersions, now.resultVersions),
    operations: part(before.operations, now.operations),
    reads: part(before.reads, now.reads),
    notes: part(before.notes, now.notes),
    settings: now.settings,
  };
  return newlyBroken(before, taken).length === 0 ? taken : before;
}

/** Says in a document that a change was refused, and why, for every canvas in the room to show. */
export function refuse(doc: Y.Doc, message: string): void {
  const refused: RefusedChange = { message, at: Date.now() };
  doc.transact(() => doc.getMap<unknown>("room").set("refused", refused), keeper);
}

/** The last change refused in a document, if any was. */
function refusedChangeOf(doc: Y.Doc): RefusedChange | undefined {
  return doc.getMap<unknown>("room").get("refused") as RefusedChange | undefined;
}

/** The filling that a document's content came from. Undefined for a document that was never filled. */
export function lineageOf(doc: Y.Doc): string | undefined {
  return doc.getMap<string>("room").get("lineage");
}

/**
 * How far a document has come: everything put into it and everything taken out of it, as a mark to compare
 * another document against.
 */
export function progressOf(doc: Y.Doc): string {
  return btoa(String.fromCharCode(...Y.encodeSnapshot(Y.snapshot(doc))));
}

/** Whether a document is exactly as far as a mark: nothing was put into it or taken out of it since. */
export function isAt(doc: Y.Doc, progress: string): boolean {
  const mark = Y.decodeSnapshot(Uint8Array.from(atob(progress), character => character.charCodeAt(0)));
  return Y.equalSnapshots(Y.snapshot(doc), mark);
}

export class WorkflowDocument {
  readonly doc: Y.Doc;
  private readonly parts: ReturnType<typeof partsOf>;
  private readonly undoManager: Y.UndoManager;
  private readonly listeners = new Set<() => void>();
  private cachedContent: WorkflowContent | undefined;
  private cachedHistory: History = { canUndo: false, canRedo: false };

  constructor(doc = new Y.Doc()) {
    this.doc = doc;
    this.parts = partsOf(doc);
    // Only this user's own changes are undone: they are the ones made with this document as their origin.
    this.undoManager = new Y.UndoManager(Object.values(this.parts), {
      trackedOrigins: new Set([this]),
      captureTimeout: 300,
    });
    doc.on("update", this.changed);
    this.undoManager.on("stack-item-added", this.changed);
    this.undoManager.on("stack-item-popped", this.changed);
    this.undoManager.on("stack-cleared", this.changed);
  }

  /** Calls listener whenever the content or the history changes, by this user or by anyone else. */
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** The workflow as it is saved. The same object is returned until something changes. */
  content = (): WorkflowContent => (this.cachedContent ??= readContent(this.doc));

  history = (): History => this.cachedHistory;

  /** The last change the room refused: the canvas says why. */
  refused = (): RefusedChange | undefined => refusedChangeOf(this.doc);

  /**
   * The code of an operation that is written as code, as text that several people can type in at once. The code
   * editor changes it directly; those changes are undone in the code editor, not on the canvas.
   */
  code(operationId: string): Y.Text | undefined {
    const code = this.settingsOf(operationId)?.get(codeProperty);
    return code instanceof Y.Text ? code : undefined;
  }

  /**
   * Types into an operation's code at a place, as when a parameter is declared in it from the operation's settings.
   * Unlike what is typed in the code editor, it is undone with the canvas's changes.
   */
  typeCode(operationId: string, offset: number, text: string): void {
    const code = this.code(operationId);
    if (code) this.change(() => code.insert(offset, text));
  }

  /**
   * Puts a piece on the workflow: an operation with its results and what it reads, a resource, what is pasted, a
   * note. Returns why it is refused, if it would break a rule (rules.ts), and then adds nothing.
   */
  add(piece: Partial<WorkflowPiece>): string | undefined {
    const before = this.content();
    const whole = emptyPieceOf(piece);
    const after = Object.fromEntries(
      Object.entries(before).map(([key, value]) =>
        key === "settings"
          ? [key, value]
          : [key, [...(value as unknown[]), ...(whole[key as keyof WorkflowPiece] as unknown[])]]
      )
    ) as unknown as WorkflowContent;
    const problem = changeProblem(before, after);
    if (problem === undefined) this.change(() => fill(this.parts, whole));
    return problem;
  }

  /** Draws a "reads" edge. Returns why it is refused, if it would break a rule, and then draws nothing. */
  read(read: Read): string | undefined {
    return this.add({ reads: [read] });
  }

  /**
   * Removes nodes and edges by their ids, with everything that cannot be without them: an operation with its results,
   * and a node with every read of it and into it. A result goes only with its operation.
   */
  remove(ids: readonly string[]): void {
    const content = this.content();
    const gone = new Set(ids.filter(id => !this.parts.results.has(id)));
    for (const result of content.results) if (gone.has(result.operation)) gone.add(result.id);
    const reads = content.reads.filter(
      read => gone.has(read.id) || gone.has(read.resource) || gone.has(read.operation)
    );
    if (gone.size === 0) return;
    this.change(() => {
      for (const read of reads) this.parts.reads.delete(read.id);
      for (const id of gone) {
        for (const part of [
          this.parts.versions,
          this.parts.externalResources,
          this.parts.results,
          this.parts.resultVersions,
          this.parts.operations,
          this.parts.notes,
        ] as Y.Map<unknown>[]) {
          part.delete(id);
        }
        this.parts.positions.delete(id);
      }
    });
  }

  /** Moves nodes to new places, each by its id. */
  move(places: Record<string, Point>): void {
    const placed = Object.entries(places).filter(([id, place]) => !sameValue(this.parts.positions.get(id), place));
    if (placed.length === 0) return;
    this.change(() => {
      for (const [id, place] of placed) if (this.parts.positions.has(id)) this.parts.positions.set(id, place);
    });
  }

  /** Adds a comment at the end of a note. */
  addComment(noteId: string, comment: NoteComment): void {
    const comments = this.commentsOf(noteId);
    if (comments) this.change(() => comments.push([comment]));
  }

  /** Changes what a comment says. Who made it, and when, stays. */
  editComment(noteId: string, ref: CommentRef, content: string): void {
    const comments = this.commentsOf(noteId);
    const index = comments ? indexOf(comments, ref) : -1;
    if (!comments || index < 0) return;
    this.change(() => {
      const comment = comments.get(index);
      comments.delete(index);
      comments.insert(index, [{ ...comment, content }]);
    });
  }

  /** Removes a comment. A note whose last comment goes goes with it. */
  removeComment(noteId: string, ref: CommentRef): void {
    const comments = this.commentsOf(noteId);
    const index = comments ? indexOf(comments, ref) : -1;
    if (!comments || index < 0) return;
    this.change(() => {
      comments.delete(index);
      if (comments.length === 0) {
        this.parts.notes.delete(noteId);
        this.parts.positions.delete(noteId);
      }
    });
  }

  /**
   * Sets one setting of an operation, or clears it. Someone else's change to another setting at the same moment
   * stays. A port the setting gave the operation goes with what is read into it, as when a parameter that took a
   * version no longer does. The code of an operation is not set here: it is typed into, through code().
   */
  setSetting(operationId: string, key: string, value: unknown): void {
    const settings = this.settingsOf(operationId);
    const operation = this.content().operations.find(each => each.id === operationId);
    if (!settings || !operation || settings.get(key) instanceof Y.Text) return;
    const changed = { ...operation, settings: { ...operation.settings, [key]: value } };
    const gone = this.content().reads.filter(
      read =>
        read.operation === operationId &&
        kindOfPort(operation, read.port) !== undefined &&
        kindOfPort(changed, read.port) === undefined
    );
    this.change(() => {
      if (value === undefined) settings.delete(key);
      else settings.set(key, value);
      for (const read of gone) this.parts.reads.delete(read.id);
    });
  }

  /**
   * Changes an operation's name, or turns it on or off. One that is on keeps no `disabled`, as a new one has none, so
   * that turning it off and on again changes nothing.
   */
  patchOperation(operationId: string, patch: OperationPatch): void {
    const operation = this.parts.operations.get(operationId);
    if (!operation) return;
    this.change(() => {
      for (const [key, value] of Object.entries({
        ...patch,
        ...(patch.disabled === false && { disabled: undefined }),
      })) {
        if (value === undefined) operation.delete(key);
        else operation.set(key, value);
      }
    });
  }

  /** Whether a result is kept when the workflow is executed. */
  keep(resultId: string, kept: boolean): void {
    const result = this.parts.results.get(resultId);
    if (result && result.kept !== kept) this.change(() => this.parts.results.set(resultId, { ...result, kept }));
  }

  /**
   * Puts a whole workflow in place of what is there, as when an earlier version is restored: one step to undo, and one
   * change to everyone else. Only what differs is changed, so that someone changing a part that is the same keeps
   * their change, and code that differs is retyped where it differs, so that whoever has it open keeps their place.
   */
  restore(content: WorkflowContent): void {
    this.change(() => {
      const { operations, notes, positions, settings, ...plain } = this.parts;
      restoreMap(plain.versions, unplaced(content.versions));
      restoreMap(plain.externalResources, unplaced(content.externalResources));
      restoreMap(plain.results, unplaced(content.results));
      restoreMap(plain.resultVersions, unplaced(content.resultVersions));
      restoreMap(plain.reads, byId(content.reads));
      restoreMap(positions, placesOf(content));
      restoreMap(settings, { ...content.settings });
      const wanted = new Map(content.operations.map(operation => [operation.id, operation]));
      for (const id of [...operations.keys()]) if (!wanted.has(id)) operations.delete(id);
      for (const operation of content.operations) {
        const shared = operations.get(operation.id);
        if (shared) restoreOperation(shared, operation);
        else operations.set(operation.id, sharedOperation(operation));
      }
      const wantedNotes = unplaced(content.notes);
      for (const id of [...notes.keys()]) if (!(id in wantedNotes)) notes.delete(id);
      for (const [id, note] of Object.entries(wantedNotes)) {
        if (!sameValue(notes.get(id)?.toJSON(), note)) notes.set(id, sharedNote({ ...note, position: origin }));
      }
    });
  }

  setSettings(settings: WorkflowSettings): void {
    this.change(() => restoreMap(this.parts.settings, { ...settings }));
  }

  undo(): void {
    this.undoManager.undo();
  }

  redo(): void {
    this.undoManager.redo();
  }

  /** Stops following the Yjs document. The document itself is the caller's to destroy. */
  destroy(): void {
    this.doc.off("update", this.changed);
    this.undoManager.destroy();
    this.listeners.clear();
  }

  private settingsOf(operationId: string): Y.Map<unknown> | undefined {
    return this.parts.operations.get(operationId)?.get("settings") as Y.Map<unknown> | undefined;
  }

  private commentsOf(noteId: string): Y.Array<NoteComment> | undefined {
    return this.parts.notes.get(noteId)?.get("comments") as Y.Array<NoteComment> | undefined;
  }

  /** Makes a change of this user's: one step to everyone else, and one step to undo. */
  private change(write: () => void): void {
    this.doc.transact(write, this);
  }

  private readonly changed = (): void => {
    this.cachedContent = undefined;
    const canUndo = this.undoManager.undoStack.length > 0;
    const canRedo = this.undoManager.redoStack.length > 0;
    if (canUndo !== this.cachedHistory.canUndo || canRedo !== this.cachedHistory.canRedo) {
      this.cachedHistory = { canUndo, canRedo };
    }
    for (const listener of this.listeners) listener();
  };
}

/** An operation as it is kept in the document: its settings one by one, its code as text, its place apart. */
function sharedOperation(node: OperationNode): Y.Map<unknown> {
  const { settings, ...operation } = withoutPlace(node);
  const shared = new Y.Map<unknown>(Object.entries(operation));
  const sharedSettings = new Y.Map<unknown>(Object.entries(settings));
  const code = settings[codeProperty];
  if (codeLanguage(operation.operatorType) && typeof code === "string") {
    sharedSettings.set(codeProperty, new Y.Text(code));
  }
  shared.set("settings", sharedSettings);
  return shared;
}

/** Makes a shared operation what an operation is, changing only what differs. */
function restoreOperation(shared: Y.Map<unknown>, node: OperationNode): void {
  const { settings, ...operation } = withoutPlace(node);
  const sharedSettings = shared.get("settings") as Y.Map<unknown>;
  for (const key of [...shared.keys()]) if (key !== "settings" && !(key in operation)) shared.delete(key);
  for (const [key, value] of Object.entries(operation)) if (!sameValue(shared.get(key), value)) shared.set(key, value);
  for (const key of [...sharedSettings.keys()]) if (!(key in settings)) sharedSettings.delete(key);
  for (const [key, value] of Object.entries(settings)) {
    const current = sharedSettings.get(key);
    if (current instanceof Y.Text && typeof value === "string") retype(current, value);
    else if (!sameValue(current, value)) sharedSettings.set(key, value);
  }
}

/** Makes in a shared operation the changes that turn one operation into another, and only those (applyChanges). */
function changeOperation(shared: Y.Map<unknown>, was: OperationNode, operation: OperationNode): void {
  const { settings: settingsBefore, ...before } = withoutPlace(was);
  const { settings: settingsAfter, ...after } = withoutPlace(operation);
  changeEntries(shared, before, after);
  const sharedSettings = shared.get("settings") as Y.Map<unknown>;
  for (const key of Object.keys(settingsBefore)) if (!(key in settingsAfter)) sharedSettings.delete(key);
  for (const [key, value] of Object.entries(settingsAfter)) {
    const was = settingsBefore[key];
    if (sameValue(was, value)) continue;
    const current = sharedSettings.get(key);
    if (current instanceof Y.Text && typeof value === "string")
      retypeEdit(current, typeof was === "string" ? was : "", value);
    else sharedSettings.set(key, value);
  }
}

/**
 * Makes in a shared note the changes that turn one note into another, and only those (applyChanges): each comment by
 * who made it and when, so that a comment someone else added meanwhile stays, and one they removed stays removed.
 */
function changeNote(shared: Y.Map<unknown>, was: Unplaced<Note>, note: Unplaced<Note>): void {
  const { comments: commentsBefore, ...before } = was;
  const { comments: commentsAfter, ...after } = note;
  changeEntries(shared, before, after);
  const comments = shared.get("comments") as Y.Array<NoteComment>;
  const keyOf = ({ creatorID, creationTime }: CommentRef) => JSON.stringify([creatorID, creationTime]);
  const wanted = new Map(commentsAfter.map(comment => [keyOf(comment), comment]));
  const had = new Set(commentsBefore.map(keyOf));
  for (const comment of commentsBefore) {
    const changed = wanted.get(keyOf(comment));
    const at = indexOf(comments, comment);
    if (at < 0 || sameValue(changed, comment)) continue;
    comments.delete(at);
    if (changed) comments.insert(at, [changed]);
  }
  for (const [key, comment] of wanted) if (!had.has(key)) comments.push([comment]);
}

/** How much of what text holds on each side of an edit finds where the edit goes, once others typed in it. */
const editContext = 16;

/**
 * Makes in text the one edit that turns `base`, what it held when it was read, into `next`: where the text was typed
 * in since, the edit goes where what surrounded it in `base` still is, and the typing stays. Where that cannot be
 * found once and only once, the text becomes `next`.
 */
function retypeEdit(text: Y.Text, base: string, next: string): void {
  const current = text.toJSON();
  if (current === base) {
    retype(text, next);
    return;
  }
  let start = 0;
  while (start < base.length && start < next.length && base[start] === next[start]) start++;
  let end = 0;
  while (
    end < base.length - start &&
    end < next.length - start &&
    base[base.length - 1 - end] === next[next.length - 1 - end]
  ) {
    end++;
  }
  const removed = base.slice(start, base.length - end);
  const before = base.slice(Math.max(0, start - editContext), start);
  const around = before + removed + base.slice(base.length - end, base.length - end + editContext);
  const at = current.indexOf(around);
  if (at < 0 || current.includes(around, at + 1)) {
    retype(text, next);
    return;
  }
  text.delete(at + before.length, removed.length);
  text.insert(at + before.length, next.slice(start, next.length - end));
}

/** Changes text into other text where the two differ, keeping what they begin and end with alike. */
function retype(text: Y.Text, wanted: string): void {
  const current = text.toJSON();
  if (current === wanted) return;
  let start = 0;
  while (start < current.length && start < wanted.length && current[start] === wanted[start]) start++;
  let end = 0;
  while (
    end < current.length - start &&
    end < wanted.length - start &&
    current[current.length - 1 - end] === wanted[wanted.length - 1 - end]
  ) {
    end++;
  }
  text.delete(start, current.length - start - end);
  text.insert(start, wanted.slice(start, wanted.length - end));
}

/**
 * Makes in a map the changes that turn one set of entries into another, and only those (applyChanges). An entry that
 * someone else removed meanwhile stays removed.
 */
function changeEntries<T>(map: Y.Map<T>, before: Record<string, T>, after: Record<string, T>): void {
  for (const key of Object.keys(before)) if (!(key in after)) map.delete(key);
  for (const [key, value] of Object.entries(after)) {
    if (!sameValue(before[key], value) && (map.has(key) || !(key in before))) map.set(key, value);
  }
}

/** Makes a map hold exactly these values, changing only those that differ. */
function restoreMap<T>(map: Y.Map<T>, values: Record<string, T>): void {
  for (const key of [...map.keys()]) if (!(key in values)) map.delete(key);
  for (const [key, value] of Object.entries(values)) if (!sameValue(map.get(key), value)) map.set(key, value);
}

/** Nodes or edges by their ids. */
function byId<T extends { id: string }>(items: readonly T[]): Record<string, T> {
  return Object.fromEntries(items.map(item => [item.id, item]));
}

/** Nodes by their ids, without their places, which the document keeps apart. */
function unplaced<T extends { id: string; position: Point }>(nodes: readonly T[]): Record<string, Unplaced<T>> {
  return Object.fromEntries(nodes.map(node => [node.id, withoutPlace(node)]));
}

/** A node without its place, which the document keeps apart. */
function withoutPlace<T extends { position: Point }>(node: T): Unplaced<T> {
  const copy: Partial<Pick<T, "position">> & Unplaced<T> = { ...node };
  delete copy.position;
  return copy;
}

/** A note as it is kept in the document: its comments one by one, its place apart. */
function sharedNote(node: Note): Y.Map<unknown> {
  const { comments, ...note } = withoutPlace(node);
  const shared = new Y.Map<unknown>(Object.entries(note));
  shared.set("comments", Y.Array.from(comments));
  return shared;
}

function indexOf(comments: Y.Array<NoteComment>, { creatorID, creationTime }: CommentRef): number {
  return comments.toArray().findIndex(each => each.creatorID === creatorID && each.creationTime === creationTime);
}
