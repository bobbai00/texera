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

// The external resources the catalog keeps (api/catalog/kinds/external-resource.tsp): what Texera refers to that is
// kept elsewhere, a repository on GitHub, pinned at one commit. The catalog's routes for them are with its others
// (./catalog); here are their records, which a test adds with addExternalResource().

import { admin } from "../fixtures";
import { type MockResource, nextRid } from "./access";
import type { MockDb } from "./index";

/** A file of an external resource that the catalog gives no text of, as one that is not text, and why. */
export interface MockWithheldFile {
  size: number;
  withheld: string;
}

/** What the catalog keeps of an external resource beside its resource row (db.resources). */
export interface MockExternalResource {
  rid: number;
  name: string;
  description: string | null;
  /** In epoch milliseconds. */
  creationTime: number;
  provider: "github";
  url: string;
  revision: string;
  ref?: string;
  /** Its files at its revision, by their paths from its root: their text, or what is withheld of one. */
  files: Record<string, string | MockWithheldFile>;
  /** Whether GitHub gave fewer files than the repository holds. */
  truncated: boolean;
}

/** An external resource as a test describes it. Only the name is needed; the owner is the admin. */
export interface ExternalResourceSeed {
  name: string;
  description?: string;
  ownerUid?: number;
  grants?: MockResource["grants"];
  /** The chat it was added in, by its rid. */
  createdIn?: number;
  creationTime?: number;
  url?: string;
  revision?: string;
  ref?: string;
  files?: Record<string, string | MockWithheldFile>;
  truncated?: boolean;
}

/** Adds an external resource, as if its owner had added it by its address, and returns it. */
export function addExternalResource(db: MockDb, seed: ExternalResourceSeed): MockExternalResource {
  const { name, ownerUid = admin.uid, grants = [], createdIn } = seed;
  const resource: MockExternalResource = {
    rid: nextRid(db),
    name,
    description: seed.description ?? null,
    creationTime: seed.creationTime ?? Date.UTC(2026, 10, 12, 12),
    provider: "github",
    url: seed.url ?? `https://github.com/brainglobe/${name}`,
    revision: seed.revision ?? "4c1f0a9e2b7d6c5a8f3e1d0b9a7c6e5f4d3b2a10",
    ...(seed.ref !== undefined && { ref: seed.ref }),
    files: seed.files ?? {},
    truncated: seed.truncated ?? false,
  };
  db.externalResources.push(resource);
  db.resources.push({
    type: "external-resource",
    id: resource.rid,
    ownerUid,
    isPublic: false,
    grants,
    ...(createdIn !== undefined && { createdIn }),
  });
  return resource;
}

/** The size of a file, as the catalog lists it: its text's bytes, or what it says of one it withholds. */
export function sizeOf(file: string | MockWithheldFile): number {
  return typeof file === "string" ? new TextEncoder().encode(file).byteLength : file.size;
}
