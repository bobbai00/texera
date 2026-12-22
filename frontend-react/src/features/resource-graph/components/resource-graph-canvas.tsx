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

import {
  Background,
  Controls,
  type Edge,
  type EdgeChange,
  MiniMap,
  type NodeChange,
  ReactFlow,
  ReactFlowProvider,
  useEdgesState,
  useNodesInitialized,
  useNodesState,
  useReactFlow,
  useStoreApi,
  ViewportPortal,
} from "@xyflow/react";
import { cn } from "cn";
import { MousePointer2Icon, XIcon } from "lucide-react";
import {
  type DragEvent,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { CommentNode } from "@/components/canvas/comment-node";
import { operatorDragType } from "@/components/canvas/operator-drag";
import { presenceClassNames } from "@/components/canvas/presence";
import { useFloatingInsets } from "@/components/floating/area-context";
import { FloatingFront } from "@/components/floating/floating-front";
import type { Insets } from "@/components/floating/geometry";
import { Button } from "@/components/ui/button";
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from "@/components/ui/context-menu";
import type { OperatorProgress, OperatorResult } from "@/lib/execution/client";
import { resourceGraphOf } from "@/lib/resource-graph/graph";
import { resultStatusesOf } from "@/lib/resource-graph/states";
import { firstViewport } from "@/lib/resource-graph/view";
import type { Reader } from "@/lib/sign-in";
import { currentTheme, subscribeToTheme } from "@/lib/theme";
import type { PortSchemas } from "@/lib/workflow/compilation";
import type { Marks } from "@/lib/workflow/diff";
import { type OperationNode, placesOf, type Point, type WorkflowContent } from "@/lib/workflow/model";
import type { OperatorSchema } from "@/lib/workflow/operator-schema";
import type { Collaborator } from "@/lib/workflow/room";
import { draftNoteId, edgesOf, type GraphNode, nodesOf, partnersOf, presenceOf, stillThere } from "../graph-elements";
import { type CanvasTarget, GraphCanvasContext, type GraphChanges, type Opened } from "./graph-canvas";
import { CapsuleNode, MarkNode, TileNode } from "./graph-nodes";

/** What changes the workflow from its canvas, on a workflow the user may change. */
export interface GraphEditing {
  /** Keeps nodes, by their ids, where they were dropped. */
  onMove: (places: Record<string, Point>) => void;
  /** Has an operation read a resource, both by their ids, as a line drawn from the one to the other asks. */
  onRead: (resource: string, operation: string) => void;
  /** Removes nodes and reads, by their ids, as the Delete key asks for what is selected. */
  onDelete: (ids: string[]) => void;
  /** Adds an operation of a type at a place, as one dragged from the menu of operators and dropped there asks. */
  onAddOperation?: (operatorType: string, at: Point) => void;
}

/** A change the canvas says was refused, and why: till it is closed, or another one comes. */
export interface Refusal {
  message: string;
  /** What tells one refusal from the next, such as when it was: a new one is said anew, even in the same words. */
  at: number;
}

export interface ResourceGraphCanvasProps extends GraphChanges {
  /** The workflow, as it is now: the canvas follows it as anyone changes it. */
  content: WorkflowContent;
  /** Each operator type the backend offers, by its name. */
  schemas: Map<string, OperatorSchema>;
  /** The columns each operation puts out on each of its outputs, as the compiling service last said. */
  outputSchemas?: PortSchemas;
  /** What each operation is doing in the execution being shown, by its id. */
  progress?: Record<string, OperatorProgress>;
  /** What the execution being shown kept of each operation's first output, by its id. */
  results?: Record<string, OperatorResult>;
  /** What the card of a kept result holds, from the feature that executes the workflow: without it, none opens. */
  result?: (operationId: string) => ReactNode;
  /** What an operation's card holds: its settings. Without it, no operation opens. */
  settings?: (operation: OperationNode) => ReactNode;
  /** Others in the workflow's room: each is drawn at what they selected, and their pointer where it is. */
  collaborators?: Collaborator[];
  /** Who opens a version, among whose resources it is looked up then: the user's, or, for a guest, the public ones. */
  reader?: Reader;
  /** What the canvas says while nothing is on the workflow. */
  empty?: string;
  /** The card that is open, one at a time: the page's to keep, as it may claim the operation that is open. */
  opened?: Opened;
  /** Opens a card, or, without one, closes the one that is open: without it, no card opens. */
  onOpen?: (opened: Opened | undefined) => void;
  /** How each node and each read differs from what it is compared with, as when a version is shown. */
  marks?: Marks;
  /** Whether a small map of the whole workflow is shown in a corner, over the canvas. */
  map?: boolean;
  /** What is selected: nodes and reads, by their ids. */
  selection?: readonly string[];
  /** What to select and bring into view: it is done each time this is given anew. */
  shown?: readonly string[];
  /** Where a note that is being written goes: it is drawn there before it is on the workflow. */
  draftNote?: Point;
  /** A change that was refused, said over the canvas, why it was, until it is closed. */
  refused?: Refusal;
  onDismissRefusal?: () => void;
  onSelect?: (ids: string[]) => void;
  /** What changes the workflow here: without it, the canvas is only looked at. */
  editing?: GraphEditing;
  /** The items of the canvas's menu, for where it was opened: without it, the canvas has none. */
  menu?: (target: CanvasTarget) => ReactNode;
  /** Where the pointer is on the canvas, as the workflow keeps places, while it is over the canvas. */
  onPoint?: (at: Point | undefined) => void;
}

/** What the canvas says while nothing is on a workflow. */
const nothingYet = "Nothing is on this workflow yet.";

/** The room around the graph when it is fitted into view, past any panel docked over the canvas. In pixels. */
const fitGap = 64;
/**
 * The smallest the graph is drawn when the canvas first shows it: a card's name, set at 14 pixels (`text-sm`), is then
 * drawn at about 12, which can still be read. A graph that does not fit at this size opens at it, from its left end.
 */
const readableZoom = 12 / 14;
/** The least the canvas draws the graph at: the fit button shows a large graph whole, on a phone's screen too. */
const smallestZoom = 0.2;
/** The room between the canvas's own controls and its edge, or a panel docked there. */
const controlGap = 12;
/** The room kept between an open card and a panel, when the canvas slides it out from under one. */
const slideGap = 32;
/** How often, at most, the others are told where the pointer is. */
const pointIntervalMs = 50;
/** How near to an operation's left edge a line has to be let go to end there, in pixels. */
const connectionRadius = 40;

const nodeTypes = { capsule: CapsuleNode, tile: TileNode, mark: MarkNode, comment: CommentNode };

const nobody: Collaborator[] = [];
const none: readonly string[] = [];

/**
 * The canvas of a workflow (design/workflow-graph.md): the versions of datasets and models it reads and the external
 * resources it was made from, each once, as capsules; each output of each operation as a result, a tile whose outline
 * says where it stands in the execution shown; each operation once, as the mark where its lines meet; and the notes.
 * Each node stands where the workflow keeps it, which is where everyone sees it, with whoever else is in the room at
 * what they selected. A version opens what the backend says of it, an external resource its page, a kept result its
 * rows, and an operation its settings, one card at a time. On a workflow the user may change (`editing`), they move
 * nodes, draw a line from what an operation is to read to the operation, and select and delete nodes and reads; an
 * operation is added from what it reads, and the workflow is executed up to a result from the result. A change the
 * workflow refuses, as one that would close a cycle, is said over the canvas.
 */
export function ResourceGraphCanvas(props: ResourceGraphCanvasProps) {
  const insets = useFloatingInsets();
  if (!insets) return null;
  return (
    <ReactFlowProvider>
      <Canvas
        {...props}
        insets={insets}
      />
    </ReactFlowProvider>
  );
}

function Canvas({
  content,
  schemas,
  outputSchemas,
  progress,
  results,
  result,
  settings,
  collaborators = nobody,
  reader = "user",
  empty = nothingYet,
  opened: asked,
  onOpen,
  marks,
  map = false,
  selection = none,
  shown,
  draftNote,
  refused,
  onDismissRefusal,
  onSelect,
  editing,
  menu,
  onPoint,
  onAddFrom,
  onRemove,
  executeUpTo,
  insets,
}: ResourceGraphCanvasProps & { insets: Insets }) {
  const theme = useSyncExternalStore(subscribeToTheme, currentTheme);
  const editable = editing !== undefined;
  const graph = useMemo(() => resourceGraphOf(content, schemas), [content, schemas]);
  const places = useMemo(() => placesOf(content), [content]);
  const partners = useMemo(() => partnersOf(graph), [graph]);
  const statuses = useMemo(
    () => resultStatusesOf(graph, { progress, results, outputSchemas }),
    [graph, progress, results, outputSchemas]
  );
  // Others move their pointers all the time: what is drawn at the nodes changes only when where they are does.
  const presenceKey = JSON.stringify(
    collaborators.map(({ clientId, name, color, selection: theirs, editing: edits }) => ({
      clientId,
      name,
      color,
      selection: theirs,
      ...(edits && { editing: { operatorId: edits.operatorId, since: edits.since } }),
    }))
  );
  const present = useMemo(() => presenceOf(JSON.parse(presenceKey) as Collaborator[]), [presenceKey]);

  // A card closes once what it shows is gone: an operation someone removed, a result the execution shown did not keep.
  const there = asked !== undefined && stillThere(asked, graph, statuses, result !== undefined, settings !== undefined);
  const opened = there ? asked : undefined;
  useEffect(() => {
    if (asked !== undefined && !there) onOpen?.(undefined);
  }, [asked, there, onOpen]);
  const open = useCallback((card: Opened | undefined) => onOpen?.(card), [onOpen]);
  const [front, setFront] = useState<HTMLElement | null>(null);

  const drawn = useMemo(
    () => nodesOf({ graph, places, statuses, results, schemas, marks, editable, draftNote }),
    [graph, places, statuses, results, schemas, marks, editable, draftNote]
  );
  const lines = useMemo(
    () => edgesOf({ graph, statuses, marks, editable }, progress),
    [graph, statuses, marks, editable, progress]
  );
  // What React Flow knows of a node stays when the workflow changes: its measured size, without which it is not drawn.
  // What is selected is the page's to say. What a click, or a box drawn around nodes, would select or unselect asks the
  // page for a selection (see `choose`), and the canvas draws the one the page answers. The page never hears back what
  // it said itself: if it did, two answers on their way at once would undo each other, by turns, without end.
  const [nodes, setNodes, onNodesChange] = useNodesState<GraphNode>([]);
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>([]);
  const selected = useMemo(() => new Set(selection), [selection]);
  useEffect(() => {
    setNodes(current => {
      const before = new Map(current.map(node => [node.id, node]));
      return drawn.map(node => ({
        ...before.get(node.id),
        ...node,
        selected: node.id === draftNoteId || selected.has(node.id),
      }));
    });
  }, [drawn, selected, setNodes]);
  useEffect(() => {
    setEdges(lines.map(line => ({ ...line, selected: selected.has(line.id) })));
  }, [lines, selected, setEdges]);

  const report = useRef(onSelect);
  useEffect(() => {
    report.current = onSelect;
  });
  // The selection as the page said it last, with what was chosen on the canvas since: React Flow tells what a click
  // changes of the nodes and of the reads one after the other, before the page answers either.
  const chosen = useRef<readonly string[]>(selection);
  useEffect(() => {
    chosen.current = selection;
  }, [selection]);
  /** Asks the page for the selection that what React Flow says was selected or unselected, node by node, makes. */
  function choose(changes: readonly (NodeChange<GraphNode> | EdgeChange<Edge>)[]) {
    const next = new Set(chosen.current);
    for (const change of changes) {
      if (change.type !== "select" || change.id === draftNoteId) continue;
      if (change.selected) next.add(change.id);
      else next.delete(change.id);
    }
    if (next.size === chosen.current.length && chosen.current.every(id => next.has(id))) return;
    const ids = [...next];
    chosen.current = ids;
    report.current?.(ids);
  }
  // What someone removes is no longer selected, and the page is told so; what is not drawn yet, as what was just pasted,
  // stays selected until it is.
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
    report.current?.(ids);
  }, [drawnIds]);

  // What is fitted into view goes in the part of the canvas no docked panel covers, with room around it.
  const padding = useMemo(() => {
    const px = (inset: number): `${number}px` => `${inset + fitGap}px`;
    return { top: px(insets.top), right: px(insets.right), bottom: px(insets.bottom), left: px(insets.left) };
  }, [insets]);
  const store = useStoreApi<GraphNode>();
  const { getViewport, setViewport, getNodes, getNodesBounds, fitView, screenToFlowPosition } =
    useReactFlow<GraphNode>();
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
  // A card that opens is brought into view with what opened it: it is drawn in front of the canvas, apart from its
  // node, and is named by the node.
  useEffect(() => {
    const canvas = store.getState().domNode;
    if (opened === undefined || !canvas || !front) return;
    const drawnThere = [...canvas.querySelectorAll<HTMLElement>(".react-flow__node"), ...front.children]
      .filter(each => each instanceof HTMLElement && each.dataset.id === opened.id)
      .map(each => each.getBoundingClientRect());
    if (drawnThere.length === 0) return;
    const from = canvas.getBoundingClientRect();
    slideIntoView(
      Math.min(...drawnThere.map(each => each.left)) - from.left,
      Math.min(...drawnThere.map(each => each.top)) - from.top,
      Math.max(...drawnThere.map(each => each.right)) - from.left,
      Math.max(...drawnThere.map(each => each.bottom)) - from.top
    );
  }, [opened, front, store, slideIntoView]);

  // What is to be shown becomes what is selected, and is brought into view, whole. Only a change of what is to be shown
  // does this: a panel that opens or closes after it reselects nothing.
  const shownKey = shown?.join();
  const reveal = useRef<(ids: string[]) => void>(undefined);
  useEffect(() => {
    reveal.current = ids => {
      report.current?.(ids);
      const there = ids.filter(id => places[id] !== undefined);
      if (there.length > 0) void fitView({ nodes: there.map(id => ({ id })), maxZoom: 1, duration: 300, padding });
    };
  });
  useEffect(() => {
    if (shownKey !== undefined) reveal.current?.(shownKey === "" ? [] : shownKey.split(","));
  }, [shownKey]);

  /** A node that is one unit with another moves with it: an operation with the one result it makes. */
  function handleNodesChange(changes: NodeChange<GraphNode>[]) {
    choose(changes);
    const moving = new Set(changes.flatMap(change => (change.type === "position" ? [change.id] : [])));
    const along = changes.flatMap((change): NodeChange<GraphNode>[] => {
      const partner = partners.get(change.type === "position" ? change.id : "");
      if (change.type !== "position" || !change.position || partner === undefined || moving.has(partner)) return [];
      const [from, to] = [nodes.find(node => node.id === change.id), nodes.find(node => node.id === partner)];
      if (!from || !to) return [];
      const position = {
        x: to.position.x + change.position.x - from.position.x,
        y: to.position.y + change.position.y - from.position.y,
      };
      return [{ type: "position", id: partner, position, dragging: change.dragging }];
    });
    onNodesChange([...changes.filter(change => change.type !== "select"), ...along]);
  }

  function handleEdgesChange(changes: EdgeChange<Edge>[]) {
    choose(changes);
    onEdgesChange(changes.filter(change => change.type !== "select"));
  }

  /** Keeps what was dragged where it was dropped, with what moves with it, by as much as it moved. */
  function handleDragStop(dragged: GraphNode[]) {
    const kept: Record<string, Point> = {};
    for (const node of dragged) {
      const was = places[node.id];
      if (was === undefined) continue;
      const moved = { x: Math.round(node.position.x), y: Math.round(node.position.y) };
      kept[node.id] = moved;
      const partner = partners.get(node.id);
      if (partner !== undefined && places[partner] && !dragged.some(each => each.id === partner)) {
        kept[partner] = { x: places[partner].x + moved.x - was.x, y: places[partner].y + moved.y - was.y };
      }
    }
    if (Object.keys(kept).length > 0) editing?.onMove(kept);
  }

  const [target, setTarget] = useState<CanvasTarget>();
  /** Where an event happened on the canvas, as the workflow keeps places. */
  const placeOf = (event: { clientX: number; clientY: number }): Point => {
    const { x, y } = screenToFlowPosition({ x: event.clientX, y: event.clientY });
    return { x: Math.round(x), y: Math.round(y) };
  };
  /** A right-click on a node or a line acts on the selection: on it alone, unless it is selected already. */
  function openOn(event: MouseEvent, id: string) {
    if (!selected.has(id)) report.current?.([id]);
    setTarget({ at: placeOf(event), onSelection: true });
  }

  function handleKeyDown(event: KeyboardEvent) {
    if (event.target instanceof HTMLElement && event.target.closest("input, textarea, [contenteditable]")) return;
    if (event.key === "Escape") report.current?.([]);
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "a" && editable) {
      event.preventDefault();
      report.current?.([...Object.keys(places), ...content.reads.map(read => read.id)]);
    }
  }

  const pointedAt = useRef(0);
  function handlePointerMove(event: PointerEvent) {
    if (!onPoint || event.timeStamp - pointedAt.current < pointIntervalMs) return;
    pointedAt.current = event.timeStamp;
    onPoint(placeOf(event));
  }

  function handleDrop(event: DragEvent) {
    const operatorType = event.dataTransfer.getData(operatorDragType);
    if (!operatorType || !editing?.onAddOperation) return;
    event.preventDefault();
    editing.onAddOperation(operatorType, placeOf(event));
  }

  const canvas = useMemo(
    () => ({
      front,
      opened,
      onOpen: open,
      result,
      settings,
      reader,
      present,
      onAddFrom,
      onRemove,
      executeUpTo,
      editable,
    }),
    [front, opened, open, result, settings, reader, present, onAddFrom, onRemove, executeUpTo, editable]
  );

  return (
    <GraphCanvasContext value={canvas}>
      {/* The canvas and, in front of it, the layer where an open card is drawn. */}
      <div className="relative size-full">
        {/* Not modal: the page around the menu stays as it is, and an item may send the keyboard elsewhere. */}
        <ContextMenu
          modal={false}
          onOpenChange={open => !open && setTarget(undefined)}>
          <ContextMenuTrigger
            asChild
            disabled={!menu}>
            <ReactFlow
              aria-label="Workflow canvas"
              // The canvas takes the keyboard when it is clicked, so that its keys work on what is selected there.
              tabIndex={-1}
              className="outline-none"
              colorMode={theme}
              nodeTypes={nodeTypes}
              nodes={nodes}
              edges={edges}
              onNodesChange={handleNodesChange}
              onEdgesChange={handleEdgesChange}
              onNodeDragStop={(_, __, dragged) => handleDragStop(dragged)}
              onConnect={({ source, target: operation }) => editing?.onRead(source, operation)}
              // What is deleted goes through the workflow, which may keep some of it: the canvas draws what it holds.
              onBeforeDelete={({ nodes: gone, edges: goneLines }) => {
                editing?.onDelete([...gone.map(node => node.id), ...goneLines.map(line => line.id)]);
                return Promise.resolve(false);
              }}
              nodesDraggable={editable}
              nodesConnectable={editable}
              elementsSelectable={editable}
              nodesFocusable={false}
              edgesFocusable={false}
              connectOnClick={false}
              connectionRadius={connectionRadius}
              deleteKeyCode={editable ? ["Backspace", "Delete"] : null}
              // A double click opens nothing more, and zooms nothing.
              zoomOnDoubleClick={false}
              onPaneClick={() => open(undefined)}
              onNodeContextMenu={(event, node) => openOn(event, node.id)}
              onEdgeContextMenu={(event, line) => openOn(event, line.id)}
              onSelectionContextMenu={event => setTarget({ at: placeOf(event), onSelection: true })}
              onPaneContextMenu={event => {
                report.current?.([]);
                setTarget({ at: placeOf(event), onSelection: false });
              }}
              onKeyDown={handleKeyDown}
              onDragOver={event => event.preventDefault()}
              onDrop={handleDrop}
              onPointerMove={handlePointerMove}
              onPointerLeave={() => onPoint?.(undefined)}
              minZoom={smallestZoom}
              // React Flow's own note in the corner would lie over the canvas.
              proOptions={{ hideAttribution: true }}>
              <Background />
              {/* The controls and the map stand in the corner the panels leave free, beside a docked one. */}
              <Controls
                showInteractive={false}
                position="bottom-right"
                orientation="horizontal"
                fitViewOptions={{ maxZoom: 1, padding }}
                style={{ marginRight: insets.right + controlGap, marginBottom: insets.bottom + controlGap }}
              />
              {map && (
                <MiniMap
                  pannable
                  zoomable
                  position="bottom-right"
                  // Above the controls.
                  style={{ marginRight: insets.right + controlGap, marginBottom: insets.bottom + 4 * controlGap }}
                />
              )}
              {/* Drawn in the canvas's own coordinates, so a pointer is over the same node for everyone. */}
              <ViewportPortal>
                {collaborators.map(collaborator =>
                  collaborator.pointer ? (
                    <div
                      key={collaborator.clientId}
                      role="img"
                      aria-label={`Pointer of ${collaborator.name}`}
                      className={cn(
                        "pointer-events-none absolute top-0 left-0 z-10 flex items-start transition-transform duration-75",
                        presenceClassNames(collaborator).text
                      )}
                      style={{ transform: `translate(${collaborator.pointer.x}px, ${collaborator.pointer.y}px)` }}>
                      <MousePointer2Icon className="size-4 fill-current" />
                      <span className={cn("ml-1 rounded-sm px-1 text-xs", presenceClassNames(collaborator).label)}>
                        {collaborator.name}
                      </span>
                    </div>
                  ) : null
                )}
              </ViewportPortal>
            </ReactFlow>
          </ContextMenuTrigger>
          {menu && target && (
            <ContextMenuContent
              className="w-56"
              // An item that opened something to type in, such as a new comment, keeps the keyboard there.
              onCloseAutoFocus={event => {
                if (document.activeElement?.closest("input, textarea, [contenteditable]")) event.preventDefault();
              }}>
              {menu(target)}
            </ContextMenuContent>
          )}
        </ContextMenu>
        {graph.resources.length === 0 && graph.operations.length === 0 && graph.notes.length === 0 && (
          <p className="pointer-events-none absolute inset-0 grid place-items-center text-sm text-muted-foreground">
            {empty}
          </p>
        )}
        {refused && (
          <div
            className="pointer-events-none absolute inset-x-0 top-3 flex justify-center"
            style={{ paddingLeft: insets.left, paddingRight: insets.right }}>
            <p
              key={refused.at}
              role="alert"
              className="pointer-events-auto flex max-w-lg items-center gap-2 rounded-lg border border-destructive/40 bg-card py-1.5 pr-1.5 pl-3 text-sm shadow-md">
              <span className="min-w-0 flex-1">{refused.message}</span>
              {onDismissRefusal && (
                <Button
                  variant="ghost"
                  size="icon-xs"
                  aria-label="Close"
                  onClick={onDismissRefusal}>
                  <XIcon />
                </Button>
              )}
            </p>
          </div>
        )}
        <FloatingFront ref={setFront} />
      </div>
    </GraphCanvasContext>
  );
}
