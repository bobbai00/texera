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

import { cn } from "cn";
import { MinusIcon, PlusIcon, ScanIcon, XIcon } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Lineage, LineageResult } from "@/components/resource/catalog";
import { Button } from "@/components/ui/button";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { layOut, px } from "../layout";
import { type Level, touching, viewOf } from "../model";
import { ExecutionBox, type Lighting, ResultTile, SourceCard, WorkflowCard } from "./lineage-cards";

/** How far the graph zooms out and in, and how large a fitted graph may be drawn. */
const ZOOMS = { least: 0.4, most: 1.6, step: 1.2, fitted: 1.1 };
/** The room around the drawing, in pixels. */
const MARGIN = 24;

const clamp = (zoom: number) => Math.min(ZOOMS.most, Math.max(ZOOMS.least, zoom));

export interface LineageGraphProps {
  lineage: Lineage;
  className?: string;
  /**
   * Where a result came from, by the workflow whose execution kept it, from the feature that reads executions' records:
   * a result's tile opens it beside the graph. Without it, a result opens nothing.
   */
  history?: (result: LineageResult, workflow: number) => ReactNode;
}

/**
 * The lineage graph of a resource: what it came from and what came of it, as the first prototype drew it. Zoomed out
 * it shows the resources, zoomed in their versions, with each execution off the version it executed and the results
 * it kept. The pointer on a thing lights what it touches. It is drawn to fit, and zooms with its buttons, or with the
 * wheel while Ctrl or ⌘ is held; it scrolls, or is dragged by its background, to look around. A result opens where it
 * came from beside the graph, where the page gives that.
 */
export function LineageGraph({ lineage, className, history }: LineageGraphProps) {
  // The boxes whose earlier versions the reader opened.
  const [opened, setOpened] = useState<ReadonlySet<string>>(() => new Set());
  const view = useMemo(() => viewOf(lineage, opened), [lineage, opened]);
  const fold = (box: string) =>
    setOpened(was => {
      const next = new Set(was);
      if (!next.delete(box)) next.add(box);
      return next;
    });
  const [level, setLevel] = useState<Level>("versions");
  const layout = useMemo(() => layOut(view, level), [view, level]);
  const [zoom, setZoom] = useState(1);
  const [hot, setHot] = useState<string>();
  const lit = useMemo(() => (hot ? touching(view, hot) : undefined), [view, hot]);
  // The result whose history is open, by its id on the graph, while it is on it.
  const [shownId, show] = useState<string>();
  const shown = shownId === undefined ? undefined : view.results.get(shownId);
  const shownWorkflow = shown && lineage.executions.find(execution => execution.eid === shown.result.eid)?.workflow;
  const viewport = useRef<HTMLDivElement>(null);
  const [width, height] = [px(layout.width), px(layout.height)];

  // Drawn to fit its room, never larger than a little over its own size: when it is first drawn and at each level, and
  // when the reader asks. Opening a box's earlier versions keeps the zoom the reader has.
  const fit = useCallback(() => {
    const room = viewport.current;
    if (!room || width === 0) return;
    const across = (room.clientWidth - 2 * MARGIN) / width;
    const down = (room.clientHeight - 2 * MARGIN) / height;
    setZoom(clamp(Math.min(across, down, ZOOMS.fitted)));
  }, [width, height]);
  const fittedAt = useRef<Level>(undefined);
  useLayoutEffect(() => {
    if (fittedAt.current === level) return;
    fittedAt.current = level;
    fit();
  }, [fit, level]);

  // Ctrl or ⌘ and the wheel zoom, as on the canvas; the wheel alone scrolls. A wheel listener that keeps the page from
  // zooming must not be passive, which React's is.
  useEffect(() => {
    const room = viewport.current;
    if (!room) return;
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      setZoom(zoom => clamp(zoom * (event.deltaY < 0 ? 1.08 : 1 / 1.08)));
    };
    room.addEventListener("wheel", onWheel, { passive: false });
    return () => room.removeEventListener("wheel", onWheel);
  }, []);

  // Dragged by its background, the graph scrolls with the pointer.
  const drag = useRef<{ x: number; y: number; left: number; top: number }>(undefined);
  const light = (id: string): Lighting => ({
    lit: hot !== undefined && lit?.has(id) === true,
    dim: lit !== undefined && !lit.has(id),
    onHover: setHot,
  });

  return (
    <div className={cn("flex min-h-0 flex-col overflow-hidden rounded-xl border bg-background", className)}>
      <div className="flex shrink-0 items-center justify-end gap-1 border-b bg-card px-2 py-1.5">
        <ToggleGroup
          type="single"
          variant="outline"
          size="sm"
          aria-label="Show"
          value={level}
          onValueChange={value => value && setLevel(value as Level)}>
          <ToggleGroupItem value="resources">Resources</ToggleGroupItem>
          <ToggleGroupItem value="versions">Versions</ToggleGroupItem>
        </ToggleGroup>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="Zoom out"
          title="Zoom out"
          disabled={zoom <= ZOOMS.least}
          onClick={() => setZoom(zoom => clamp(zoom / ZOOMS.step))}>
          <MinusIcon />
        </Button>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="Zoom in"
          title="Zoom in"
          disabled={zoom >= ZOOMS.most}
          onClick={() => setZoom(zoom => clamp(zoom * ZOOMS.step))}>
          <PlusIcon />
        </Button>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="Fit"
          title="Fit the graph in view"
          onClick={fit}>
          <ScanIcon />
        </Button>
      </div>
      <div className="flex min-h-0 flex-1">
        <div
          ref={viewport}
          role="figure"
          aria-label="Lineage graph"
          className="relative min-h-0 min-w-0 flex-1 cursor-grab overflow-auto bg-muted/25 active:cursor-grabbing"
          onPointerDown={event => {
            // Only the background drags: a press on a thing drawn is for it.
            const target = event.target as Element;
            if (target !== event.currentTarget && !target.hasAttribute("data-lineage-canvas")) return;
            const room = event.currentTarget;
            drag.current = { x: event.clientX, y: event.clientY, left: room.scrollLeft, top: room.scrollTop };
            room.setPointerCapture(event.pointerId);
          }}
          onPointerMove={event => {
            if (!drag.current) return;
            event.currentTarget.scrollLeft = drag.current.left - (event.clientX - drag.current.x);
            event.currentTarget.scrollTop = drag.current.top - (event.clientY - drag.current.y);
          }}
          onPointerUp={() => {
            drag.current = undefined;
          }}>
          {/* As large as the drawing is drawn, so that the room scrolls over all of it. */}
          <div
            data-lineage-canvas
            className="relative"
            style={{ width: width * zoom + 2 * MARGIN, height: height * zoom + 2 * MARGIN }}>
            <div
              data-lineage-canvas
              className="absolute origin-top-left"
              style={{ left: MARGIN, top: MARGIN, width, height, transform: `scale(${zoom})` }}>
              {layout.columns.map(column => (
                <div
                  key={column.key}
                  className="pointer-events-none absolute flex items-baseline gap-2 text-xs font-semibold tracking-widest text-muted-foreground uppercase"
                  style={{ left: px(column.x), top: px(column.y) + 4 }}>
                  {column.label}
                  <span className="font-normal tracking-normal tabular-nums">{column.count}</span>
                </div>
              ))}
              <svg
                aria-hidden
                className="pointer-events-none absolute inset-0 overflow-visible"
                width={width}
                height={height}
                viewBox={`0 0 ${layout.width} ${layout.height}`}>
                {layout.arrows.map(arrow => {
                  const lighted = lit !== undefined && lit.has(arrow.from) && lit.has(arrow.to);
                  return (
                    <g
                      key={arrow.key}
                      data-lineage-arrow={arrow.relation}
                      data-lineage-dashed={arrow.dashed ? "true" : undefined}
                      className={cn(
                        "transition-opacity",
                        lighted ? "text-primary" : "text-muted-foreground",
                        lit !== undefined && !lighted && "opacity-30"
                      )}>
                      <path
                        d={arrow.path}
                        fill="none"
                        stroke="currentColor"
                        strokeWidth={lighted ? 2 : 1.3}
                        strokeDasharray={arrow.dashed ? "5 4" : undefined}
                        vectorEffect="non-scaling-stroke"
                      />
                      <polygon
                        points={arrow.tip}
                        fill="currentColor"
                      />
                    </g>
                  );
                })}
              </svg>
              {[...view.boxes.values()].map(box => {
                const place = layout.places.get(box.id);
                if (!place) return null;
                const Card = box.role === "workflow" ? WorkflowCard : SourceCard;
                return (
                  <Card
                    key={box.id}
                    view={view}
                    box={box}
                    level={level}
                    place={place}
                    light={light(box.id)}
                    onFold={fold}
                  />
                );
              })}
              {[...view.runs.values()].map(run => {
                const place = layout.places.get(run.id);
                return (
                  place && (
                    <ExecutionBox
                      key={run.id}
                      item={run}
                      place={place}
                      light={light(run.id)}
                    />
                  )
                );
              })}
              {[...view.results.values()].map(result => {
                const place = layout.places.get(result.id);
                return (
                  place && (
                    <ResultTile
                      key={result.id}
                      item={result}
                      place={place}
                      light={light(result.id)}
                      onOpen={history && (() => show(was => (was === result.id ? undefined : result.id)))}
                      open={result.id === shownId}
                    />
                  )
                );
              })}
            </div>
          </div>
        </div>
        {history && shown && shownWorkflow !== undefined && (
          <aside
            aria-label={`Where ${shown.result.operatorName} came from`}
            className="flex w-96 shrink-0 flex-col border-l bg-card">
            <div className="flex items-center gap-2 border-b px-3 py-1.5">
              <h2 className="min-w-0 flex-1 truncate text-sm font-semibold">
                Where {shown.result.operatorName} came from
              </h2>
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label="Close the history"
                onClick={() => show(undefined)}>
                <XIcon />
              </Button>
            </div>
            <div className="min-h-0 flex-1 overflow-auto p-3">{history(shown.result, shownWorkflow)}</div>
          </aside>
        )}
      </div>
    </div>
  );
}
