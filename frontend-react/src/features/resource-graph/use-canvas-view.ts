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

import { useNodesInitialized, useReactFlow, useStore, useStoreApi } from "@xyflow/react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef } from "react";
import type { Insets, Size } from "@/components/floating/geometry";
import type { GraphOpening } from "@/lib/resource-graph/canvas";
import { firstViewport } from "@/lib/resource-graph/view";
import type { Point } from "@/lib/workflow/model";
import type { GraphNode } from "./graph-elements";

/** The room around the graph when it is fitted into view, past any panel docked over the canvas. In pixels. */
const fitGap = 64;
/**
 * The smallest the graph is drawn when the canvas first shows it: a card's name, set at 14 pixels (`text-sm`), is then
 * drawn at about 12, which can still be read. A graph that does not fit at this size opens at it, from its left end.
 */
const readableZoom = 12 / 14;
/** The room kept between an open card and a panel, when the canvas slides it out from under one. */
const slideGap = 32;
/** The least room a card is drawn in, however little of the canvas the docked panels leave: its header and a field. */
const leastCardRoom: Size = { width: 288, height: 160 };

export interface CanvasViewOptions {
  /** How much of each side of the canvas the panels docked there cover. */
  insets: Insets;
  /** The card that is open. */
  opened: GraphOpening | undefined;
  /** The layer in front of the canvas, where an open card is drawn. */
  front: HTMLElement | null;
  /** What to select and bring into view: it is done each time this is given anew. */
  shown: readonly string[] | undefined;
  /** Where each node stands, by its id. */
  places: Record<string, Point>;
  /** Asks the page for a selection. */
  report: (ids: string[]) => void;
}

/**
 * Where the canvas looks, between the panels docked over it: at the graph once, as soon as its nodes are measured, at a
 * card as it opens, slid out from under a panel, and at what the page says to show, which is selected too. Gives the
 * room kept around the graph where it is fitted into view, as the canvas's fit button fits it too, and the room a card
 * is drawn in at most: the part of the canvas no docked panel covers, less the gaps kept clear of its edges, so that it
 * is slid there whole and none of it is left under a panel.
 */
export function useCanvasView({ insets, opened, front, shown, places, report }: CanvasViewOptions) {
  // What is fitted into view goes in the part of the canvas no docked panel covers, with room around it.
  const padding = useMemo(() => {
    const px = (inset: number): `${number}px` => `${inset + fitGap}px`;
    return { top: px(insets.top), right: px(insets.right), bottom: px(insets.bottom), left: px(insets.left) };
  }, [insets]);
  const store = useStoreApi<GraphNode>();
  const width = useStore(state => state.width);
  const height = useStore(state => state.height);
  const cardRoom = useMemo(
    () => ({
      width: Math.max(width - insets.left - insets.right - 2 * slideGap, leastCardRoom.width),
      height: Math.max(height - insets.top - insets.bottom - 2 * slideGap, leastCardRoom.height),
    }),
    [width, height, insets]
  );
  const { getViewport, setViewport, getNodes, getNodesBounds, fitView } = useReactFlow<GraphNode>();
  // The graph is shown once, as soon as its nodes are measured, before it is painted, between the panels: whole where
  // its cards can still be read so, and otherwise from its left end, where it is read from, at the size they can. The
  // fit button shows it whole at any size down to the smallest.
  const measured = useNodesInitialized();
  const firstShown = useRef(false);
  useLayoutEffect(() => {
    const placed = getNodes();
    if (firstShown.current || !measured || placed.length === 0) return;
    firstShown.current = true;
    const { width, height } = store.getState();
    const room = {
      x: insets.left + fitGap,
      y: insets.top + fitGap,
      width: width - insets.left - insets.right - 2 * fitGap,
      height: height - insets.top - insets.bottom - 2 * fitGap,
    };
    void setViewport(firstViewport(getNodesBounds(placed), room, readableZoom));
  }, [measured, getNodes, getNodesBounds, store, insets, setViewport]);
  /**
   * Slides the canvas just as far as it must, at the same zoom, for what it draws in a part of the screen, told from
   * the canvas's top left corner, to be where no docked panel covers it, the slide's gap clear of its edges, or, where
   * it does not fit there, its top left corner.
   */
  const slideIntoView = useCallback(
    (left: number, top: number, right: number, bottom: number) => {
      const { width, height } = store.getState();
      const { x, y, zoom } = getViewport();
      const shift = (from: number, to: number, start: number, end: number) =>
        from < start || to - from > end - start ? start - from : to > end ? end - to : 0;
      const [dx, dy] = [
        shift(left, right, insets.left + slideGap, width - insets.right - slideGap),
        shift(top, bottom, insets.top + slideGap, height - insets.bottom - slideGap),
      ];
      if (dx !== 0 || dy !== 0) void setViewport({ x: x + dx, y: y + dy, zoom }, { duration: 200 });
    },
    [store, getViewport, setViewport, insets]
  );
  // A card that opens is brought into view with what opened it, or, where the two do not fit, alone: it is drawn in
  // front of the canvas, apart from its node, and is named by the node. It is drawn once its node is measured, which a
  // node added with its card open, as an operation the user adds, is only after the card opened.
  const openedDrawn = useStore(
    state => opened !== undefined && state.nodeLookup.get(opened.id)?.measured.width !== undefined
  );
  useEffect(() => {
    const canvas = store.getState().domNode;
    if (opened === undefined || !openedDrawn || !canvas || !front) return;
    const boxesOf = (elements: Iterable<Element>) =>
      [...elements]
        .filter(each => each instanceof HTMLElement && each.dataset.id === opened.id)
        .map(each => each.getBoundingClientRect());
    const card = boxesOf(front.children);
    const both = [...boxesOf(canvas.querySelectorAll(".react-flow__node")), ...card];
    if (both.length === 0) return;
    const from = canvas.getBoundingClientRect();
    const around = (boxes: DOMRect[]) => ({
      left: Math.min(...boxes.map(each => each.left)) - from.left,
      top: Math.min(...boxes.map(each => each.top)) - from.top,
      right: Math.max(...boxes.map(each => each.right)) - from.left,
      bottom: Math.max(...boxes.map(each => each.bottom)) - from.top,
    });
    const whole = around(both);
    const fits = whole.right - whole.left <= cardRoom.width && whole.bottom - whole.top <= cardRoom.height;
    const { left, top, right, bottom } = fits || card.length === 0 ? whole : around(card);
    slideIntoView(left, top, right, bottom);
  }, [opened, openedDrawn, front, store, slideIntoView, cardRoom]);

  // What is to be shown becomes what is selected, and is brought into view, whole. Only a change of what is to be shown
  // does this: a panel that opens or closes after it reselects nothing.
  const shownKey = shown?.join();
  const reveal = useRef<(ids: string[]) => void>(undefined);
  useEffect(() => {
    reveal.current = ids => {
      report(ids);
      const there = ids.filter(id => places[id] !== undefined);
      if (there.length > 0) void fitView({ nodes: there.map(id => ({ id })), maxZoom: 1, duration: 300, padding });
    };
  });
  useEffect(() => {
    if (shownKey !== undefined) reveal.current?.(shownKey === "" ? [] : shownKey.split(","));
  }, [shownKey]);
  return { padding, cardRoom };
}
