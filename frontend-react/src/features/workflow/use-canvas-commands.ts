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

import type { ClipboardEvent, KeyboardEvent } from "react";
import { typing } from "@/components/canvas/keys";
import { editingNotice } from "@/components/canvas/presence";
import { freshPiece, pieceOf, pieceText, readPiece } from "@/lib/workflow/clipboard";
import type { OperationPatch, WorkflowDocument } from "@/lib/workflow/document";
import {
  type OperationNode,
  placesOf,
  type Point,
  type ResultNode,
  type WorkflowContent,
  type WorkflowPiece,
} from "@/lib/workflow/model";
import type { OperatorSchema } from "@/lib/workflow/operator-schema";
import type { Collaborator } from "@/lib/workflow/presence";

export interface CanvasCommands {
  copy: () => void;
  cut: () => void;
  /** Pastes what is on the clipboard, with its top left corner at a place, or else beside where it was. */
  paste: (at?: Point) => Promise<void>;
  duplicate: () => void;
  remove: () => void;
  /** Changes a switch of every selected operation that someone else does not hold. */
  patch: (patch: OperationPatch) => void;
  /** The selected operations. */
  operations: OperationNode[];
  /** The results of what is selected: each result selected, and each that a selected operation makes. */
  results: ResultNode[];
  /** Keeps every one of those results when the workflow is executed, or stops, but for those of held operations. */
  keep: (kept: boolean) => void;
  /** Whether copying and duplicating have something to take: a node other than a result is selected. */
  canCopy: boolean;
  /** Whether cutting has something to take: such a node that someone else does not hold. */
  canCut: boolean;
  /** Whether removing has something to remove: what cutting would take, or a read. */
  canRemove: boolean;
  /**
   * What cutting, removing and the switches act on, by id: what is selected, but for the operations someone else
   * holds, which they leave as they are. Copying and duplicating take all of it, as they change nothing that is there.
   */
  changeable: string[];
  /** Who holds the selected operations that are left as they are, which is why: "Grace is editing". */
  leftAlone?: string;
  /** The handlers of the canvas's keys and clipboard events: what the keyboard does to the selection. */
  handlers: {
    onCopy: (event: ClipboardEvent) => void;
    onCut: (event: ClipboardEvent) => void;
    onPaste: (event: ClipboardEvent) => void;
    onKeyDown: (event: KeyboardEvent) => void;
  };
}

interface CanvasCommandsOptions {
  document: WorkflowDocument;
  content: WorkflowContent;
  /** What is selected on the canvas: nodes and reads, by their ids. */
  selection: readonly string[];
  /** The operator types the backend offers: an operation of another type is not pasted. */
  schemas: Map<string, OperatorSchema>;
  readonly: boolean;
  /** The operations someone else holds, each with whoever holds it (holds.ts): theirs to change until they are done. */
  held: ReadonlyMap<string, Collaborator>;
  /** Where the pointer is on the canvas, if it is there: what is pasted with a key goes there. */
  pointer: () => Point | undefined;
  /** What was pasted, to select and bring into view. */
  onPasted: (ids: string[]) => void;
  /** Why what was pasted was refused, as one that would close a cycle with what is on the workflow. */
  onRefused: (problem: string) => void;
}

/**
 * What can be done to what is selected on the canvas, from its menu or with the keyboard. The clipboard is the
 * system's, so a piece copied here pastes into another workflow or another tab. What is pressed, copied or pasted in a
 * field is the field's, and these handlers leave it alone. What is pressed, copied, cut or pasted in a card open on the
 * canvas never reaches them: the canvas keeps it to the card. What changes an operation leaves those that someone
 * else is editing as they are, and acts on the rest; where nodes stand and what reads what stay anyone's to change.
 */
export function useCanvasCommands({
  document,
  content,
  selection,
  schemas,
  readonly,
  held,
  pointer,
  onPasted,
  onRefused,
}: CanvasCommandsOptions): CanvasCommands {
  // A result goes with the operation that makes it, so it is taken only with that.
  const resultIds = new Set(content.results.map(result => result.id));
  const places = placesOf(content);
  const taken = (ids: readonly string[]) => ids.some(id => id in places && !resultIds.has(id));
  const copied = (ids: readonly string[] = selection) => pieceOf(content, ids);
  const changeable = selection.filter(id => !held.has(id));
  const canCopy = taken(selection);
  const canCut = taken(changeable);
  const canRemove = canCut || changeable.some(id => content.reads.some(read => read.id === id));
  const [holder, ...holders] = selection.flatMap(id => held.get(id) ?? []);
  const operations = content.operations.filter(operation => selection.includes(operation.id));
  const results = content.results.filter(
    result => selection.includes(result.id) || selection.includes(result.operation)
  );

  function put(piece: WorkflowPiece, at?: Point) {
    const fresh = freshPiece(knownPart(piece, schemas), content, at);
    const problem = document.add(fresh);
    if (problem === undefined) onPasted(Object.keys(placesOf(fresh)));
    else onRefused(problem);
  }

  const remove = () => document.remove(changeable);

  return {
    copy: () => void navigator.clipboard.writeText(pieceText(copied())),
    cut: () => {
      void navigator.clipboard.writeText(pieceText(copied(changeable)));
      remove();
    },
    paste: async at => {
      const piece = readPiece(await navigator.clipboard.readText());
      if (piece) put(piece, at);
    },
    duplicate: () => put(copied()),
    remove,
    patch: patch => {
      for (const operation of operations) {
        if (!held.has(operation.id)) document.patchOperation(operation.id, patch);
      }
    },
    operations,
    results,
    keep: kept => {
      for (const result of results) if (!held.has(result.operation)) document.keep(result.id, kept);
    },
    canCopy,
    canCut,
    canRemove,
    changeable,
    leftAlone: holder && editingNotice([holder, ...holders]),
    handlers: {
      onCopy: event => {
        if (typing(event.target) || !canCopy) return;
        event.preventDefault();
        event.clipboardData.setData("text/plain", pieceText(copied()));
      },
      onCut: event => {
        if (typing(event.target) || !canCut || readonly) return;
        event.preventDefault();
        event.clipboardData.setData("text/plain", pieceText(copied(changeable)));
        remove();
      },
      onPaste: event => {
        if (typing(event.target) || readonly) return;
        const piece = readPiece(event.clipboardData.getData("text/plain"));
        if (!piece) return;
        event.preventDefault();
        put(piece, pointer());
      },
      onKeyDown: event => {
        if (typing(event.target) || readonly || !canCopy) return;
        if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "d") {
          // Not the browser's bookmark.
          event.preventDefault();
          put(copied());
        }
      },
    },
  };
}

/**
 * The part of a piece that this backend can hold: its operations of types it offers, with what they make and what
 * reads into them, and everything else.
 */
function knownPart(piece: WorkflowPiece, schemas: Map<string, OperatorSchema>): WorkflowPiece {
  const operations = piece.operations.filter(operation => schemas.has(operation.operatorType));
  const kept = new Set(operations.map(operation => operation.id));
  return {
    ...piece,
    operations,
    results: piece.results.filter(result => kept.has(result.operation)),
    reads: piece.reads.filter(read => kept.has(read.operation)),
  };
}
