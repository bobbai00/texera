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
import { unitSize } from "./api";
import { boxId, boxOfRow, foldId, partSaid, rowId, touching, viewOf } from "./model";

const { workflow, spots, regions, repository, hidden, executions } = lineageIds;

describe("the view of a lineage", () => {
  const view = viewOf(repositoryLineage());

  it("has a box for each resource, in the column of what it stands for", () => {
    expect(view.focus).toBe(boxId(workflow));
    expect(view.works).toEqual([boxId(workflow)]);
    // What the workflow reads stands in the order it first reads it; the dataset nobody can read is read last.
    expect(view.data).toEqual([boxId(spots), boxId(regions), boxId(hidden)]);
    expect(view.models).toEqual([]);
    expect(view.code).toEqual([boxId(repository)]);
  });

  it("lists the versions of a box, the newest first, and how many earlier executions each had", () => {
    const box = view.boxes.get(boxId(workflow));
    expect(box?.rows).toEqual([rowId(workflow, 2), rowId(workflow, 1)]);
    expect(view.rows.get(rowId(workflow, 1))?.runs).toEqual([`x${executions.second}`, `x${executions.first}`]);
    expect(view.rows.get(rowId(workflow, 1))?.earlier).toBe(0);
    expect(view.rows.get(rowId(workflow, 2))?.runs).toEqual([`x${executions.third}`]);
  });

  it("puts each execution on the row of the version it executed, with the results it kept", () => {
    const third = view.runs.get(`x${executions.third}`);
    expect(third?.row).toBe(rowId(workflow, 2));
    expect(third?.results).toEqual([`x${executions.third}/op2/0`, `x${executions.third}/op6/0`]);
    expect(view.runsOf.get(boxId(workflow))).toEqual([
      `x${executions.third}`,
      `x${executions.second}`,
      `x${executions.first}`,
    ]);
    // Zoomed out a workflow shows what its newest execution kept.
    expect(view.latest.get(boxId(workflow))).toEqual(third?.results);
  });

  it("draws an arrow from each version read to the workflow version that reads it, and from code to what was made of it", () => {
    expect(view.links.map(link => [link.from, link.to, link.relation, link.executed])).toEqual([
      [rowId(spots, 1), rowId(workflow, 1), "reads", true],
      [rowId(spots, 1), rowId(workflow, 2), "reads", true],
      [rowId(regions, 1), rowId(workflow, 2), "reads", true],
      [rowId(hidden, 3), rowId(workflow, 2), "reads", false],
      [boxId(repository), rowId(workflow, 2), "madeFrom", true],
    ]);
  });

  it("says on a source what of it the arrows join: a version's files, and the code's functions", () => {
    expect(view.rows.get(rowId(spots, 1))?.files).toEqual(["mouse_brain_spots.csv"]);
    expect(view.boxes.get(boxId(repository))?.parts.map(part => part.said)).toEqual([
      "analysis.py · count_points_per_brain_region",
      "analysis.py · calculate_densities",
    ]);
    expect(partSaid({ file: "a/b/c.py" })).toBe("c.py");
    expect(partSaid({ symbol: "fit" })).toBe("fit");
  });

  it("knows the box of a row, and of a box", () => {
    expect(boxOfRow(rowId(spots, 1))).toBe(boxId(spots));
    expect(boxOfRow(boxId(repository))).toBe(boxId(repository));
  });

  it("puts the resource whose lineage it is first among the workflows", () => {
    const other = repositoryLineage(spots);
    other.resources.push({ rid: 60, kind: "workflow", name: "Another", readable: true, versions: [] });
    other.resources.reverse();
    expect(viewOf(other).focus).toBe(boxId(spots));
    expect(viewOf({ ...other, rid: 60 }).works[0]).toBe(boxId(60));
  });
});

describe("a box with many versions", () => {
  /** The workflow with versions 1 to 6, each executed once but the newest, and the spots read by version 1. */
  function manyVersions() {
    const lineage = repositoryLineage();
    const work = lineage.resources[0];
    if (!work) throw new Error("the fixture has no workflow");
    work.versions = [1, 2, 3, 4, 5, 6].map(vno => ({
      vno,
      id: 500 + vno,
      creationTime: new Date(Date.UTC(2026, 11, 1, 9, vno)).toISOString(),
      executions: vno === 6 ? 0 : 1,
    }));
    return lineage;
  }

  it("draws its newest versions, and folds the earlier ones into one row that counts them and their executions", () => {
    const view = viewOf(manyVersions());
    const box = view.boxes.get(boxId(workflow));
    expect(box?.rows).toEqual([6, 5, 4, 3].map(vno => rowId(workflow, vno)));
    expect(box?.foldable).toBe(true);
    expect(box?.folded).toEqual({ id: foldId(boxId(workflow)), versions: 2, executions: 2 });
    // The executions of the folded versions are not drawn; the arrows into them meet the fold, once.
    // The fixture's executions are all of versions 1 and 2, both folded.
    expect(view.runs.size).toBe(0);
    // Each source's arrows into the folded versions meet the fold once: the spots read by versions 1 and 2, one arrow.
    expect(view.links.filter(link => link.to === foldId(boxId(workflow)))).toHaveLength(4);
    expect(view.links.filter(link => link.from === rowId(spots, 1)).map(link => link.to)).toEqual([
      foldId(boxId(workflow)),
    ]);
    expect(boxOfRow(foldId(boxId(workflow)))).toBe(boxId(workflow));
  });

  it("draws them all once the reader opens it, and can fold them back", () => {
    const view = viewOf(manyVersions(), new Set([boxId(workflow)]));
    const box = view.boxes.get(boxId(workflow));
    expect(box?.rows).toHaveLength(6);
    expect(box?.foldable).toBe(true);
    expect(box?.folded).toBeUndefined();
    expect(view.links.map(link => link.to)).toContain(rowId(workflow, 1));
  });

  it("is not folded with few versions", () => {
    const box = viewOf(repositoryLineage()).boxes.get(boxId(workflow));
    expect(box?.foldable).toBe(false);
    expect(box?.folded).toBeUndefined();
  });
});

describe("what the pointer on a thing lights", () => {
  const view = viewOf(repositoryLineage());

  it("is, for a dataset, the workflow versions that read it", () => {
    const lit = touching(view, boxId(spots));
    for (const id of [boxId(spots), rowId(spots, 1), rowId(workflow, 1), rowId(workflow, 2), boxId(workflow)])
      expect(lit).toContain(id);
    expect(lit).not.toContain(boxId(regions));
  });

  it("is, for an execution, its version and its results", () => {
    const lit = touching(view, `x${executions.third}`);
    for (const id of [rowId(workflow, 2), boxId(workflow), `x${executions.third}/op6/0`]) expect(lit).toContain(id);
    expect(lit).not.toContain(`x${executions.second}`);
  });
});

describe("the size of a unit", () => {
  it("is said as people read it", () => {
    expect(unitSize({ cpu: "2", memory: "2Gi" })).toBe("2 cores · 2 GB");
    expect(unitSize({ cpu: "500m", memory: "512Mi", gpu: 1 })).toBe("0.5 cores · 512 MB · 1 GPU");
    expect(unitSize({ cpu: "1" })).toBe("1 core");
    expect(unitSize({})).toBe("");
  });
});
