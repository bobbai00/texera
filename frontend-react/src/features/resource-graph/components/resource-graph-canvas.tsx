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
  useNodesState,
  useReactFlow,
} from "@xyflow/react";
import {
  type DragEvent,
  type KeyboardEvent,
  type MouseEvent,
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
import { typing } from "@/components/canvas/keys";
import { operatorDragType } from "@/components/canvas/operator-drag";
import { ClosableAlert } from "@/components/feedback/closable-alert";
import { useFloatingInsets } from "@/components/floating/area-context";
import { FloatingFront } from "@/components/floating/floating-front";
import type { Insets } from "@/components/floating/geometry";
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from "@/components/ui/context-menu";
import type { OperatorProgress, OperatorResults } from "@/lib/execution/client";
import type { CanvasTarget, GraphEditing, GraphOpening, Refusal } from "@/lib/resource-graph/canvas";
import { resourceGraphOf } from "@/lib/resource-graph/graph";
import { resultStatusesOf } from "@/lib/resource-graph/states";
import type { Reader } from "@/lib/sign-in";
import { currentTheme, subscribeToTheme } from "@/lib/theme";
import type { PortSchemas } from "@/lib/workflow/compilation";
import type { Marks } from "@/lib/workflow/diff";
import { type OperationNode, placesOf, type Point, type WorkflowContent } from "@/lib/workflow/model";
import type { OperatorSchema } from "@/lib/workflow/operator-schema";
import type { Collaborator } from "@/lib/workflow/presence";
import { draftNoteId, edgesOf, type GraphNode, nodesOf, partnersOf, presenceOf, stillThere } from "../graph-elements";
import { useCanvasSelection } from "../use-canvas-selection";
import { useCanvasView } from "../use-canvas-view";
import { useHandlesMeasured } from "../use-handles-measured";
import { CanvasPointers } from "./canvas-pointers";
import { GraphCanvasContext, type NodeActions } from "./graph-canvas";
import { CapsuleNode, MarkNode, TileNode } from "./graph-nodes";

export interface ResourceGraphCanvasProps extends NodeActions {
  /** The workflow, as it is now: the canvas follows it as anyone changes it. */
  content: WorkflowContent;
  /** Each operator type the backend offers, by its name. */
  schemas: Map<string, OperatorSchema>;
  /** The columns each operation puts out on each of its outputs, as the compiling service last said. */
  outputSchemas?: PortSchemas;
  /** What each operation is doing in the execution being shown, by its id. */
  progress?: Record<string, OperatorProgress>;
  /** What the execution being shown kept of each operation's outputs, by its id and then each output's index. */
  results?: Record<string, OperatorResults>;
  /**
   * What the card of a kept result holds, by its operation and its output's index, from the feature that executes the
   * workflow: without it, none opens.
   */
  result?: (operationId: string, port: number) => ReactNode;
  /** What an operation's card holds: its settings. Without it, no operation opens. */
  settings?: (operation: OperationNode) => ReactNode;
  /** What an operation's card holds of the executions that ran it, by its id, on a tab beside its settings. */
  operatorExecutions?: (operationId: string) => ReactNode;
  /** Others in the workflow's room: each is drawn at what they selected, and their pointer where it is. */
  collaborators?: Collaborator[];
  /** Who opens a version, among whose resources it is looked up then: the user's, or, for a guest, the public ones. */
  reader?: Reader;
  /** What the canvas says while nothing is on the workflow. */
  empty?: string;
  /** The card that is open, one at a time: the page's to keep, as it may claim the operation that is open. */
  opened?: GraphOpening;
  /** Opens a card, or, without one, closes the one that is open: without it, no card opens. */
  onOpen?: (opened: GraphOpening | undefined) => void;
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
  /** What another feature says over the canvas, as that an execution waits for a person's approval. */
  notice?: ReactNode;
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

/** The least the canvas draws the graph at: the fit button shows a large graph whole, on a phone's screen too. */
const smallestZoom = 0.2;
/** The room between the canvas's own controls and its edge, or a panel docked there. */
const controlGap = 12;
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
  operatorExecutions,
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
  notice,
  refused,
  onDismissRefusal,
  onSelect,
  editing,
  menu,
  onPoint,
  onAddFrom,
  onRemove,
  executeUpTo,
  keeping,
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
    collaborators.map(({ clientId, name, worksFor, color, selection: theirs, editing: edits }) => ({
      clientId,
      name,
      worksFor,
      color,
      selection: theirs,
      ...(edits && { editing: { operatorId: edits.operatorId, since: edits.since } }),
    }))
  );
  const present = useMemo(() => presenceOf(JSON.parse(presenceKey) as Collaborator[]), [presenceKey]);

  // What the page does on a node, when it is done there, is asked of the page as it is then. So the nodes are drawn again
  // when what they show changes, not each time the page gives these anew, as it may each time someone's pointer moves.
  const page = useRef({ onOpen, onAddFrom, onRemove });
  useLayoutEffect(() => {
    page.current = { onOpen, onAddFrom, onRemove };
  });
  const open = useCallback((card: GraphOpening | undefined) => page.current.onOpen?.(card), []);
  const addFrom = useCallback((id: string) => page.current.onAddFrom?.(id), []);
  const remove = useCallback((operationId: string) => page.current.onRemove?.(operationId), []);

  // A card closes once what it shows is gone: an operation someone removed, or a result that opens no more.
  const there =
    asked !== undefined &&
    stillThere(asked, graph, statuses, result !== undefined, settings !== undefined, keeping !== undefined);
  const opened = there ? asked : undefined;
  useEffect(() => {
    if (asked !== undefined && !there) open(undefined);
  }, [asked, there, open]);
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
  // What is selected is the page's to say (`useCanvasSelection`): the canvas draws the selection the page answers.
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
  useHandlesMeasured();

  const { report, isChosen, choose } = useCanvasSelection(selection, onSelect, drawn, lines);
  const { padding, cardRoom } = useCanvasView({ insets, opened, front, shown, places, report });
  const { screenToFlowPosition } = useReactFlow<GraphNode>();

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
  const placeOf = useCallback(
    (event: { clientX: number; clientY: number }): Point => {
      const { x, y } = screenToFlowPosition({ x: event.clientX, y: event.clientY });
      return { x: Math.round(x), y: Math.round(y) };
    },
    [screenToFlowPosition]
  );
  /**
   * A right-click on a node or a line acts on the selection: on it alone, unless it is selected already. It stays the
   * same from one drawing of the canvas to the next: React Flow draws every node and line again when it is given anew.
   */
  const openOn = useCallback(
    (event: MouseEvent, { id }: { id: string }) => {
      if (!isChosen(id)) report([id]);
      setTarget({ at: placeOf(event), onSelection: true });
    },
    [isChosen, report, placeOf]
  );

  /**
   * The canvas's keys, pressed on the canvas or on a node or a line of it: Escape selects nothing, and on a workflow the
   * user may change, Ctrl+A selects everything, and Backspace and Delete delete what is selected. Deleting goes through
   * the workflow, which may keep some of it, and takes only what was selected: not the reads into an operation that
   * someone else holds and that stays. What is pressed anywhere else, as in a dialog or a panel, is not the canvas's.
   */
  function handleKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (!(event.target instanceof Node && event.currentTarget.contains(event.target)) || typing(event.target)) return;
    if (event.key === "Escape") report([]);
    if (!editing) return;
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "a") {
      event.preventDefault();
      report([...Object.keys(places), ...content.reads.map(read => read.id)]);
    }
    if (event.key === "Backspace" || event.key === "Delete") editing.onDelete([...selection]);
  }

  function handleDrop(event: DragEvent) {
    const operatorType = event.dataTransfer.getData(operatorDragType);
    if (!operatorType || !editing) return;
    event.preventDefault();
    editing.onAddOperation(operatorType, placeOf(event));
  }

  const adds = onAddFrom !== undefined;
  const removes = onRemove !== undefined;
  const canvas = useMemo(
    () => ({
      front,
      cardRoom,
      opened,
      onOpen: open,
      result,
      settings,
      operatorExecutions,
      reader,
      present,
      ...(adds && { onAddFrom: addFrom }),
      ...(removes && { onRemove: remove }),
      executeUpTo,
      keeping,
      editable,
    }),
    [
      front,
      cardRoom,
      opened,
      open,
      result,
      settings,
      operatorExecutions,
      reader,
      present,
      adds,
      addFrom,
      removes,
      remove,
      executeUpTo,
      keeping,
      editable,
    ]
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
              nodesDraggable={editable}
              nodesConnectable={editable}
              elementsSelectable={editable}
              nodesFocusable={false}
              connectOnClick={false}
              connectionRadius={connectionRadius}
              // The canvas deletes by its own keys (`handleKeyDown`): React Flow's would take them anywhere on the page.
              deleteKeyCode={null}
              // A double click opens nothing more, and zooms nothing.
              zoomOnDoubleClick={false}
              onPaneClick={() => open(undefined)}
              onNodeContextMenu={openOn}
              onEdgeContextMenu={openOn}
              onSelectionContextMenu={event => setTarget({ at: placeOf(event), onSelection: true })}
              onPaneContextMenu={event => {
                report([]);
                setTarget({ at: placeOf(event), onSelection: false });
              }}
              onKeyDown={handleKeyDown}
              onDragOver={event => event.preventDefault()}
              onDrop={handleDrop}
              onPointerMove={event => onPoint?.(placeOf(event))}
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
              <CanvasPointers collaborators={collaborators} />
            </ReactFlow>
          </ContextMenuTrigger>
          {menu && target && (
            <ContextMenuContent
              className="w-56"
              // An item that opened something to type in, such as a new comment, keeps the keyboard there.
              onCloseAutoFocus={event => {
                if (typing(document.activeElement)) event.preventDefault();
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
        {/* What is said over the canvas stands at its top, between the panels, and lets the pointer through beside it. */}
        <div
          aria-live="polite"
          className="pointer-events-none absolute inset-x-0 top-3 flex flex-col items-center gap-2 *:pointer-events-auto"
          style={{ paddingLeft: insets.left, paddingRight: insets.right }}>
          {notice}
          {refused && (
            <ClosableAlert
              // Another refusal is said anew, as an alert.
              key={refused.at}
              message={refused.message}
              onClose={onDismissRefusal}
            />
          )}
        </div>
        <FloatingFront ref={setFront} />
      </div>
    </GraphCanvasContext>
  );
}
