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

// How a public resource was received: how many people like it, how many copied it, and whether the signed-in user
// likes it (HubResource.scala). The same calls for every kind that can be public.

import { queryOptions } from "@tanstack/react-query";
import { api } from "@/lib/api-client";
import type { ResourceKind, ResourceRef } from "@/lib/resource";
import { publicKey } from "@/lib/session";
import { resourceKey } from "./api";

/** How many people like a resource, and how many copied it. */
export interface Reception {
  likes: number;
  clones: number;
}

/** The key that every query of how resources of a kind were received starts with. Anyone may read them. */
export function receptionKey(kind: ResourceKind) {
  return [...publicKey, "reception", kind] as const;
}

/** How resources of one kind were received, by their ids. Anyone may read it. */
export function receptionQuery(kind: ResourceKind, ids: number[]) {
  return queryOptions({
    queryKey: [...receptionKey(kind), ids.toSorted((a, b) => a - b)],
    queryFn: async (): Promise<Record<number, Reception>> => {
      const query = [
        `entityType=${kind}`,
        ...ids.map(id => `entityId=${id}`),
        "actionTypes=like",
        "actionTypes=clone",
      ].join("&");
      const answers = await api<{ entityId: number; counts: { like?: number; clone?: number } }[]>(
        `/hub/counts?${query}`
      );
      return Object.fromEntries(
        answers.map(({ entityId, counts }) => [entityId, { likes: counts.like ?? 0, clones: counts.clone ?? 0 }])
      );
    },
    enabled: ids.length > 0,
  });
}

/** Whether the signed-in user likes a resource. */
export function likedQuery(resource: ResourceRef) {
  const { kind, id } = resource;
  return queryOptions({
    queryKey: [...resourceKey(resource), "liked"],
    queryFn: async (): Promise<boolean> => {
      const [answer] = await api<{ isLiked: boolean }[]>(`/hub/isLiked?entityId=${id}&entityType=${kind}`);
      return answer?.isLiked ?? false;
    },
  });
}

export function setLiked({ kind, id }: ResourceRef, liked: boolean): Promise<void> {
  return api(`/hub/${liked ? "like" : "unlike"}`, {
    method: "POST",
    json: { entityId: id, entityType: kind },
    responseType: "void",
  });
}
