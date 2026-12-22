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

// A lineage as the catalog answers it, for the tests of the lineage page: a workflow made from a repository's code,
// which reads two datasets, with two versions on the graph. Version 1 read the spots and was executed twice; version
// 2 reads the spots and the regions, was made from the repository's functions, and was executed once, on a unit,
// keeping two results, one of them reused, which the agent asked for and Alice approved. A dataset nobody can read
// stands unnamed where version 2 names it. The lineage of what the workflow reads or was made from has of that only
// what came of it.

import type { Lineage } from "@/components/resource/catalog";

export const lineageIds = {
  workflow: 54,
  spots: 10,
  regions: 11,
  repository: 53,
  hidden: 99,
  kept: 120,
  executions: { first: 100, second: 101, third: 102 },
} as const;

const at = (minute: number) => new Date(Date.UTC(2026, 11, 1, 9, minute)).toISOString();

/** What each operator's result came of: the count of the spots, by the repository's code; the densities of all. */
const cameOf: Record<string, readonly number[]> = {
  op2: [lineageIds.spots, lineageIds.repository],
  op6: [lineageIds.spots, lineageIds.regions, lineageIds.repository],
};

/** The lineage of one of its resources, as the catalog answers it: the workflow's, or what came of another. */
export function repositoryLineage(rid: number = lineageIds.workflow): Lineage {
  const whole = workflowLineage();
  if (rid === lineageIds.workflow) return whole;
  const edges = whole.edges.filter(edge => edge.from.rid === rid);
  const versions = edges.map(edge => edge.to.vno);
  const executions = whole.executions.filter(execution => versions.includes(execution.vno));
  const results = whole.results.filter(
    result => cameOf[result.operatorId]?.includes(rid) && executions.some(execution => execution.eid === result.eid)
  );
  return {
    rid,
    resources: whole.resources
      .filter(resource => resource.rid === rid || resource.rid === lineageIds.workflow)
      .map(resource =>
        resource.rid === rid
          ? resource
          : { ...resource, versions: resource.versions.filter(version => versions.includes(version.vno)) }
      ),
    executions: executions.map(execution => {
      const kept = results.filter(result => result.eid === execution.eid);
      return { ...execution, kept: kept.length, reused: kept.filter(result => result.reusedFrom).length };
    }),
    results,
    edges,
  };
}

/** The workflow's lineage where its version 2 also reads version 2 of a result another workflow keeps. */
export function lineageReadingKept(): Lineage {
  const whole = workflowLineage();
  const { workflow, kept } = lineageIds;
  return {
    ...whole,
    resources: [
      ...whole.resources,
      {
        rid: kept,
        kind: "result",
        name: "Spots per region",
        readable: true,
        versions: [{ vno: 2, id: 9, creationTime: at(5), createdBy: "Bob Builder" }],
      },
    ],
    edges: [
      ...whole.edges,
      {
        from: { rid: kept, vno: 2 },
        to: { rid: workflow, vno: 2 },
        relation: "reads",
        executed: true,
        parts: [{ operatorId: "op7", operatorName: "Chart the kept counts", executed: true }],
      },
    ],
  };
}

function workflowLineage(): Lineage {
  const { workflow, spots, regions, repository, hidden, executions } = lineageIds;
  const executed = (operatorId: string, operatorName: string, file?: string, symbol?: string) => ({
    operatorId,
    operatorName,
    ...(file && { file }),
    ...(symbol && { symbol }),
    executed: true,
  });
  return {
    rid: workflow,
    resources: [
      {
        rid: workflow,
        kind: "workflow",
        name: "Cells by brain region",
        readable: true,
        versions: [
          { vno: 1, id: 501, creationTime: at(0), executions: 2 },
          { vno: 2, id: 502, creationTime: at(10), executions: 1 },
        ],
      },
      {
        rid: spots,
        kind: "dataset",
        name: "Mouse-brain-spots",
        readable: true,
        versions: [{ vno: 1, id: 701, name: "v1", creationTime: at(0), createdBy: "Bob Builder" }],
      },
      {
        rid: regions,
        kind: "dataset",
        name: "Brain-regions",
        readable: true,
        versions: [{ vno: 1, id: 711, name: "v1", creationTime: at(0), createdBy: "Bob Builder" }],
      },
      { rid: hidden, kind: "dataset", readable: false, versions: [{ vno: 3, id: 0, creationTime: at(0) }] },
      {
        rid: repository,
        kind: "external-resource",
        name: "brainglobe-utils",
        readable: true,
        versions: [],
        revision: "2fc0b384551b422feeeb94523d550686a7746af0",
      },
    ],
    executions: [
      {
        eid: executions.first,
        workflow,
        vno: 1,
        name: "First try",
        outcome: "failed",
        startedAt: at(1),
        endedAt: at(2),
        startedBy: "Bob Builder",
        askedByAgent: false,
        kept: 0,
        reused: 0,
      },
      {
        eid: executions.second,
        workflow,
        vno: 1,
        name: "Second try",
        outcome: "completed",
        startedAt: at(3),
        endedAt: at(4),
        startedBy: "Bob Builder",
        askedByAgent: false,
        kept: 1,
        reused: 0,
      },
      {
        eid: executions.third,
        workflow,
        vno: 2,
        name: "Densities",
        outcome: "completed",
        startedAt: at(11),
        endedAt: at(12),
        startedBy: "Bob Builder",
        askedByAgent: true,
        approvedBy: "Alice Analyst",
        kept: 2,
        reused: 1,
        unit: { cuid: 7, name: "Small", cpu: "2", memory: "2Gi" },
      },
    ],
    results: [
      { eid: executions.second, operatorId: "op2", operatorName: "Count spots per region", port: 0, rows: 294 },
      {
        eid: executions.third,
        operatorId: "op2",
        operatorName: "Count spots per region",
        port: 0,
        rows: 294,
        reusedFrom: executions.second,
      },
      { eid: executions.third, operatorId: "op6", operatorName: "Cells per mm3 by region", port: 0, rows: 294 },
    ],
    edges: [
      {
        from: { rid: spots, vno: 1 },
        to: { rid: workflow, vno: 1 },
        relation: "reads",
        executed: true,
        parts: [executed("op1", "Load mouse brain spots", "mouse_brain_spots.csv")],
      },
      {
        from: { rid: spots, vno: 1 },
        to: { rid: workflow, vno: 2 },
        relation: "reads",
        executed: true,
        parts: [executed("op1", "Load mouse brain spots", "mouse_brain_spots.csv")],
      },
      {
        from: { rid: regions, vno: 1 },
        to: { rid: workflow, vno: 2 },
        relation: "reads",
        executed: true,
        parts: [executed("op4", "Load brain region volumes", "brain_regions.csv")],
      },
      {
        from: { rid: hidden, vno: 3 },
        to: { rid: workflow, vno: 2 },
        relation: "reads",
        executed: false,
        parts: [{ operatorId: "op9", operatorName: "Scan", file: "secret.csv", executed: false }],
      },
      {
        from: { rid: repository },
        to: { rid: workflow, vno: 2 },
        relation: "madeFrom",
        executed: true,
        parts: [
          executed(
            "op2",
            "Count spots per region",
            "brainglobe_utils/brainmapper/analysis.py",
            "count_points_per_brain_region"
          ),
          executed("op6", "Cells per mm3 by region", "brainglobe_utils/brainmapper/analysis.py", "calculate_densities"),
        ],
      },
    ],
  };
}
