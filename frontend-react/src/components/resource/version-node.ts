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

// What a version on a workflow names. A workflow names a version of a dataset or of a model by its ids, which a rename
// leaves as they are (VersionNode in api/workflow.tsp); the page names it as people do, by the resource's kind, owner
// and name and the version's name, which the catalog says.

import { queryOptions } from "@tanstack/react-query";
import type { ResourcePath } from "@/lib/resource-path";
import type { Reader } from "@/lib/sign-in";
import { getResource, getVersion, kindPath } from "./catalog";

/**
 * The path of a version on a workflow, by its ids: a dataset's or a model's, which the catalog is asked for, the
 * resource first and then the version. It fails for one the reader may not read, and for any other kind.
 */
export function versionNodeQuery({ rid, vno }: { rid: number; vno: number }, reader: Reader) {
  return queryOptions({
    queryKey: ["versionNode", reader, rid, vno],
    queryFn: async ({ signal }): Promise<ResourcePath> => {
      const { data: resource } = await getResource({ path: { rid }, signal, throwOnError: true });
      const { kind } = resource;
      if (kind !== "dataset" && kind !== "model")
        throw new Error(`Resource ${rid} is a ${kind}, which has no versions of files.`);
      const { data: version } = await getVersion({
        path: { kind: kindPath(kind), rid, vno },
        signal,
        throwOnError: true,
      });
      return {
        kind,
        owner: resource.owner.email ?? resource.owner.name,
        name: resource.name,
        version: version.name ?? `v${vno}`,
      };
    },
    // A version stays as it was made; a rename of its resource shows when the page is opened again.
    staleTime: Infinity,
    retry: false,
  });
}
