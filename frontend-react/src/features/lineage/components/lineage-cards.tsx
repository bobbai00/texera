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

// What a lineage graph draws, each at the place and the size the layout gives it: a box for each resource, with a
// row for each of its versions zoomed in; an execution; a result it kept. A name opens the resource's page, a row the
// page at that version. Everything is drawn at the graph's own size, a unit of the layout being UNIT pixels (layout.ts),
// and the graph scales the whole drawing to zoom.

import { cn } from "cn";
import {
  BoxIcon,
  CheckCircle2Icon,
  CpuIcon,
  DatabaseIcon,
  FolderGit2Icon,
  Loader2Icon,
  LockIcon,
  type LucideIcon,
  Rows3Icon,
  WorkflowIcon,
  XCircleIcon,
} from "lucide-react";
import type { CSSProperties, ReactNode } from "react";
import { PageLink, type PageTarget } from "@/components/layout/page-link";
import type { LineageExecution } from "@/components/resource/catalog";
import { resourceKinds, resourcePage } from "@/components/resource/kinds";
import { formatDuration, formatRows } from "@/lib/format";
import { unitSize } from "../api";
import { LIST_PAD, type Place, px, SIZES } from "../layout";
import type { BoxItem, Level, LineageView, ResultItem, RowItem, RunItem } from "../model";

/** How a drawn thing stands while the pointer is on something: lit when it touches it, dim when it does not. */
export interface Lighting {
  lit: boolean;
  dim: boolean;
  onHover: (id: string | undefined) => void;
}

const placed = ({ x, y, w, h }: Place): CSSProperties => ({ left: px(x), top: px(y), width: px(w), height: px(h) });

/** What the pointer on a thing does: it lights what that thing touches. */
const hovering = (id: string, onHover: Lighting["onHover"]) => ({
  onPointerEnter: () => onHover(id),
  onPointerLeave: () => onHover(undefined),
});

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** A revision as people quote it: its first seven characters. */
const short = (revision?: string) => revision?.slice(0, 7);

const LOOK = {
  data: {
    Icon: DatabaseIcon,
    tone: "text-kind-dataset",
    soft: "bg-kind-dataset/15",
    border: "border-kind-dataset/40",
    word: "Dataset",
  },
  model: {
    Icon: BoxIcon,
    tone: "text-kind-model",
    soft: "bg-kind-model/15",
    border: "border-kind-model/40",
    word: "Model",
  },
  code: {
    Icon: FolderGit2Icon,
    tone: "text-kind-external-resource",
    soft: "bg-kind-external-resource/15",
    border: "border-kind-external-resource/40",
    word: "Repository",
  },
  // A kept result, in the canvas's look for one.
  result: {
    Icon: Rows3Icon,
    tone: "text-primary",
    soft: "bg-primary/10",
    border: "border-primary/40",
    word: "Kept result",
  },
} as const satisfies Record<string, { Icon: LucideIcon; tone: string; soft: string; border: string; word: string }>;

/** A name that opens its page, where it has one. */
function NameLink({ page, name, className }: { page?: PageTarget; name: string; className?: string }) {
  const named = cn("truncate text-sm leading-5 font-semibold", className);
  return page ? (
    <PageLink
      page={page}
      title={name}
      className={cn(named, "hover:underline")}>
      {name}
    </PageLink>
  ) : (
    <span
      title={name}
      className={named}>
      {name}
    </span>
  );
}

/** A dataset, a model or a repository: zoomed out its name and newest version; zoomed in a row for each version of it. */
export function SourceCard({
  view,
  box,
  level,
  place,
  light,
  onFold,
}: {
  view: LineageView;
  box: BoxItem;
  level: Level;
  place: Place;
  light: Lighting;
  /** Opens a box's earlier versions, or folds them back. */
  onFold?: (box: string) => void;
}) {
  const { resource } = box;
  const role = box.role === "model" ? "model" : box.role === "code" ? "code" : "data";
  const look = resource.kind === "result" ? LOOK.result : LOOK[role];
  const readable = resource.readable;
  const name = readable ? (resource.name ?? "") : "Not shared with you";
  const page = readable ? resourcePage({ kind: resource.kind, id: resource.rid }) : undefined;
  const rows = box.rows.map(id => view.rows.get(id) as RowItem);
  const newest = rows[0];
  const zoomedIn = level === "versions";
  const said = [
    look.word,
    role === "code" ? short(resource.revision) : newest && `v${newest.version.vno}`,
    zoomedIn ? "" : (newest?.files ?? box.parts.map(part => part.said)).join(", "),
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <div
      data-lineage-box={box.id}
      data-lineage-role={role}
      data-lineage-focus={view.focus === box.id ? "true" : undefined}
      aria-label={`${look.word} ${name}`}
      {...hovering(box.id, light.onHover)}
      style={placed(place)}
      className={cn(
        "absolute flex flex-col overflow-hidden border bg-card shadow-xs transition-opacity",
        !zoomedIn && role === "data" ? "rounded-3xl" : "rounded-xl",
        readable ? look.border : "border-dashed border-muted-foreground/40",
        view.focus === box.id && "border-primary ring-4 ring-primary/15",
        light.lit && "ring-2 ring-primary/40",
        light.dim && "opacity-40"
      )}>
      <div
        className="flex shrink-0 items-center gap-2 px-2"
        style={{ height: zoomedIn ? px(SIZES.versions.source.head) : "100%" }}>
        <span
          className={cn(
            "grid size-8 shrink-0 place-items-center",
            role === "data" ? "rounded-full" : "rounded-lg",
            readable ? cn(look.soft, look.tone) : "bg-muted text-muted-foreground"
          )}>
          {readable ? <look.Icon className="size-4" /> : <LockIcon className="size-4" />}
        </span>
        <div className="grid min-w-0">
          <NameLink
            page={page}
            name={name}
            className={cn(!readable && "font-medium text-muted-foreground")}
          />
          <span className="truncate text-xs text-muted-foreground">{said}</span>
        </div>
      </div>
      {zoomedIn && role === "code" && box.parts.length > 0 && (
        <ul
          aria-label="What operators were made from"
          className="border-t px-1.5"
          style={{ paddingBlock: px(LIST_PAD / 2) }}>
          {box.parts.map(part => {
            const target =
              readable && part.file
                ? resourceKinds["external-resource"].filePage(resource.rid, part.file, part.symbol)
                : undefined;
            // A function goes by its name, the file it is in by its path, which the pointer on it shows.
            const shown = part.symbol ?? part.said;
            const where = [part.file, part.symbol].filter(Boolean).join(" · ");
            return (
              <li
                key={part.said}
                className="flex items-center px-1.5 font-mono text-xs"
                style={{ height: px(SIZES.versions.code.row) }}>
                {target ? (
                  <PageLink
                    page={target}
                    title={where}
                    aria-label={part.said}
                    className="truncate hover:underline">
                    {shown}
                  </PageLink>
                ) : (
                  <span
                    title={where}
                    className="truncate">
                    {shown}
                  </span>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {zoomedIn && rows.length > 0 && (
        <VersionRows
          box={box}
          height={SIZES.versions.source.row}
          light={light}
          onFold={onFold}>
          {rows.map(row => (
            <VersionRow
              key={row.id}
              row={row}
              height={SIZES.versions.source.row}
              light={light}
              page={
                readable && (resource.kind === "dataset" || resource.kind === "model")
                  ? resourceKinds[resource.kind].versionPage(resource.rid, row.version.id, undefined)
                  : undefined
              }>
              <span
                className="truncate font-mono"
                title={row.files.join(", ")}>
                {row.files.join(", ") || row.version.name}
              </span>
            </VersionRow>
          ))}
        </VersionRows>
      )}
    </div>
  );
}

/** The rows of a box's versions, and under them, for a box with many, the row that opens or folds the earlier ones. */
function VersionRows({
  box,
  height,
  light,
  onFold,
  children,
}: {
  box: BoxItem;
  height: number;
  light: Lighting;
  onFold?: (box: string) => void;
  children: ReactNode;
}) {
  const folded = box.folded;
  const said = folded
    ? `+${plural(folded.versions, "earlier version")}${folded.executions > 0 ? ` · ${plural(folded.executions, "execution")}` : ""}`
    : "Fewer versions";
  return (
    <ul
      aria-label="Versions"
      className="border-t px-1.5"
      style={{ paddingBlock: px(LIST_PAD / 2) }}>
      {children}
      {box.foldable && (
        // The fold stands for the versions in it: their arrows meet it, and it lights them.
        <li
          data-lineage-row={folded?.id}
          {...(folded && hovering(folded.id, light.onHover))}
          className="grid content-center px-1.5 text-xs"
          style={{ height: px(height) }}>
          <button
            type="button"
            aria-expanded={!folded}
            className="truncate text-left text-muted-foreground hover:text-foreground hover:underline"
            onClick={() => onFold?.(box.id)}>
            {said}
          </button>
        </li>
      )}
    </ul>
  );
}

/** A row of a box: one version of it, which opens that version where its page shows versions. Its arrows meet it. */
function VersionRow({
  row,
  height,
  light,
  page,
  children,
  after,
}: {
  row: RowItem;
  height: number;
  light: Lighting;
  page?: PageTarget;
  children?: ReactNode;
  after?: ReactNode;
}) {
  const by = row.version.createdBy;
  const version = <span className="shrink-0 font-semibold tabular-nums">v{row.version.vno}</span>;
  return (
    <li
      data-lineage-row={row.id}
      {...hovering(row.id, light.onHover)}
      className="grid content-center rounded-md px-1.5 text-xs hover:bg-muted/70"
      style={{ height: px(height) }}>
      <span className="flex min-w-0 items-center gap-2">
        {page ? (
          <PageLink
            page={page}
            className="shrink-0 hover:underline"
            aria-label={`Version ${row.version.vno}`}>
            {version}
          </PageLink>
        ) : (
          version
        )}
        <span className="flex min-w-0 flex-1 items-center text-muted-foreground">{children}</span>
        {after}
      </span>
      {by && <span className="truncate text-muted-foreground">by {by}</span>}
    </li>
  );
}

/** How an execution stands, in a word and an icon. */
const OUTCOME: Record<LineageExecution["outcome"], { word: string; Icon: LucideIcon; tone: string }> = {
  completed: { word: "Completed", Icon: CheckCircle2Icon, tone: "text-success" },
  running: { word: "Running", Icon: Loader2Icon, tone: "text-kind-execution" },
  failed: { word: "Failed", Icon: XCircleIcon, tone: "text-destructive" },
  killed: { word: "Stopped", Icon: XCircleIcon, tone: "text-muted-foreground" },
};

/** A workflow: zoomed out its name, newest version and how its newest execution stands; zoomed in a row for each version. */
export function WorkflowCard({
  view,
  box,
  level,
  place,
  light,
  onFold,
}: {
  view: LineageView;
  box: BoxItem;
  level: Level;
  place: Place;
  light: Lighting;
  /** Opens a box's earlier versions, or folds them back. */
  onFold?: (box: string) => void;
}) {
  const { resource } = box;
  const readable = resource.readable;
  const name = readable ? (resource.name ?? "") : "Not shared with you";
  const page = readable ? resourceKinds.workflow.page(resource.rid) : undefined;
  const rows = box.rows.map(id => view.rows.get(id) as RowItem);
  const runs = (view.runsOf.get(box.id) ?? []).map(id => view.runs.get(id) as RunItem);
  const newest = runs[0]?.execution;
  const outcome = newest ? OUTCOME[newest.outcome] : undefined;
  const zoomedIn = level === "versions";
  return (
    <div
      data-lineage-box={box.id}
      data-lineage-role="workflow"
      data-lineage-focus={view.focus === box.id ? "true" : undefined}
      aria-label={`Workflow ${name}`}
      {...hovering(box.id, light.onHover)}
      style={placed(place)}
      className={cn(
        "absolute flex flex-col overflow-hidden rounded-xl border border-primary/45 bg-card shadow-md shadow-primary/15 transition-opacity",
        view.focus === box.id && "border-primary ring-4 ring-primary/15",
        light.lit && "ring-2 ring-primary/40",
        light.dim && "opacity-40"
      )}>
      <div
        className={cn("flex shrink-0 gap-2 px-3", zoomedIn ? "items-center" : "items-start pt-3")}
        style={zoomedIn ? { height: px(SIZES.versions.workflow.head) } : undefined}>
        <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-primary text-primary-foreground">
          <WorkflowIcon className="size-4" />
        </span>
        <div className="grid min-w-0">
          <NameLink
            page={page}
            name={name}
            className={cn(!zoomedIn && "line-clamp-2 whitespace-normal")}
          />
          <span className="truncate text-xs text-muted-foreground">
            {zoomedIn ? "Workflow" : `Workflow${rows[0] ? ` · v${rows[0].version.vno}` : ""}`}
          </span>
          {!zoomedIn && outcome && (
            // How its newest execution stands, and how many it had.
            <span className="flex min-w-0 items-center gap-1 text-xs text-muted-foreground">
              <outcome.Icon
                aria-hidden
                className={cn(
                  "size-3.5 shrink-0",
                  outcome.tone,
                  newest?.outcome === "running" && "motion-safe:animate-spin"
                )}
              />
              <span className="truncate">{runs.length > 1 ? plural(runs.length, "execution") : outcome.word}</span>
            </span>
          )}
        </div>
      </div>
      {zoomedIn && rows.length > 0 && (
        <VersionRows
          box={box}
          height={SIZES.versions.workflow.row}
          light={light}
          onFold={onFold}>
          {rows.map(row => (
            <VersionRow
              key={row.id}
              row={row}
              height={SIZES.versions.workflow.row}
              light={light}
              page={page}
              after={
                row.earlier > 0 ? (
                  <span className="shrink-0 text-muted-foreground">+{row.earlier} earlier</span>
                ) : row.runs.length === 0 ? (
                  <span className="shrink-0 text-muted-foreground">not executed</span>
                ) : undefined
              }
            />
          ))}
        </VersionRows>
      )}
    </div>
  );
}

/** An execution: how it stands, the version it executed and how long it took, the unit it executed on at its bottom. */
export function ExecutionBox({ item, place, light }: { item: RunItem; place: Place; light: Lighting }) {
  const { execution } = item;
  const outcome = OUTCOME[execution.outcome];
  const running = execution.outcome === "running";
  const took = execution.endedAt
    ? formatDuration(Date.parse(execution.endedAt) - Date.parse(execution.startedAt))
    : undefined;
  const facts = [plural(execution.kept, "result"), execution.reused > 0 ? `${execution.reused} reused` : ""]
    .filter(Boolean)
    .join(" · ");
  const unit = execution.unit;
  const size = unit ? unitSize(unit) : "";
  return (
    <div
      data-lineage-execution={execution.eid}
      data-lineage-outcome={execution.outcome}
      aria-label={`Execution ${execution.name}: ${outcome.word}, version ${execution.vno}`}
      title={execution.name}
      {...hovering(item.id, light.onHover)}
      style={placed(place)}
      className={cn(
        "absolute flex flex-col overflow-hidden rounded-xl border border-kind-execution/60 bg-card shadow-xs transition-opacity",
        light.lit && "ring-2 ring-primary/40",
        light.dim && "opacity-40"
      )}>
      {/* The amber of an execution, over the card it is drawn on. */}
      <span
        aria-hidden
        className="pointer-events-none absolute inset-0 bg-kind-execution/10"
      />
      <div className="relative flex h-8 shrink-0 items-center gap-1.5 px-2.5">
        <outcome.Icon
          aria-hidden
          className={cn("size-4 shrink-0", outcome.tone, running && "motion-safe:animate-spin")}
        />
        <span className="truncate text-sm font-semibold">{outcome.word}</span>
        <span className="ml-auto shrink-0 text-xs text-muted-foreground tabular-nums">
          {[`v${execution.vno}`, took].filter(Boolean).join(" · ")}
        </span>
      </div>
      <div className="relative grid px-2.5 text-xs text-muted-foreground tabular-nums">
        <span className="truncate">{facts}</span>
        {execution.startedBy && (
          <span className="truncate">
            {execution.agent ? `${execution.agent}, for ${execution.startedBy}` : `by ${execution.startedBy}`}
          </span>
        )}
        {execution.approvedBy && <span className="truncate">approved by {execution.approvedBy}</span>}
      </div>
      {unit && (
        <div className="relative mt-auto flex p-1.5">
          <span
            title={[unit.name, size].filter(Boolean).join(", ")}
            className="flex min-w-0 items-center gap-1.5 rounded-lg border border-kind-computing-unit/40 bg-card py-0.5 pr-2 pl-1">
            <CpuIcon className="size-4 shrink-0 text-kind-computing-unit" />
            <span className="truncate text-xs font-semibold">{unit.name}</span>
            {size && <span className="truncate text-xs text-muted-foreground">{size}</span>}
          </span>
        </div>
      )}
      {running && <div className="absolute inset-x-0 bottom-0 h-0.5 bg-kind-execution motion-safe:animate-pulse" />}
    </div>
  );
}

interface ResultTileProps {
  item: ResultItem;
  place: Place;
  light: Lighting;
  /** Opens where the result came from, where the page shows it: the tile is a button then. */
  onOpen?: () => void;
  /** Whether where it came from is open. */
  open?: boolean;
}

/**
 * A result an execution kept: the operator it came out of, and how many rows it has; where the page shows it, a button
 * that opens where it came from.
 */
export function ResultTile({ item, place, light, onOpen, open }: ResultTileProps) {
  const { result } = item;
  const Tile = onOpen ? "button" : "div";
  return (
    <Tile
      {...(onOpen && { type: "button", onClick: onOpen, "aria-pressed": open })}
      data-lineage-result={item.id}
      aria-label={`Result of ${result.operatorName}`}
      title={result.reusedFrom ? `${result.operatorName}, reused from an earlier execution` : result.operatorName}
      {...hovering(item.id, light.onHover)}
      style={placed(place)}
      className={cn(
        "absolute flex items-center gap-2 rounded-lg border bg-card pr-2.5 pl-1.5 text-left shadow-xs transition-opacity",
        onOpen && "outline-none hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring/50",
        (light.lit || open) && "ring-2 ring-primary/40",
        light.dim && "opacity-40"
      )}>
      <span className="grid size-7 shrink-0 place-items-center rounded-md bg-kind-dataset/10 text-kind-dataset">
        <Rows3Icon className="size-4" />
      </span>
      <div className="grid min-w-0">
        <span className="truncate text-sm leading-5 font-semibold">{result.operatorName}</span>
        <span className="truncate text-xs text-muted-foreground">
          {[result.rows !== undefined ? formatRows(result.rows) : "kept", result.reusedFrom ? "reused" : ""]
            .filter(Boolean)
            .join(" · ")}
        </span>
      </div>
    </Tile>
  );
}
