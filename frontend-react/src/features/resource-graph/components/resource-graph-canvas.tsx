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
  MarkerType,
  ReactFlow,
  ReactFlowProvider,
  useNodesInitialized,
  useNodesState,
  useReactFlow,
  useStoreApi,
} from "@xyflow/react";
import {
  type CSSProperties,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { CommentNode, type CommentNodeType } from "@/components/canvas/comment-node";
import { useFloatingInsets } from "@/components/floating/area-context";
import { FloatingFront } from "@/components/floating/floating-front";
import type { Insets } from "@/components/floating/geometry";
import { earlierWords, type OperatorProgress, type OperatorResult } from "@/lib/execution/client";
import { type Operation, type ResourceGraph, type ResultNode, resourceGraphOf } from "@/lib/resource-graph/graph";
import { joinedResult, resourceGraphLayout } from "@/lib/resource-graph/layout";
import { type ResultStatus, resultStatusesOf } from "@/lib/resource-graph/states";
import { firstViewport } from "@/lib/resource-graph/view";
import type { Reader } from "@/lib/sign-in";
import { currentTheme, subscribeToTheme } from "@/lib/theme";
import type { PortSchemas } from "@/lib/workflow/compilation";
import type { Operator, Point, WorkflowContent } from "@/lib/workflow/model";
import { typeName } from "@/lib/workflow/operator-name";
import type { OperatorSchema } from "@/lib/workflow/operator-schema";
import type { Collaborator } from "@/lib/workflow/room";
import { GraphCanvasContext, type GraphChanges, type Opened } from "./graph-canvas";
import {
  CapsuleNode,
  type CapsuleNodeType,
  MarkNode,
  type MarkNodeType,
  TileNode,
  type TileNodeType,
} from "./graph-nodes";

export interface ResourceGraphCanvasProps extends GraphChanges {
  /** The workflow document the graph is read from, as it is now: the graph follows it as anyone changes it. */
  content: WorkflowContent;
  /** Each operator type the backend offers, by its name: what an operator reads is read from its settings by it. */
  schemas: Map<string, OperatorSchema>;
  /** The columns each operator puts out on each of its outputs, as the compiling service last said. */
  outputSchemas?: PortSchemas;
  /** What each operator is doing in the execution being shown, by its id. */
  progress?: Record<string, OperatorProgress>;
  /** What the execution being shown kept of each operator's first output, by its id. */
  results?: Record<string, OperatorResult>;
  /** What the card of a kept result holds, from the feature that executes the workflow: without it, none opens. */
  result?: (operatorId: string) => ReactNode;
  /** What an operation's card holds: its operator's settings, to read. Without it, no operation opens. */
  settings?: (operator: Operator) => ReactNode;
  /** Others in the workflow's room: each is drawn at the operation whose operator they selected or edit. */
  collaborators?: Collaborator[];
  /** Who opens a version, among whose resources it is looked up then: the user's, or, for a guest, the public ones. */
  reader?: Reader;
  /** What the canvas says while nothing is on the graph: by default, that the workflow has no operators yet. */
  empty?: string;
  /** A card to open, as an added operation's: it opens each time this is given anew, and closes as any card does. */
  opening?: Opened;
}

/** What the canvas says while nothing is on a workflow's graph. */
const noOperators = "The workflow has no operators yet: what they read and make shows here.";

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

const nodeTypes = { capsule: CapsuleNode, tile: TileNode, mark: MarkNode, comment: CommentNode };
type GraphNode = CapsuleNodeType | TileNodeType | MarkNodeType | CommentNodeType;

/**
 * What a node of the graph is on the canvas: nothing to select, move or remove, as the graph places itself and is
 * changed only in the workflow. The keyboard goes to what it holds, a button or a link, not to the node around it,
 * which React Flow's words of how a node is selected and moved would describe; and it takes the pointer, which React
 * Flow gives no node that cannot be selected or moved.
 */
const still = {
  selectable: false,
  draggable: false,
  deletable: false,
  connectable: false,
  focusable: false,
  domAttributes: { "aria-roledescription": undefined, "aria-describedby": undefined },
  style: { pointerEvents: "all" },
} as const;

/** How a line is drawn: in the muted color, dashed where what it leads to is only planned, which nothing else is. */
const lineColor = "var(--muted-foreground)";
const lineStyle = (planned: boolean): CSSProperties => ({
  stroke: lineColor,
  strokeWidth: 1.5,
  ...(planned && { strokeDasharray: "4 4" }),
});
/** A line that an operation makes along ends in an arrow at what it makes. */
const arrow = { type: MarkerType.ArrowClosed, width: 14, height: 14, color: lineColor };
/** A line is for the eye alone: nothing selects or removes it, and the nodes say, in their order, what it joins. */
const lineOnly = {
  selectable: false,
  focusable: false,
  deletable: false,
  reconnectable: false,
  domAttributes: { "aria-hidden": true },
} as const;

const nobody: Collaborator[] = [];

/**
 * The canvas of a workflow as a graph of resources (design/workflow-graph.md): the versions of datasets and models it reads
 * and the external resources it was made from, each once, as capsules; each output of each operator as a result, a
 * tile whose outline says where it stands in the execution shown; and each operator once, as the operation that makes
 * its results from what it reads, drawn where its lines meet. It lays itself out from left to right, and follows the
 * workflow as anyone changes it, with whoever else is in the room at the operation they selected. A version opens what
 * the backend says of it, an external resource its page, a kept result its rows, and an operation its operator's
 * settings, one card at a time. Nobody places a node. On a page that changes the graph (`GraphChanges`), an operation
 * is added from what it reads and removed from its card, and the workflow is executed up to a result from the result;
 * elsewhere nothing on it is changed here.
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
  empty = noOperators,
  opening,
  onAddFrom,
  onRemove,
  executeUpTo,
  insets,
}: ResourceGraphCanvasProps & { insets: Insets }) {
  const theme = useSyncExternalStore(subscribeToTheme, currentTheme);
  const graph = useMemo(() => resourceGraphOf(content, schemas), [content, schemas]);
  const places = useMemo(
    () => resourceGraphLayout(graph, content.operatorPositions),
    [graph, content.operatorPositions]
  );
  const statuses = useMemo(
    () => resultStatusesOf(graph, { progress, results, outputSchemas }),
    [graph, progress, results, outputSchemas]
  );
  // Others move their pointers all the time: what is drawn of them changes only when where they are does.
  const presenceKey = JSON.stringify(
    collaborators.map(({ clientId, name, color, selection, editing }) => ({
      clientId,
      name,
      color,
      selection,
      ...(editing && { editing: { operatorId: editing.operatorId, since: editing.since } }),
    }))
  );
  const present = useMemo(() => presenceOf(JSON.parse(presenceKey) as Collaborator[]), [presenceKey]);

  const [opened, setOpened] = useState<Opened>();
  // A card the page opens, once each time it asks.
  const [asked, setAsked] = useState(opening);
  if (opening !== asked) {
    setAsked(opening);
    if (opening) setOpened(opening);
  }
  // A card closes once what it shows is gone: an operation someone removed, a result the execution shown did not keep.
  if (opened && !stillThere(opened, graph, statuses, result !== undefined, settings !== undefined)) {
    setOpened(undefined);
  }
  const [front, setFront] = useState<HTMLElement | null>(null);

  const drawn = useMemo(
    () => nodesOf(graph, places, statuses, results, schemas),
    [graph, places, statuses, results, schemas]
  );
  // What React Flow knows of a node stays when the graph changes: its measured size, without which it is not drawn.
  const [nodes, setNodes, onNodesChange] = useNodesState<GraphNode>([]);
  useEffect(() => {
    setNodes(current => {
      const before = new Map(current.map(node => [node.id, node]));
      return drawn.map(node => ({ ...before.get(node.id), ...node }));
    });
  }, [drawn, setNodes]);
  const edges = useMemo(() => edgesOf(graph, statuses, progress), [graph, statuses, progress]);

  // What is fitted into view goes in the part of the canvas no docked panel covers, with room around it.
  const padding = useMemo(() => {
    const px = (inset: number): `${number}px` => `${inset + fitGap}px`;
    return { top: px(insets.top), right: px(insets.right), bottom: px(insets.bottom), left: px(insets.left) };
  }, [insets]);
  const store = useStoreApi<GraphNode>();
  const { getViewport, setViewport, getNodes, getNodesBounds } = useReactFlow<GraphNode>();
  // The graph is shown once, as soon as its nodes are measured, before it is painted, between the panels: whole where
  // its cards can still be read so, and otherwise from its left end, where it is read from, at the size they can. The
  // fit button shows it whole at any size down to the smallest.
  const measured = useNodesInitialized();
  const shown = useRef(false);
  useLayoutEffect(() => {
    const placed = getNodes();
    if (shown.current || !measured || placed.length === 0) return;
    shown.current = true;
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

  const canvas = useMemo(
    () => ({ front, opened, onOpen: setOpened, result, settings, reader, present, onAddFrom, onRemove, executeUpTo }),
    [front, opened, result, settings, reader, present, onAddFrom, onRemove, executeUpTo]
  );

  return (
    <GraphCanvasContext value={canvas}>
      {/* The canvas and, in front of it, the layer where an open card is drawn. */}
      <div className="relative size-full">
        <ReactFlow
          aria-label="Resource graph"
          className="outline-none"
          colorMode={theme}
          nodeTypes={nodeTypes}
          nodes={nodes}
          edges={edges}
          onNodesChange={onNodesChange}
          nodesDraggable={false}
          nodesConnectable={false}
          nodesFocusable={false}
          edgesFocusable={false}
          elementsSelectable={false}
          deleteKeyCode={null}
          // A double click opens nothing more, and zooms nothing.
          zoomOnDoubleClick={false}
          onPaneClick={() => setOpened(undefined)}
          minZoom={smallestZoom}
          // React Flow's own note in the corner would lie over the canvas.
          proOptions={{ hideAttribution: true }}>
          <Background />
          {/* The controls stand in the corner the panels leave free, beside a docked one. */}
          <Controls
            showInteractive={false}
            position="bottom-right"
            orientation="horizontal"
            fitViewOptions={{ maxZoom: 1, padding }}
            style={{ marginRight: insets.right + controlGap, marginBottom: insets.bottom + controlGap }}
          />
        </ReactFlow>
        {graph.resources.length === 0 && graph.operations.length === 0 && graph.notes.length === 0 && (
          <p className="pointer-events-none absolute inset-0 grid place-items-center text-sm text-muted-foreground">
            {empty}
          </p>
        )}
        <FloatingFront ref={setFront} />
      </div>
    </GraphCanvasContext>
  );
}

/** Who else is at each operation, by its id: whoever selected its operator, and whoever edits it. */
function presenceOf(collaborators: Collaborator[]): Record<string, Collaborator[]> {
  const present: Record<string, Collaborator[]> = {};
  for (const collaborator of collaborators) {
    const at = new Set(collaborator.selection);
    if (collaborator.editing) at.add(collaborator.editing.operatorId);
    for (const id of at) (present[id] ??= []).push(collaborator);
  }
  return present;
}

/** Whether a result shows what is kept of it: the app reads what an operator kept of its first output alone. */
const resultOpens = (node: ResultNode, status: ResultStatus | undefined) => status?.state === "kept" && node.port === 0;

/** Whether what is open is still on the graph, and still opens. */
function stillThere(
  opened: Opened,
  graph: ResourceGraph,
  statuses: Record<string, ResultStatus>,
  resultsOpen: boolean,
  operationsOpen: boolean
): boolean {
  if (opened.kind === "operation") {
    return operationsOpen && graph.operations.some(operation => operation.id === opened.id);
  }
  const node = graph.resources.find(each => each.id === opened.id);
  return resultsOpen && node?.kind === "result" && resultOpens(node, statuses[node.id]);
}

/** The nodes of the canvas, each at its place on the graph. */
function nodesOf(
  graph: ResourceGraph,
  places: Record<string, Point>,
  statuses: Record<string, ResultStatus>,
  results: Record<string, OperatorResult> | undefined,
  schemas: Map<string, OperatorSchema>
): GraphNode[] {
  const operations = new Map(graph.operations.map(operation => [operation.id, operation]));
  const at = (id: string) => places[id] ?? { x: 0, y: 0 };
  const nodes: GraphNode[] = [];
  for (const resource of graph.resources) {
    if (resource.kind !== "result") {
      nodes.push({ ...still, id: resource.id, type: "capsule", position: at(resource.id), data: { resource } });
      continue;
    }
    const operation = operations.get(resource.operation)!;
    const status = statuses[resource.id];
    const kept = resource.port === 0 ? results?.[operation.id] : undefined;
    const earlier = kept && status.state === "kept" ? earlierWords(kept) : undefined;
    nodes.push({
      ...still,
      id: resource.id,
      type: "tile",
      position: at(resource.id),
      data: {
        result: resource,
        status,
        name: operation.name,
        // Of several outputs, each says which it is: by the name its operator gives it, or by its place.
        ...(operation.makes.length > 1 && { port: resource.portName || `Output ${resource.port + 1}` }),
        ...(earlier && { earlier }),
        opens: resultOpens(resource, status),
      },
    });
  }
  for (const operation of graph.operations) {
    nodes.push({
      ...still,
      id: operation.id,
      type: "mark",
      position: at(operation.id),
      data: {
        operation,
        typeName: typeName(operation.operator.operatorType, schemas),
        joined: joinedResult(operation) !== undefined,
      },
    });
  }
  for (const note of graph.notes) {
    nodes.push({
      ...still,
      id: note.id,
      type: "comment",
      position: at(note.id),
      ariaLabel: `Comment by ${note.comments.at(0)?.creatorName ?? "nobody"}`,
      data: { comments: note.comments },
    });
  }
  return nodes;
}

/**
 * The lines of the canvas: from each resource an operation reads to the operation, and from the operation to each
 * result it makes, with an arrow. The line to a result that is one unit with its operation is the short straight one
 * between them. A line is dashed where it leads to what is only planned: an operation none of whose results was made,
 * and a result not made yet.
 */
function edgesOf(
  graph: ResourceGraph,
  statuses: Record<string, ResultStatus>,
  progress: Record<string, OperatorProgress> | undefined
): Edge[] {
  const planned = (operation: Operation) =>
    operation.makes.length > 0
      ? operation.makes.every(id => statuses[id]?.state === "planned")
      : operation.disabled || progress?.[operation.id] === undefined;
  const edges: Edge[] = [];
  for (const operation of graph.operations) {
    const reading = lineStyle(planned(operation));
    for (const { resource } of operation.reads) {
      edges.push({
        ...lineOnly,
        id: `read:${resource}->${operation.id}`,
        source: resource,
        target: operation.id,
        type: "smoothstep",
        style: reading,
      });
    }
    const joined = joinedResult(operation);
    for (const made of operation.makes) {
      edges.push({
        ...lineOnly,
        id: `made:${operation.id}->${made}`,
        source: operation.id,
        target: made,
        type: made === joined ? "straight" : "smoothstep",
        style: lineStyle(statuses[made]?.state === "planned"),
        markerEnd: arrow,
      });
    }
  }
  return edges;
}
