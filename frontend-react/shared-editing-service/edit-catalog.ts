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

// What a batch of changes to a workflow names in the catalog (edit.ts): the versions of datasets and models, and the
// external resources, that its operations read. Each is looked up as the person the batch is made for, before the batch
// is checked, so that a batch reads only what they may read.

import type { WorkflowEdit } from "@/lib/contract/gen/types.gen";
import { type Backend, BackendError } from "./backend";

/** Something that was looked up, or why the person may not read it, in the backend's words. */
export type LookUp<T> = { found: T } | { refused: string };

/** An external resource, as a workflow names it. */
export interface FoundResource {
  name: string;
  revision: string;
}

/** What a batch names in the catalog, as the person it is made for may read it. */
export interface LookedUp {
  /** The files of a version, by their paths in it. */
  files: (rid: number, vno: number) => LookUp<string[]>;
  externalResource: (rid: number) => LookUp<FoundResource>;
}

/** Looks up every version and every external resource that a batch reads, each once: a read with a vno is of a version. */
export async function lookUp({ operations = [] }: WorkflowEdit, backend: Backend, token: string): Promise<LookedUp> {
  const reads = operations.flatMap(operation => Object.values(operation.reads ?? {}).flat());
  const versionKey = (rid: number, vno: number) => `${rid}/${vno}`;
  const versions = new Map<string, Promise<LookUp<string[]>>>();
  const externalResources = new Map<number, Promise<LookUp<FoundResource>>>();
  for (const { rid, vno } of reads) {
    if (rid === undefined) continue;
    if (vno === undefined) {
      if (!externalResources.has(rid)) externalResources.set(rid, answered(backend.externalResource(rid, token)));
    } else if (!versions.has(versionKey(rid, vno))) {
      versions.set(versionKey(rid, vno), answered(backend.files(rid, vno, token)));
    }
  }
  const [files, resources] = await Promise.all([allOf(versions), allOf(externalResources)]);
  const notRead = { refused: "It was not looked up." };
  return {
    files: (rid, vno) => files.get(versionKey(rid, vno)) ?? notRead,
    externalResource: rid => resources.get(rid) ?? notRead,
  };
}

/** What a look-up found, or the backend's refusal of it. A backend that fails is no mistake of the batch. */
async function answered<T>(asked: Promise<T>): Promise<LookUp<T>> {
  try {
    return { found: await asked };
  } catch (error) {
    if (error instanceof BackendError && error.final) return { refused: error.said ?? error.message };
    throw error;
  }
}

const allOf = async <K, T>(asked: Map<K, Promise<T>>): Promise<Map<K, T>> =>
  new Map(await Promise.all([...asked].map(async ([key, value]) => [key, await value] as const)));
