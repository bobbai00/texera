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

import { http, HttpResponse } from "msw/http";
import { describe, expect, it } from "vitest";
import { server } from "@/testing/server";
import { QueryClient } from "@tanstack/react-query";
import { createComputingUnit, engineMemoryOf, unitNodesQuery } from "./api";

describe("engineMemoryOf", () => {
  it.each([
    ["1Gi", "1G"],
    ["512Mi", "1G"],
    ["2Gi", "2G"],
    ["4096Mi", "2G"],
    ["16Gi", "2G"],
  ])("gives the engine of a unit of %s %s", (limit, expected) => {
    expect(engineMemoryOf(limit)).toBe(expected);
  });
});

describe("createComputingUnit", () => {
  it("gives a unit of the cluster its engine's memory and its shared memory, which the service needs", async () => {
    let sent: unknown;
    server.use(
      http.post("/api/computing-unit/create", async ({ request }) => {
        sent = await request.json();
        return HttpResponse.json({ computingUnit: { cuid: 7 } });
      })
    );

    await expect(
      createComputingUnit({ type: "kubernetes", name: "mine", cpu: "2", memory: "2Gi", gpu: "0" })
    ).resolves.toBe(7);

    expect(sent).toMatchObject({
      unitType: "kubernetes",
      cpuLimit: "2",
      memoryLimit: "2Gi",
      gpuLimit: "0",
      jvmMemorySize: "2G",
      shmSize: "64Mi",
    });
  });

  it("sends each row of worker nodes with its engine's memory, and no rows for a unit of one node", async () => {
    const sent: Record<string, unknown>[] = [];
    server.use(
      http.post("/api/computing-unit/create", async ({ request }) => {
        sent.push((await request.json()) as Record<string, unknown>);
        return HttpResponse.json({ computingUnit: { cuid: 8 } });
      })
    );
    const unit = { type: "kubernetes", name: "big", cpu: "4", memory: "4Gi", gpu: "0" } as const;

    await createComputingUnit({
      ...unit,
      workers: [
        { count: 2, cpu: "2", memory: "1Gi", gpu: "0" },
        { count: 1, cpu: "4", memory: "4Gi", gpu: "1" },
      ],
    });
    await createComputingUnit({ ...unit, workers: [] });

    expect(sent[0].workers).toEqual([
      { cpuLimit: "2", memoryLimit: "1Gi", gpuLimit: "0", jvmMemorySize: "1G", count: 2 },
      { cpuLimit: "4", memoryLimit: "4Gi", gpuLimit: "1", jvmMemorySize: "2G", count: 1 },
    ]);
    expect(sent[1]).not.toHaveProperty("workers");
  });
});

describe("unitNodesQuery", () => {
  it("reads a unit's nodes, its main node first, with where each pod stands", async () => {
    server.use(
      http.get("/api/computing-unit/7/nodes", () =>
        HttpResponse.json([
          {
            node: { nid: 1, role: "MASTER", cpu: "4", memory: "4Gi", gpu: 0, podName: "computing-unit-7" },
            phase: "Running",
          },
          {
            node: { nid: 2, role: "WORKER", cpu: "2", memory: "2Gi", gpu: 1, podName: "computing-unit-7-worker-1" },
            phase: "Pending",
          },
          { node: { nid: 3, role: "MASTER", cpu: "NaN", memory: "NaN", gpu: 0, podName: null }, phase: "Running" },
        ])
      )
    );

    const nodes = await new QueryClient().fetchQuery(unitNodesQuery(7));

    expect(nodes).toEqual([
      { id: 1, role: "main", cpu: "4", memory: "4Gi", gpu: 0, pod: "computing-unit-7", phase: "Running" },
      { id: 2, role: "worker", cpu: "2", memory: "2Gi", gpu: 1, pod: "computing-unit-7-worker-1", phase: "Pending" },
      // A unit that runs elsewhere has no pod.
      { id: 3, role: "main", cpu: "NaN", memory: "NaN", gpu: 0, phase: "Running" },
    ]);
  });
});
