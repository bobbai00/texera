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

// The lineage of a resource, as the catalog builds it from what it records (GET /api/v1/resources/{rid}/lineage).

import { queryOptions } from "@tanstack/react-query";
import { resourceKey } from "@/components/resource/api";
import { getLineage } from "@/components/resource/catalog";
import type { LineageKind } from "@/components/resource/kinds";

/** The lineage of one resource, as the signed-in user may see it. */
export function lineageQuery(kind: LineageKind, id: number) {
  return queryOptions({
    queryKey: [...resourceKey({ kind, id }), "lineage"],
    queryFn: async ({ signal }) => (await getLineage({ path: { rid: id }, signal, throwOnError: true })).data,
  });
}

/**
 * The size of a computing unit as people read it, from the quantities Kubernetes counts it in: "2 cores · 2 GB",
 * with its GPUs where it has any. Empty where nothing of it is known.
 */
export function unitSize({ cpu, memory, gpu }: { cpu?: string; memory?: string; gpu?: number }): string {
  const cores = cpu === undefined ? undefined : cpu.endsWith("m") ? Number(cpu.slice(0, -1)) / 1000 : Number(cpu);
  const scale: Record<string, number> = { Ki: 1 / 1024 ** 2, Mi: 1 / 1024, Gi: 1, Ti: 1024 };
  const unit = memory?.match(/^([\d.]+)(Ki|Mi|Gi|Ti)$/);
  const gigabytes = unit ? Number(unit[1]) * (scale[unit[2] ?? ""] ?? 0) : undefined;
  return [
    cores !== undefined && Number.isFinite(cores) && cores > 0 ? `${cores} ${cores === 1 ? "core" : "cores"}` : "",
    gigabytes !== undefined
      ? gigabytes >= 1
        ? `${Math.round(gigabytes * 10) / 10} GB`
        : `${Math.round(gigabytes * 1024)} MB`
      : (memory ?? ""),
    gpu ? `${gpu} ${gpu === 1 ? "GPU" : "GPUs"}` : "",
  ]
    .filter(Boolean)
    .join(" · ");
}
