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

// Where each thing of a lineage graph stands, in units of the layout (UNIT pixels each). It reads left to right: data,
// with the models and then the code under it; workflows; executions, zoomed in; results. Each workflow takes a band:
// what it reads level with it on the left, its executions and their results right of it. Zoomed out the results are
// its newest execution's, level with it. Zoomed in each execution stands as level as it can with the row of the
// version it executed, one under another, and the results it kept level with it; what a workflow version reads stands
// level with that version's row. Bands are taken in the order of the workflows. Everything has the size its part
// draws it at, so nothing is measured, and arrows have at most one rounded elbow.

import { boxOfRow, foldId, inputsOf, type Level, type LineageView, type RunItem } from "./model";

export interface Place {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Arrow {
  key: string;
  /** What it joins: boxes zoomed out, rows of versions zoomed in, executions and results. */
  from: string;
  to: string;
  relation: "reads" | "madeFrom" | "executes" | "keeps";
  /** Named and not executed: what has not happened yet. */
  dashed: boolean;
  path: string;
  tip: string;
}

export interface Column {
  key: string;
  label: "Data" | "Model" | "Code" | "Workflow" | "Session" | "Workflow and session" | "Execution" | "Result";
  x: number;
  y: number;
  count: number;
}

export interface Layout {
  places: Map<string, Place>;
  arrows: Arrow[];
  columns: Column[];
  width: number;
  height: number;
}

/**
 * The sizes the parts draw things at, in units of the layout, which the drawing gives the size of its type (UNIT):
 * a box's head, the rows of its versions under it, an execution, a result. A box of code lists the files and functions
 * the arrows join, a line each, as it has no versions.
 */
export const SIZES = {
  resources: {
    source: { w: 15, h: 3.6 },
    workflow: { w: 15, h: 6.6 },
    run: { w: 15, h: 7.4 },
    result: { w: 16, h: 3.1 },
  },
  versions: {
    source: { w: 17, head: 3.4, row: 2.6 },
    code: { w: 17, head: 3.4, row: 1.7 },
    workflow: { w: 17, head: 3.4, row: 2.1 },
    run: { w: 15, h: 7.4 },
    result: { w: 16, h: 3.1 },
  },
} as const;

/** How much shorter an execution is drawn without the unit it executed on, which the caller may not see. */
export const UNIT_ROW = 2.2;

/** The pixels of a unit of the layout, at a zoom of 1: the drawing's type is text-sm, 14 pixels. */
export const UNIT = 14;

/** A length of the layout, in pixels. */
export const px = (units: number) => units * UNIT;

/** The room around a box's list of rows: half above its first row, half under its last. */
export const LIST_PAD = 0.7;

/** How a level spaces things. */
const SPACING: Record<Level, { gap: number; row: number; track: number; stack: number }> = {
  resources: { gap: 3.4, row: 0.7, track: 1.2, stack: 0.6 },
  versions: { gap: 3.4, row: 0.9, track: 1.6, stack: 0.7 },
};

/** How far under a column's heading its things start. */
const HEADING = 2.6;
/** The room between one group of the first column and the heading of the next. */
const GROUP = 1.4;

/** The size a part draws a thing at, at a level. */
export function sizeOf(view: LineageView, id: string, level: Level): { w: number; h: number } {
  const box = view.boxes.get(id);
  if (box) {
    if (level === "resources") return box.role === "workflow" ? SIZES.resources.workflow : SIZES.resources.source;
    const look =
      box.role === "workflow"
        ? SIZES.versions.workflow
        : box.role === "code"
          ? SIZES.versions.code
          : SIZES.versions.source;
    // A box that folds its earlier versions has one more row: the fold, or the row that folds them back.
    const lines = box.role === "code" ? box.parts.length : box.rows.length + (box.foldable ? 1 : 0);
    return { w: look.w, h: look.head + (lines > 0 ? LIST_PAD + lines * look.row : 0) };
  }
  const run = view.runs.get(id);
  if (run) return { ...SIZES[level].run, h: SIZES[level].run.h - (run.execution.unit ? 0 : UNIT_ROW) };
  if (view.results.has(id)) return SIZES[level].result;
  return { w: 0, h: 0 };
}

/** How far down its box a row of a version is, at its middle, zoomed in: where its arrows meet it. */
export function rowAt(view: LineageView, box: string, row: string, level: Level): number | undefined {
  const b = view.boxes.get(box);
  // The fold is the row under the versions drawn.
  const index = b && row === foldId(box) ? b.rows.length : (b?.rows.indexOf(row) ?? -1);
  if (level !== "versions" || !b || index < 0) return undefined;
  const look = b.role === "workflow" ? SIZES.versions.workflow : SIZES.versions.source;
  return look.head + LIST_PAD / 2 + (index + 0.5) * look.row;
}

/** A workflow's executions as they stand zoomed in: by its rows, the newest first; then any of no row drawn. */
function shownRuns(view: LineageView, work: string): RunItem[] {
  const all = (view.runsOf.get(work) ?? []).map(id => view.runs.get(id) as RunItem);
  const order = view.boxes.get(work)?.rows ?? [];
  const at = (run: RunItem) => (order.includes(run.row) ? order.indexOf(run.row) : order.length);
  return [...all].sort((a, b) => at(a) - at(b));
}

/** How far down an execution its arrow ends, its height being `h`. */
const runHead = (h: number) => Math.min(h / 2, 1.2);

/** Lays out the view of a lineage at a level. */
export function layOut(view: LineageView, level: Level): Layout {
  const s = SPACING[level];
  const zoomedIn = level === "versions";
  const places = new Map<string, Place>();
  const size = (id: string) => sizeOf(view, id, level);
  const widest = (ids: string[]) => Math.max(0, ...ids.map(id => size(id).w));
  const runsOf = (work: string) => (zoomedIn ? shownRuns(view, work) : []);
  const resultsOf = (work: string) =>
    zoomedIn ? runsOf(work).flatMap(run => run.results) : (view.latest.get(work) ?? []);

  // Across: what is read, right-aligned against its gap; workflows; executions; results.
  const sourceW = widest([...view.data, ...view.models, ...view.code]);
  const workW = widest(view.works);
  const runW = widest(view.works.flatMap(work => runsOf(work).map(run => run.id)));
  const workX = sourceW + (sourceW > 0 ? s.gap : 0);
  const execX = workX + workW + (workW > 0 ? s.gap : 0);
  const resultX = execX + (runW > 0 ? runW + s.gap : 0);
  const atRight = (id: string) => sourceW - size(id).w;
  const headOf = (id: string) => Math.min(size(id).h / 2, 1.7);

  const bottom = { data: HEADING, work: HEADING, exec: HEADING, result: HEADING };
  const held = { data: new Set<string>(), work: new Set<string>(), exec: new Set<string>(), result: new Set<string>() };

  for (const work of view.works) {
    const card = size(work);
    const runs = runsOf(work);
    const results = resultsOf(work).filter(id => !places.has(id));
    const inputs = inputsOf(view, work).filter(id => !places.has(id) && view.boxes.get(id)?.role === "data");
    let top = bottom.work;
    if (runs.length) top = Math.max(top, bottom.exec);
    if (results.length) top = Math.max(top, bottom.result);
    if (inputs.length) top = Math.max(top, bottom.data);
    places.set(work, { x: workX, y: top, ...card });
    held.work.add(work);
    let end = top + card.h;

    // Its executions, one under another from its top, each no higher than its version's row.
    let next = top;
    for (const run of runs) {
      const b = size(run.id);
      const at = rowAt(view, work, run.row, level);
      const y = at === undefined ? next : Math.max(next, top + at - runHead(b.h));
      places.set(run.id, { x: execX, y, ...b });
      held.exec.add(run.id);
      next = y + b.h + s.stack;
      end = Math.max(end, y + b.h);
    }

    // What it reads, level with the highest row of its own that reads it, or with its head.
    let iy = bottom.data;
    const order = view.boxes.get(work)?.rows ?? [];
    for (const id of inputs) {
      const d = size(id);
      // The highest of its rows that reads it, the fold, under them all, last.
      const place = (row: string) => (order.includes(row) ? order.indexOf(row) : order.length);
      const link = view.links
        .filter(l => boxOfRow(l.from) === id && boxOfRow(l.to) === work)
        .sort((a, b) => place(a.to) - place(b.to))[0];
      const into = zoomedIn && link ? rowAt(view, work, link.to, level) : undefined;
      const out = zoomedIn && link ? rowAt(view, id, link.from, level) : undefined;
      const want = into !== undefined && out !== undefined ? top + into - out : top + headOf(work) - d.h / 2;
      const y = Math.max(iy, want);
      places.set(id, { x: atRight(id), y, ...d });
      held.data.add(id);
      iy = y + d.h + s.row;
      end = Math.max(end, y + d.h);
    }

    // What came of it, level with the execution that kept it, or with it zoomed out; the first of each level with
    // what it came of, the rest under it.
    let ry = Math.max(bottom.result, top);
    const keep = (id: string, want: number) => {
      const d = size(id);
      const y = Math.max(ry, want);
      places.set(id, { x: resultX, y, ...d });
      held.result.add(id);
      ry = y + d.h + s.row;
      end = Math.max(end, y + d.h);
    };
    if (zoomedIn)
      for (const run of runs) {
        const b = places.get(run.id) as Place;
        for (const [index, id] of run.results.entries()) if (!places.has(id)) keep(id, index === 0 ? b.y : ry);
      }
    else for (const [index, id] of results.entries()) keep(id, index === 0 ? top : ry);

    const band = end + s.track;
    bottom.data = Math.max(bottom.data, band);
    bottom.work = band;
    bottom.exec = band;
    bottom.result = Math.max(bottom.result, band);
  }

  // Data nothing on the graph reads, at the end of its column; then the models, then the code, under all of it, each
  // under a heading of its own.
  let dy = held.data.size || view.works.length ? bottom.data : HEADING;
  for (const id of view.data) {
    if (places.has(id)) continue;
    const d = size(id);
    places.set(id, { x: atRight(id), y: dy, ...d });
    held.data.add(id);
    dy += d.h + s.row;
  }
  const lowest = (ids: Iterable<string>) =>
    Math.max(0, ...[...ids].map(id => places.get(id)).map(b => (b ? b.y + b.h : 0)));
  const group = (ids: string[], above: number) => {
    const heading = above > 0 ? above + GROUP : 0;
    let y = heading + HEADING;
    for (const id of ids) {
      const d = size(id);
      places.set(id, { x: atRight(id), y, ...d });
      y += d.h + s.row;
    }
    return heading;
  };
  const modelHeading = group(view.models, lowest(held.data));
  const codeHeading = group(view.code, lowest([...held.data, ...view.models]));

  const columns: Column[] = [];
  if (held.data.size) columns.push({ key: "data", label: "Data", x: 0, y: 0, count: held.data.size });
  if (view.models.length)
    columns.push({ key: "model", label: "Model", x: 0, y: modelHeading, count: view.models.length });
  if (view.code.length) columns.push({ key: "code", label: "Code", x: 0, y: codeHeading, count: view.code.length });
  if (held.work.size)
    columns.push({ key: "work", label: workLabel(view, held.work), x: workX, y: 0, count: held.work.size });
  if (held.exec.size) columns.push({ key: "exec", label: "Execution", x: execX, y: 0, count: held.exec.size });
  if (held.result.size) columns.push({ key: "result", label: "Result", x: resultX, y: 0, count: held.result.size });

  let width = 0;
  let height = 0;
  for (const b of places.values()) {
    width = Math.max(width, b.x + b.w);
    height = Math.max(height, b.y + b.h);
  }
  for (const column of columns) width = Math.max(width, column.x + 8);
  return { places, arrows: arrowsOf(view, places, level), columns, width, height };
}

/** What the column of what read and was executed holds: workflows, sessions, whose drafts are workflows, or both. */
function workLabel(view: LineageView, work: Set<string>): Column["label"] {
  const sessions = [...work].filter(id => view.boxes.get(id)?.resource.kind === "session").length;
  if (sessions === 0) return "Workflow";
  return sessions === work.size ? "Session" : "Workflow and session";
}

/** The arrows, left to right: what each workflow reads and was made from, its executions, what they kept. */
function arrowsOf(view: LineageView, places: Map<string, Place>, level: Level): Arrow[] {
  const arrows: Arrow[] = [];
  const zoomedIn = level === "versions";
  const inside = (y: number, b: Place, margin = 1.1) =>
    Math.min(Math.max(y, b.y + Math.min(margin, b.h / 2)), b.y + b.h - Math.min(margin, b.h / 2));
  const push = (
    a: Pick<Arrow, "key" | "from" | "to" | "relation" | "dashed">,
    { x1, y1, x2, y2 }: { x1: number; y1: number; x2: number; y2: number },
    turn?: boolean | number
  ) => {
    const head = 0.5;
    const end = x2 - head * 0.85;
    arrows.push({
      ...a,
      // An arrow that passes other things turns just before its end, past all it crosses, or where it is told to.
      path: elbow(x1, y1, end, y2, turn === true ? end - 1.6 : typeof turn === "number" ? turn : undefined),
      tip: `${round(x2)},${round(y2)} ${round(x2 - head)},${round(y2 - head * 0.52)} ${round(x2 - head)},${round(y2 + head * 0.52)}`,
    });
  };
  const rowY = (row: string, b: Place) => {
    const at = rowAt(view, boxOfRow(row), row, level);
    return at === undefined ? undefined : b.y + at;
  };
  // What the data column does not hold stands under it, so its arrows turn late, past the data they pass.
  const late = (box: string) => view.boxes.get(box)?.role !== "data";

  if (zoomedIn) {
    const drawn = view.links.flatMap(link => {
      const d = places.get(boxOfRow(link.from));
      const c = places.get(boxOfRow(link.to));
      if (!d || !c) return [];
      const y1 = rowY(link.from, d) ?? d.y + Math.min(d.h / 2, 1.7);
      return [{ link, x1: d.x + d.w, y1, x2: c.x, y2: rowY(link.to, c) ?? inside(y1, c) }];
    });
    // Each arrow into a workflow that is not level turns at an x of its own, the one from highest up nearest the
    // workflow, so that the upright parts of the arrows stand apart.
    const turns = new Map<string, number>();
    const tracks = new Map<string, number>();
    for (const { link, y1, x2, y2 } of [...drawn].sort((a, b) => a.y1 - b.y1)) {
      if (Math.abs(y2 - y1) < 0.05) continue;
      const work = boxOfRow(link.to);
      const track = tracks.get(work) ?? 0;
      tracks.set(work, track + 1);
      turns.set(link.key, x2 - 1.2 - track * 0.6);
    }
    for (const { link, ...ends } of drawn)
      push(
        { key: link.key, from: link.from, to: link.to, relation: link.relation, dashed: !link.executed },
        ends,
        turns.get(link.key)
      );
  } else {
    // Zoomed out, one arrow from a resource to a workflow, solid when any version's was.
    const folded = new Map<string, { from: string; to: string; relation: Arrow["relation"]; executed: boolean }>();
    for (const link of view.links) {
      const from = boxOfRow(link.from);
      const to = boxOfRow(link.to);
      const key = `${from}>${to}:${link.relation}`;
      folded.set(key, { from, to, relation: link.relation, executed: link.executed || !!folded.get(key)?.executed });
    }
    for (const [key, f] of folded) {
      const d = places.get(f.from);
      const c = places.get(f.to);
      if (!d || !c) continue;
      const y1 = d.y + d.h / 2;
      push(
        { key, from: f.from, to: f.to, relation: f.relation, dashed: !f.executed },
        { x1: d.x + d.w, y1, x2: c.x, y2: inside(y1, c) },
        late(f.from)
      );
    }
  }

  for (const work of view.works) {
    const card = places.get(work);
    if (!card) continue;
    const keeps = (from: string, b: Place, ids: string[]) => {
      for (const id of ids) {
        const t = places.get(id);
        if (!t) continue;
        const y2 = t.y + t.h / 2;
        push(
          { key: `${from}>${id}`, from, to: id, relation: "keeps", dashed: false },
          { x1: b.x + b.w, y1: inside(y2, b, 0.6), x2: t.x, y2 },
          true
        );
      }
    };
    if (!zoomedIn) {
      keeps(work, card, view.latest.get(work) ?? []);
      continue;
    }
    // One arrow out of each version's row to each execution of it, and from each execution to what it kept.
    for (const id of view.runsOf.get(work) ?? []) {
      const run = view.runs.get(id);
      const b = places.get(id);
      if (!run || !b) continue;
      const y1 = rowY(run.row, card) ?? card.y + Math.min(card.h / 2, 1.7);
      push(
        { key: `${run.row}>${id}`, from: run.row, to: id, relation: "executes", dashed: false },
        { x1: card.x + card.w, y1, x2: b.x, y2: inside(y1, b, 1.2) }
      );
      keeps(id, b, run.results);
    }
  }
  return arrows;
}

const round = (n: number) => Math.round(n * 100) / 100;

/** A path from one point to another: straight when level, else with one rounded elbow, midway or at `at`. */
export function elbow(x1: number, y1: number, x2: number, y2: number, at?: number): string {
  if (Math.abs(y2 - y1) < 0.05) return `M${round(x1)},${round(y1)}H${round(x2)}`;
  const xm = at !== undefined && at > x1 && at < x2 ? at : (x1 + x2) / 2;
  const dy = Math.sign(y2 - y1);
  const r = Math.min(0.7, Math.abs(y2 - y1) / 2, Math.abs(xm - x1) / 2, Math.abs(x2 - xm) / 2);
  return `M${round(x1)},${round(y1)}H${round(xm - r)}Q${round(xm)},${round(y1)} ${round(xm)},${round(y1 + dy * r)}V${round(y2 - dy * r)}Q${round(xm)},${round(y2)} ${round(xm + r)},${round(y2)}H${round(x2)}`;
}
