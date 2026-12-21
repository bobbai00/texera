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

import { describe, expect, it } from "vitest";
import { lineageIds, repositoryLineage } from "@/testing/lineage";
import { elbow, layOut, rowAt, SIZES } from "./layout";
import { boxId, rowId, viewOf } from "./model";

const { workflow, spots, regions, repository, hidden, executions } = lineageIds;

describe("the layout of a lineage, zoomed in", () => {
  const view = viewOf(repositoryLineage());
  const layout = layOut(view, "versions");
  const at = (id: string) => {
    const place = layout.places.get(id);
    if (!place) throw new Error(`${id} has no place`);
    return place;
  };

  it("gives everything a place, left to right: what is read, the workflow, its executions, their results", () => {
    expect(at(boxId(spots)).x + at(boxId(spots)).w).toBeLessThan(at(boxId(workflow)).x);
    expect(at(boxId(workflow)).x + at(boxId(workflow)).w).toBeLessThan(at(`x${executions.third}`).x);
    expect(at(`x${executions.third}`).x + at(`x${executions.third}`).w).toBeLessThan(
      at(`x${executions.third}/op6/0`).x
    );
    for (const id of [boxId(regions), boxId(hidden), boxId(repository), `x${executions.first}`])
      expect(at(id)).toBeDefined();
  });

  it("heads each column with what it holds and how many", () => {
    expect(layout.columns.map(column => [column.label, column.count])).toEqual([
      ["Data", 3],
      ["Code", 1],
      ["Workflow", 1],
      ["Execution", 3],
      ["Result", 3],
    ]);
    // The code stands under all the data, under a heading of its own.
    const code = layout.columns.find(column => column.label === "Code");
    expect(code?.y).toBeGreaterThan(at(boxId(hidden)).y);
  });

  it("stands each execution level with, or under, the row of the version it executed", () => {
    const card = at(boxId(workflow));
    const second = rowAt(view, boxId(workflow), rowId(workflow, 1), "versions") as number;
    expect(at(`x${executions.second}`).y).toBeGreaterThanOrEqual(card.y + second - SIZES.versions.run.h);
    // The newest version's execution comes first, the older one's under it.
    expect(at(`x${executions.third}`).y).toBeLessThan(at(`x${executions.second}`).y);
  });

  it("sizes a box by its versions, and a box of code by what was made of it", () => {
    const { head, row } = SIZES.versions.source;
    expect(at(boxId(spots)).h).toBeCloseTo(head + 0.7 + row);
    expect(at(boxId(repository)).h).toBeCloseTo(SIZES.versions.code.head + 0.7 + 2 * SIZES.versions.code.row);
  });

  it("draws an arrow for each version read, dashed where no execution read it, and one for each execution and result", () => {
    const reads = layout.arrows.filter(arrow => arrow.relation === "reads");
    expect(reads).toHaveLength(4);
    expect(reads.filter(arrow => arrow.dashed).map(arrow => arrow.from)).toEqual([rowId(hidden, 3)]);
    expect(layout.arrows.filter(arrow => arrow.relation === "madeFrom")).toHaveLength(1);
    expect(layout.arrows.filter(arrow => arrow.relation === "executes")).toHaveLength(3);
    expect(layout.arrows.filter(arrow => arrow.relation === "keeps")).toHaveLength(3);
  });
});

describe("the column of what read and was executed", () => {
  /** The lineage of the spots, read by a workflow and by a session, or by either. */
  const readBy = (kinds: ("workflow" | "session")[]) => {
    const read = repositoryLineage(spots);
    const by = read.resources.find(each => each.rid === workflow)!;
    const resources = [
      ...read.resources.filter(each => each.rid !== workflow),
      ...kinds.map((kind, index) => ({ ...by, rid: workflow + index, kind })),
    ];
    const edges = kinds.flatMap((_, index) =>
      read.edges.map(edge => ({ ...edge, to: { ...edge.to, rid: workflow + index } }))
    );
    return { ...read, resources, edges, executions: [], results: [] };
  };
  const label = (kinds: ("workflow" | "session")[]) =>
    layOut(viewOf(readBy(kinds)), "resources").columns.find(column => column.key === "work")?.label;

  it("says what it holds: workflows, sessions, or both", () => {
    expect(label(["workflow"])).toBe("Workflow");
    expect(label(["session"])).toBe("Session");
    expect(label(["workflow", "session"])).toBe("Workflow and session");
  });
});

describe("the layout of a lineage, zoomed out", () => {
  const view = viewOf(repositoryLineage());
  const layout = layOut(view, "resources");

  it("draws resources alone, one arrow from each to the workflow, and the results of its newest execution", () => {
    expect(layout.places.has(`x${executions.third}`)).toBe(false);
    expect(layout.columns.map(column => column.label)).toEqual(["Data", "Code", "Workflow", "Result"]);
    const reads = layout.arrows.filter(arrow => arrow.relation === "reads");
    expect(reads.map(arrow => [arrow.from, arrow.to, arrow.dashed])).toEqual([
      [boxId(spots), boxId(workflow), false],
      [boxId(regions), boxId(workflow), false],
      [boxId(hidden), boxId(workflow), true],
    ]);
    expect(layout.arrows.filter(arrow => arrow.relation === "keeps").map(arrow => arrow.to)).toEqual([
      `x${executions.third}/op2/0`,
      `x${executions.third}/op6/0`,
    ]);
  });
});

describe("an arrow's path", () => {
  it("is straight when its ends are level, and has one rounded elbow when they are not", () => {
    expect(elbow(0, 1, 10, 1)).toBe("M0,1H10");
    expect(elbow(0, 1, 10, 5)).toBe("M0,1H4.3Q5,1 5,1.7V4.3Q5,5 5.7,5H10");
  });
});
