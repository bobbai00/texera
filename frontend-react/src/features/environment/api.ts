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

// The calls the app makes about Python environments, which the catalog alone keeps (/api/v1/environments): one of them,
// its versions, making one, adding a version and deleting one. Listing them, sharing them and the project one is in
// are what every kind shares (components/resource/api.ts). The catalog's words stop here.

import { queryOptions } from "@tanstack/react-query";
import {
  type Environment,
  type EnvironmentBuildStatus,
  type EnvironmentVersion,
  fromEnvironment,
  fromEnvironmentVersion,
  isBuilding,
  resourceKey,
} from "@/components/resource/api";
import {
  createEnvironment as createInCatalog,
  createEnvironmentVersion,
  deleteEnvironment,
  getEnvironment,
  listEnvironmentVersions,
} from "@/components/resource/catalog";
import type { ResourceDeletion } from "@/lib/resource";

/** The key every query about one environment starts with. */
const keyOf = (id: number) => resourceKey({ kind: "environment", id });

/** How often a page reads an environment again while one of its builds is being made. */
const buildingIntervalMs = 3_000;

/** One environment, as the signed-in user sees it, with its newest version and that version's builds. */
export function environmentQuery(id: number) {
  return queryOptions({
    queryKey: keyOf(id),
    queryFn: async ({ signal }): Promise<Environment> =>
      fromEnvironment((await getEnvironment({ path: { rid: id }, signal, throwOnError: true })).data),
    refetchInterval: query => (query.state.data && isBuilding(query.state.data.latest) ? buildingIntervalMs : false),
  });
}

/** Every version of an environment, newest first, each with its builds. */
export function environmentVersionsQuery(id: number) {
  return queryOptions({
    queryKey: [...keyOf(id), "versions"],
    queryFn: async ({ signal }): Promise<EnvironmentVersion[]> =>
      (await listEnvironmentVersions({ path: { rid: id }, signal, throwOnError: true })).data.items.map(
        fromEnvironmentVersion
      ),
    // A version never changes, but its builds do, until each is made or has failed.
    refetchInterval: query => (query.state.data?.some(isBuilding) ? buildingIntervalMs : false),
  });
}

/**
 * The requirements a text holds, one a line as in a requirements file, each without the spaces around it, and without
 * the lines that are empty. The catalog says what is wrong with the first it may not take.
 */
export function requirementsIn(text: string): string[] {
  return text
    .split("\n")
    .map(line => line.trim())
    .filter(line => line !== "");
}

/** An environment to make, with its first version. */
export interface NewEnvironment {
  name: string;
  description: string;
  /** The id of the environment its first version is based on, at that one's newest version: Default, if none. */
  base?: number;
  /** What its first version adds, one requirement each, as pip reads them: "nltk==3.9.1". */
  requirements: string[];
  /** Whether to build it for GPUs as well as for CPUs. */
  gpu: boolean;
  /** The id of the project it goes into, for one that goes into a project. */
  project?: number;
}

/** Makes an environment, which the catalog then builds. It refuses a name the user has given another environment. */
export async function createEnvironment({
  name,
  description,
  base,
  requirements,
  gpu,
  project,
}: NewEnvironment): Promise<Environment> {
  const { data } = await createInCatalog({
    body: {
      name,
      ...(description && { description }),
      ...(base !== undefined && { base: { rid: base } }),
      requirements,
      gpu,
    },
    headers: project === undefined ? {} : { "Texera-Project": project },
    throwOnError: true,
  });
  return fromEnvironment(data);
}

/**
 * A new version of an environment: what is left out is what its newest version has, but the base, which moves to the
 * newest version of the environment it is based on, or of the one given.
 */
export interface NewVersion {
  /** The id of the environment to base it on, at that one's newest version. */
  base?: number;
  requirements?: string[];
  gpu?: boolean;
  /** For a version of Default only: the Python it brings, as uv names it, such as "3.12". */
  python?: string;
}

/** Adds a version to an environment, which the catalog then builds. It refuses one that would change nothing. */
export async function addEnvironmentVersion(
  id: number,
  { base, requirements, gpu, python }: NewVersion
): Promise<EnvironmentVersion> {
  const { data } = await createEnvironmentVersion({
    path: { rid: id },
    body: {
      ...(base !== undefined && { base: { rid: base } }),
      ...(requirements !== undefined && { requirements }),
      ...(gpu !== undefined && { gpu }),
      ...(python !== undefined && { python }),
    },
    throwOnError: true,
  });
  return fromEnvironmentVersion(data);
}

/**
 * Deleting an environment, which only its owner may. The catalog refuses Default, which every environment is based on,
 * and one that another environment is based on.
 */
export const environmentDeletion: ResourceDeletion = {
  run: async id => {
    await deleteEnvironment({ path: { rid: id }, throwOnError: true });
  },
  consequence: "Its versions and their builds are deleted too.",
};

/**
 * How far the builds of a version for this Texera's Python runtime have come, as one status: failed if one has, else
 * being built or waiting while one is, else ready. None, for a version that has no build for this runtime.
 */
export function versionStatus(version: Pick<EnvironmentVersion, "builds">): EnvironmentBuildStatus | undefined {
  const current = new Set(version.builds.filter(build => build.current).map(build => build.status));
  if (current.size === 0) return undefined;
  return (["FAILED", "BUILDING", "PENDING"] as const).find(status => current.has(status)) ?? "READY";
}

/** The names of the environments that come with Texera, by their keys (amber/environments/*.txt). */
const builtinNames: Record<string, string> = {
  default: "Default",
  plotting: "Plotting",
  "scikit-learn": "Scikit-learn",
  "hugging-face": "Hugging Face",
  reddit: "Reddit",
};

/** The name of the environment that comes with Texera under `key`, for when it is not there to say it itself. */
export function builtinName(key: string): string {
  return builtinNames[key] ?? key;
}

/**
 * Whether `environment`, at its newest version, is the one that comes with Texera under `key` or is based on it at any
 * depth, as far as `all`, the environments the user may use, tell: what an environment picked for an operator that
 * needs that one must be. Every environment is based on Default. Compiling the workflow decides it from the versions
 * themselves, which an environment's newest version here stands for.
 */
export function isBasedOn(environment: Environment, key: string, all: readonly Environment[]): boolean {
  if (key === "default") return true;
  const byId = new Map(all.map(each => [each.id, each]));
  const seen = new Set<number>();
  for (let current: Environment | undefined = environment; current && !seen.has(current.id);) {
    if (current.builtinKey === key) return true;
    seen.add(current.id);
    const base: EnvironmentVersion["base"] = current.latest.base;
    if (base?.builtinKey === key) return true;
    current = base && byId.get(base.id);
  }
  return false;
}
