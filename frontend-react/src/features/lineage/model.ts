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

// What a lineage graph draws, read from what the catalog returns (GET /api/v1/resources/{rid}/lineage): what a
// resource came from and what came of it, version by version. It reads left to right: the data, the models and the
// code that workflows read or were made from; each workflow; its executions; the results they kept. Zoomed out it
// draws resources: a box for each, one arrow where a workflow reads one or was made from one, and the results of a
// workflow's newest execution after it. Zoomed in it draws versions: each box lists the versions of it that took
// part, an arrow runs from the version read to the workflow version that read it, and each execution stands off the
// version it executed, with the results it kept after it. Pure, so it is tested on its own. The first prototype drew
// lineage the same way (packages/kinds/src/graph/ on its branch, texera-2-0).

import type {
  Lineage,
  LineageExecution,
  LineagePart,
  LineageResource,
  LineageResult,
  LineageVersion,
} from "@/components/resource/catalog";

/** How close the graph is drawn: its resources, or the versions of them. */
export type Level = "resources" | "versions";

/** What a box stands for, which says the column it stands in. */
export type Role = "data" | "model" | "code" | "workflow";

/** A box: a resource on the graph. */
export interface BoxItem {
  id: string;
  resource: LineageResource;
  role: Role;
  /**
   * The rows of the versions of it that are drawn, the newest first; none for a resource without versions. Of a box with
   * more than MOST_ROWS versions only the newest are drawn, until the reader opens it.
   */
  rows: string[];
  /** For code, which has no versions: the files and functions of it that the arrows join, each once, in their order. */
  parts: CodePart[];
  /** Whether it has more versions than MOST_ROWS: its last row then folds the earlier ones, or folds them back. */
  foldable: boolean;
  /** The earlier versions folded into its last row, while they are: their row, and how many there are of each. */
  folded?: Fold;
}

/** The earlier versions of a box, folded into one row under the versions drawn. */
export interface Fold {
  id: string;
  versions: number;
  executions: number;
}

/** How many versions of a box are drawn before the earlier ones fold into one row. */
export const MOST_ROWS = 4;

/** A function of a file of code that operators were made from, or the file as a whole. */
export interface CodePart {
  file?: string;
  symbol?: string;
  /** In words: "analysis.py · calculate_densities". */
  said: string;
}

/** A version of a box: a row of it. */
export interface RowItem {
  id: string;
  box: string;
  version: LineageVersion;
  /** For a workflow version: its executions on the graph, the newest first, and how many more it had. */
  runs: string[];
  earlier: number;
  /** For a version of data or a model: the files of it that the arrows join, in the order they come. */
  files: string[];
}

/** An execution of a workflow version. */
export interface RunItem {
  id: string;
  /** The box of its workflow, and the row of the version it executed: the box itself when that row is not drawn. */
  work: string;
  row: string;
  execution: LineageExecution;
  results: string[];
}

/** A result an execution kept. */
export interface ResultItem {
  id: string;
  run: string;
  result: LineageResult;
}

/** An arrow from what a workflow version reads, or was made from, to that version. */
export interface LinkItem {
  key: string;
  /** What it joins: the row of the version read, or the box of a source without versions; the workflow version's row. */
  from: string;
  to: string;
  relation: "reads" | "madeFrom";
  /** An execution of the workflow version executed an operator of it, or reused its result. */
  executed: boolean;
  /** The operators it joins, with the file each names. */
  parts: LineagePart[];
}

export interface LineageView {
  /** The box of the resource whose lineage it is. */
  focus: string;
  boxes: Map<string, BoxItem>;
  /** The boxes of each column, in the order they stand. */
  data: string[];
  models: string[];
  code: string[];
  works: string[];
  rows: Map<string, RowItem>;
  runs: Map<string, RunItem>;
  results: Map<string, ResultItem>;
  links: LinkItem[];
  /** Each workflow's executions on the graph, the newest first. */
  runsOf: Map<string, string[]>;
  /** What a workflow shows zoomed out: the results of its newest execution that kept any. */
  latest: Map<string, string[]>;
}

/** The row the earlier versions of a box fold into. */
export const foldId = (box: string) => `${box}@earlier`;
/** A box's id: the rid of its resource. */
export const boxId = (rid: number) => `r${rid}`;
/** A row's id: its version, as the rid and the number. */
export const rowId = (rid: number, vno: number) => `r${rid}@${vno}`;
/** The box of a row; a box is its own. */
export const boxOfRow = (row: string) => row.split("@")[0] ?? row;
const runId = (eid: number) => `x${eid}`;
const resultId = ({ eid, operatorId, port }: LineageResult) => `x${eid}/${operatorId}/${port}`;

function roleOf(kind: string): Role {
  // A session's draft is a workflow document: what it read and executed is drawn as a workflow's is.
  if (kind === "workflow" || kind === "session") return "workflow";
  if (kind === "model") return "model";
  if (kind === "external-resource") return "code";
  return "data";
}

/** The name of a file, without the folders it is in. */
export const fileName = (path: string) => path.slice(path.lastIndexOf("/") + 1);

/** What a part of an arrow names of its source, in words: the file, and for code the function in it. */
export function partSaid({ file, symbol }: Pick<LineagePart, "file" | "symbol">): string | undefined {
  if (!file) return symbol;
  return symbol ? `${fileName(file)} · ${symbol}` : fileName(file);
}

function push<V>(map: Map<string, V[]>, key: string, value: V) {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}

function addOnce(list: string[], value: string | undefined) {
  if (value && !list.includes(value)) list.push(value);
}

const newestFirst = (a: LineageExecution, b: LineageExecution) =>
  Date.parse(b.startedAt) - Date.parse(a.startedAt) || b.eid - a.eid;

/**
 * The view of a resource's lineage, with the earlier versions of each box folded into one row, unless the box is among
 * those `opened`.
 */
export function viewOf(lineage: Lineage, opened: ReadonlySet<string> = new Set()): LineageView {
  const boxes = new Map<string, BoxItem>();
  const rows = new Map<string, RowItem>();
  // The row each folded version is drawn as: its box's fold.
  const foldedInto = new Map<string, string>();
  for (const resource of lineage.resources) {
    const id = boxId(resource.rid);
    const versions = [...resource.versions].sort((a, b) => b.vno - a.vno);
    const foldable = versions.length > MOST_ROWS;
    const drawn = foldable && !opened.has(id) ? versions.slice(0, MOST_ROWS) : versions;
    const earlier = versions.slice(drawn.length);
    const box: BoxItem = { id, resource, role: roleOf(resource.kind), rows: [], parts: [], foldable };
    if (earlier.length > 0) {
      box.folded = {
        id: foldId(id),
        versions: earlier.length,
        executions: earlier.reduce((sum, version) => sum + (version.executions ?? 0), 0),
      };
      for (const version of earlier) foldedInto.set(rowId(resource.rid, version.vno), foldId(id));
    }
    for (const version of drawn) {
      const row = rowId(resource.rid, version.vno);
      rows.set(row, { id: row, box: id, version, runs: [], earlier: 0, files: [] });
      box.rows.push(row);
    }
    boxes.set(id, box);
  }

  // Each execution stands off the version it executed, the newest first.
  const runs = new Map<string, RunItem>();
  const runsOf = new Map<string, string[]>();
  for (const execution of [...lineage.executions].sort(newestFirst)) {
    const work = boxId(execution.workflow);
    if (!boxes.has(work)) continue;
    const row = rowId(execution.workflow, execution.vno);
    // An execution of a folded version is counted on the fold, and drawn once the box is opened.
    if (foldedInto.has(row)) continue;
    const id = runId(execution.eid);
    runs.set(id, { id, work, row: rows.has(row) ? row : work, execution, results: [] });
    push(runsOf, work, id);
    rows.get(row)?.runs.push(id);
  }
  for (const row of rows.values()) row.earlier = Math.max(0, (row.version.executions ?? 0) - row.runs.length);

  const results = new Map<string, ResultItem>();
  for (const result of lineage.results) {
    const run = runs.get(runId(result.eid));
    if (!run) continue;
    const id = resultId(result);
    results.set(id, { id, run: run.id, result });
    run.results.push(id);
  }
  // Zoomed out, a workflow shows what its newest execution that kept anything kept.
  const latest = new Map<string, string[]>();
  for (const [work, ids] of runsOf) {
    const newest = ids.map(id => runs.get(id) as RunItem).find(run => run.results.length > 0);
    if (newest) latest.set(work, newest.results);
  }

  const links: LinkItem[] = [];
  for (const edge of lineage.edges) {
    const source = boxes.get(boxId(edge.from.rid));
    const work = boxes.get(boxId(edge.to.rid));
    if (!source || !work) continue;
    const fromRow = edge.from.vno === undefined ? undefined : rowId(edge.from.rid, edge.from.vno);
    const toRow = edge.to.vno === undefined ? undefined : rowId(edge.to.rid, edge.to.vno);
    // A version folded away is joined at its box's fold, once for all the folded versions it joins.
    const end = (row: string | undefined, box: BoxItem) =>
      row && rows.has(row) ? row : ((row && foldedInto.get(row)) ?? box.id);
    const from = end(fromRow, source);
    const to = end(toRow, work);
    const key = `${from}>${to}:${edge.relation}`;
    const had = links.find(link => link.key === key);
    if (had) {
      had.executed ||= edge.executed;
      had.parts = [...had.parts, ...edge.parts];
    } else links.push({ key, from, to, relation: edge.relation, executed: edge.executed, parts: edge.parts });
    // What of the source the arrow joins is said on the source: the files of a version, or the code's functions.
    const row = rows.get(from);
    for (const { file, symbol } of edge.parts) {
      if (row) addOnce(row.files, file && fileName(file));
      else {
        const said = partSaid({ file, symbol });
        if (said && !source.parts.some(part => part.said === said)) source.parts.push({ file, symbol, said });
      }
    }
  }

  // The workflows stand in the order given, the one whose lineage it is first; what they read stands in the order the
  // workflows first read it, so each is drawn near what reads it; what nothing reads comes last.
  const focus = boxId(lineage.rid);
  const order = [...boxes.values()];
  const works = order
    .filter(box => box.role === "workflow")
    .map(box => box.id)
    .sort((a, b) => Number(b === focus) - Number(a === focus));
  const read: string[] = [];
  for (const work of works)
    for (const link of links) if (boxOfRow(link.to) === work) addOnce(read, boxOfRow(link.from));
  const ofRole = (role: Role) => {
    const all = order.filter(box => box.role === role).map(box => box.id);
    return [...read.filter(id => all.includes(id)), ...all.filter(id => !read.includes(id))];
  };
  return {
    focus,
    boxes,
    data: ofRole("data"),
    models: ofRole("model"),
    code: ofRole("code"),
    works,
    rows,
    runs,
    results,
    links,
    runsOf,
    latest,
  };
}

/** What a workflow reads and was made from, by their boxes, in the order its links have them. */
export function inputsOf(view: LineageView, work: string): string[] {
  const inputs: string[] = [];
  for (const link of view.links) if (boxOfRow(link.to) === work) addOnce(inputs, boxOfRow(link.from));
  return inputs;
}

/** Everything a drawn thing touches through an arrow, itself included: what is lit while the pointer is on it. */
export function touching(view: LineageView, id: string): Set<string> {
  const lit = new Set([id]);
  const box = boxOfRow(id);
  const on = (end: string) => end === id || (id === box && boxOfRow(end) === box);
  for (const link of view.links)
    if (on(link.from) || on(link.to)) for (const end of [link.from, link.to]) lit.add(end).add(boxOfRow(end));
  for (const run of view.runs.values()) {
    if (run.id === id || on(run.row)) {
      lit.add(run.id).add(run.row).add(run.work);
      for (const result of run.results) lit.add(result);
    }
    if (run.results.includes(id)) lit.add(run.id).add(run.row).add(run.work);
  }
  return lit;
}
