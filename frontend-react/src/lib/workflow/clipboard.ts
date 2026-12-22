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

// What is copied from a canvas and pasted into one: a piece of a workflow, as JSON text on the system clipboard,
// so that it pastes into another workflow or another tab.

import {
  newNodeId,
  type Point,
  placesOf,
  type Read,
  resultIdOf,
  type WorkflowContent,
  type WorkflowPiece,
} from "./model";
import { newOperationId } from "./operator-schema";

/** How far a piece pasted without a place moves from where it was, each time it would land on something. */
const pasteStep = 40;

/**
 * The selected nodes, each operation with the results it makes, and every read into a selected operation: of what is
 * selected too, and of what is not, which a paste into the same workflow still reads (freshPiece).
 */
export function pieceOf(content: WorkflowContent, ids: readonly string[]): WorkflowPiece {
  const chosen = new Set(ids);
  const operations = content.operations.filter(operation => chosen.has(operation.id));
  const taken = new Set(operations.map(operation => operation.id));
  return {
    versions: content.versions.filter(node => chosen.has(node.id)),
    externalResources: content.externalResources.filter(node => chosen.has(node.id)),
    results: content.results.filter(result => taken.has(result.operation)),
    resultVersions: content.resultVersions.filter(node => chosen.has(node.id)),
    operations,
    reads: content.reads.filter(read => taken.has(read.operation)),
    notes: content.notes.filter(note => chosen.has(note.id)),
  };
}

/** A piece as the text that goes on the clipboard. */
export function pieceText(piece: WorkflowPiece): string {
  return JSON.stringify(piece);
}

/** The piece that text from the clipboard holds, or undefined when it holds none, as for text from elsewhere. */
export function readPiece(text: string): WorkflowPiece | undefined {
  let read: unknown;
  try {
    read = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!isObject(read)) return undefined;
  /** A part of the piece, where it is a list of what it should be: none where it is not; empty where it is left out. */
  const part = (key: keyof WorkflowPiece, is: (value: unknown) => boolean): unknown[] | undefined => {
    const value = read[key] ?? [];
    return Array.isArray(value) && value.every(is) ? value : undefined;
  };
  const [versions, externalResources, results, resultVersions, operations, notes] = (
    ["versions", "externalResources", "results", "resultVersions", "operations", "notes"] as const
  ).map(key => part(key, isNode));
  const reads = part("reads", isRead);
  if (!versions || !externalResources || !results || !resultVersions || !operations || !notes || !reads) {
    return undefined;
  }
  const nodes = operations.length + versions.length + externalResources.length + resultVersions.length + notes.length;
  if (nodes === 0) return undefined;
  // What each node is beyond its id and its place, adding it checks (rules.ts).
  return {
    versions: versions as WorkflowPiece["versions"],
    externalResources: externalResources as WorkflowPiece["externalResources"],
    results: results as WorkflowPiece["results"],
    resultVersions: resultVersions as WorkflowPiece["resultVersions"],
    operations: operations as WorkflowPiece["operations"],
    reads: reads as WorkflowPiece["reads"],
    notes: notes as WorkflowPiece["notes"],
  };
}

/**
 * A piece made new, to be pasted into a workflow: each node and read with an id of its own, and each result with the
 * id its new operation gives it. A read of something the piece does not hold stays where the workflow has that, as
 * when a scan is pasted into the workflow it was copied from, and is left out where it does not. The piece is moved so
 * that its top left corner is at `at`, or else down and to the right of where it was copied from, far enough that
 * nothing of it lands where something of the workflow is.
 */
export function freshPiece(piece: WorkflowPiece, content: WorkflowContent, at?: Point): WorkflowPiece {
  const ids = new Map<string, string>();
  for (const operation of piece.operations) ids.set(operation.id, newOperationId(operation.operatorType));
  for (const result of piece.results) {
    const operation = ids.get(result.operation);
    if (operation) ids.set(result.id, resultIdOf(operation, result.port));
  }
  for (const node of piece.versions) ids.set(node.id, newNodeId("version"));
  for (const node of piece.externalResources) ids.set(node.id, newNodeId("external-resource"));
  for (const node of piece.resultVersions) ids.set(node.id, newNodeId("result-version"));
  for (const note of piece.notes) ids.set(note.id, newNodeId("note"));
  const there = new Set(Object.keys(placesOf(content)));
  const places = Object.values(placesOf(piece));
  const offset = at ? offsetTo(places, at) : clearOffset(places, content);
  const moved = <T extends { id: string; position: Point }>(node: T): T => ({
    ...node,
    id: ids.get(node.id) ?? node.id,
    position: { x: node.position.x + offset.x, y: node.position.y + offset.y },
  });
  const reads = piece.reads.flatMap((read): Read[] => {
    const operation = ids.get(read.operation);
    const resource = ids.get(read.resource) ?? (there.has(read.resource) ? read.resource : undefined);
    return operation && resource ? [{ ...read, id: newNodeId("read"), operation, resource }] : [];
  });
  return {
    versions: piece.versions.map(moved),
    externalResources: piece.externalResources.map(moved),
    results: piece.results.flatMap(result => {
      const operation = ids.get(result.operation);
      return operation ? [{ ...moved(result), operation }] : [];
    }),
    resultVersions: piece.resultVersions.map(moved),
    operations: piece.operations.map(moved),
    reads,
    notes: piece.notes.map(moved),
  };
}

/** How far to move places so that the top left corner of all of them is at a point. */
function offsetTo(places: Point[], at: Point): Point {
  if (places.length === 0) return { x: 0, y: 0 };
  const left = Math.min(...places.map(place => place.x));
  const top = Math.min(...places.map(place => place.y));
  return { x: at.x - left, y: at.y - top };
}

/** The smallest step down and to the right that puts none of the piece's nodes where one of the workflow's is. */
function clearOffset(places: Point[], content: WorkflowContent): Point {
  const taken = new Set(Object.values(placesOf(content)).map(({ x, y }) => `${x},${y}`));
  const lands = (distance: number) => places.some(({ x, y }) => taken.has(`${x + distance},${y + distance}`));
  let distance = pasteStep;
  while (lands(distance)) distance += pasteStep;
  return { x: distance, y: distance };
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Whether a value is a node of a workflow: it has an id and a place. Adding it checks the rest (rules.ts). */
function isNode(value: unknown): boolean {
  return (
    isObject(value) &&
    typeof value.id === "string" &&
    isObject(value.position) &&
    typeof value.position.x === "number" &&
    typeof value.position.y === "number"
  );
}

function isRead(value: unknown): boolean {
  return (
    isObject(value) &&
    typeof value.id === "string" &&
    typeof value.resource === "string" &&
    typeof value.operation === "string" &&
    typeof value.port === "string"
  );
}
