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

import type { Edge, EdgeChange, NodeChange } from "@xyflow/react";
import { useCallback, useEffect, useMemo, useRef } from "react";
import { draftNoteId, type GraphNode } from "./graph-elements";

export interface CanvasSelection {
  /** Asks the page for a selection: nodes and reads, by their ids. */
  report: (ids: string[]) => void;
  /** Whether a node or a read is selected: as the page said last, or as it was chosen on the canvas since. */
  isChosen: (id: string) => boolean;
  /** Asks the page for the selection that what React Flow says was selected or unselected, node by node, makes. */
  choose: (changes: readonly (NodeChange<GraphNode> | EdgeChange<Edge>)[]) => void;
}

/**
 * What is selected on the canvas, which is the page's to say: what a click, or a box drawn around nodes, would select
 * or unselect asks the page for a selection, and the canvas draws the one the page answers. The page never hears back
 * what it said itself: if it did, two answers on their way at once would undo each other, by turns, without end. What
 * someone removes is no longer selected, and the page is told so; what is not drawn yet, as what was just pasted, stays
 * selected until it is.
 */
export function useCanvasSelection(
  /** What the page says is selected. */
  selection: readonly string[],
  onSelect: ((ids: string[]) => void) | undefined,
  /** What the canvas draws: its nodes and its lines. */
  drawn: readonly { id: string }[],
  lines: readonly { id: string }[]
): CanvasSelection {
  const page = useRef(onSelect);
  useEffect(() => {
    page.current = onSelect;
  });
  const report = useCallback((ids: string[]) => page.current?.(ids), []);
  // The selection as the page said it last, with what was chosen on the canvas since: React Flow tells what a click
  // changes of the nodes and of the reads one after the other, before the page answers either.
  const chosen = useRef<readonly string[]>(selection);
  useEffect(() => {
    chosen.current = selection;
  }, [selection]);
  const isChosen = useCallback((id: string) => chosen.current.includes(id), []);
  const choose = useCallback(
    (changes: readonly (NodeChange<GraphNode> | EdgeChange<Edge>)[]) => {
      const next = new Set(chosen.current);
      for (const change of changes) {
        if (change.type !== "select" || change.id === draftNoteId) continue;
        if (change.selected) next.add(change.id);
        else next.delete(change.id);
      }
      if (next.size === chosen.current.length && chosen.current.every(id => next.has(id))) return;
      const ids = [...next];
      chosen.current = ids;
      report(ids);
    },
    [report]
  );
  const drawnIds = useMemo(
    () => new Set([...drawn.map(node => node.id), ...lines.map(line => line.id)]),
    [drawn, lines]
  );
  const wereDrawn = useRef(drawnIds);
  useEffect(() => {
    const gone = new Set([...wereDrawn.current].filter(id => !drawnIds.has(id)));
    wereDrawn.current = drawnIds;
    if (!chosen.current.some(id => gone.has(id))) return;
    const ids = chosen.current.filter(id => !gone.has(id));
    chosen.current = ids;
    report(ids);
  }, [drawnIds, report]);
  return { report, isChosen, choose };
}
