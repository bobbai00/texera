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

// Making computing units (ComputingUnitManagingResource.scala). Listing and ending them is as for every kind of
// resource, in components/resource/api.ts, where the execution's unit picker and the administrators' page find
// them too.

import { queryOptions } from "@tanstack/react-query";
import type { ComputingUnit } from "@/components/resource/api";
import { api } from "@/lib/api-client";
import { inProject } from "@/lib/resource";

/** What a new unit may be: the types this deployment makes, and the limits it allows a unit of the cluster. */
export interface UnitOptions {
  types: ComputingUnit["type"][];
  cpu: string[];
  memory: string[];
  gpu: string[];
  /** How many worker nodes a unit of the cluster may have beside its main node: none, for 0. */
  maxWorkers: number;
}

export function unitOptionsQuery() {
  return queryOptions({
    queryKey: ["computingUnitOptions"],
    queryFn: async (): Promise<UnitOptions> => {
      const [{ typeOptions }, limits] = await Promise.all([
        api<{ typeOptions: string[] }>("/computing-unit/types"),
        api<{
          cpuLimitOptions: string[];
          memoryLimitOptions: string[];
          gpuLimitOptions: string[];
          maxWorkerNodes?: number;
        }>("/computing-unit/limits"),
      ]);
      return {
        types: typeOptions.filter((type): type is ComputingUnit["type"] => type === "kubernetes" || type === "local"),
        cpu: limits.cpuLimitOptions,
        memory: limits.memoryLimitOptions,
        gpu: limits.gpuLimitOptions,
        maxWorkers: limits.maxWorkerNodes ?? 0,
      };
    },
    staleTime: Infinity,
  });
}

/** Worker nodes of a unit of the cluster that are alike: how many, and what each has. */
export interface WorkerNodes {
  count: number;
  cpu: string;
  memory: string;
  gpu: string;
}

/**
 * A unit to make: one of the cluster, with its limits and the worker nodes it has beside its main node, or one that
 * runs elsewhere, at an address.
 */
export type NewUnit =
  | { type: "kubernetes"; name: string; cpu: string; memory: string; gpu: string; workers?: WorkerNodes[] }
  | { type: "local"; name: string; uri: string };

/** The shared memory a unit of the cluster gets, the Angular app's default. The dialog does not ask. */
const sharedMemory = "64Mi";

/**
 * The memory the engine's JVM takes of a unit of the cluster's memory limit, as the Angular app chooses it by
 * default: 1G of a unit of one gibibyte or less, 2G of a larger one. The dialog does not ask, and the service
 * makes no unit without it.
 */
export function engineMemoryOf(memoryLimit: string): string {
  const [, amount = "", unit = ""] = /^(\d+(?:\.\d+)?)(Gi|Mi)?$/.exec(memoryLimit.trim()) ?? [];
  const gibibytes = unit === "Gi" ? Number(amount) : unit === "Mi" ? Math.floor(Number(amount) / 1024) : 1;
  return gibibytes > 1 ? "2G" : "1G";
}

/**
 * Makes a unit for the user, in a project or in none, and returns its id. The server says why it will not, as for a
 * unit too many.
 */
export async function createComputingUnit(unit: NewUnit, project?: number): Promise<number> {
  // The service reads every field, and takes "NaN" for one that does not apply to the type.
  const json =
    unit.type === "kubernetes"
      ? {
          unitType: "kubernetes",
          name: unit.name,
          cpuLimit: unit.cpu,
          memoryLimit: unit.memory,
          gpuLimit: unit.gpu,
          jvmMemorySize: engineMemoryOf(unit.memory),
          shmSize: sharedMemory,
          uri: "",
          // Each worker node's engine takes of its memory as the main node's does.
          ...(unit.workers && unit.workers.length > 0
            ? {
                workers: unit.workers.map(({ count, cpu, memory, gpu }) => ({
                  cpuLimit: cpu,
                  memoryLimit: memory,
                  gpuLimit: gpu,
                  jvmMemorySize: engineMemoryOf(memory),
                  count,
                })),
              }
            : {}),
        }
      : {
          unitType: "local",
          name: unit.name,
          cpuLimit: "NaN",
          memoryLimit: "NaN",
          gpuLimit: "NaN",
          jvmMemorySize: "NaN",
          shmSize: "NaN",
          uri: unit.uri,
        };
  const created = await api<{ computingUnit: { cuid: number } }>("/computing-unit/create", {
    method: "POST",
    json,
    headers: inProject(project),
  });
  return created.computingUnit.cuid;
}

/** A node of a unit: its main node or a worker node, what it has, and where its pod stands. */
export interface UnitNode {
  id: number;
  role: "main" | "worker";
  cpu: string;
  memory: string;
  gpu: number;
  /** The pod it runs in. A unit that runs elsewhere has none. */
  pod?: string;
  /** As the cluster says: "Running", "Pending", "Failed", "Gone" or "Unknown". */
  phase: string;
}

/** A node as the server sends it (ComputingUnitNodeStatus). */
interface UnitNodeAnswer {
  node: { nid: number; role: string; cpu: string; memory: string; gpu: number; podName?: string | null };
  phase: string;
}

/** The nodes of unit `cuid`, its main node first. Their pods start and stop, so they are asked often. */
export function unitNodesQuery(cuid: number) {
  return queryOptions({
    queryKey: ["computingUnitNodes", cuid],
    queryFn: async (): Promise<UnitNode[]> =>
      (await api<UnitNodeAnswer[]>(`/computing-unit/${cuid}/nodes`)).map(({ node, phase }) => ({
        id: node.nid,
        role: node.role.toUpperCase() === "MASTER" ? "main" : "worker",
        cpu: node.cpu,
        memory: node.memory,
        gpu: node.gpu,
        ...(node.podName ? { pod: node.podName } : {}),
        phase,
      })),
    staleTime: 5_000,
  });
}
