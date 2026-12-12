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

// The Python environments the catalog keeps (api/catalog/kinds/environment.tsp): each version adds requirements to the
// version it is based on, down to a version of Default, which brings Python, and has its builds, which the unit manager
// makes. The catalog's routes for them are with its others (./catalog); here are their records, which a test adds with
// addEnvironment(), or addBuiltinEnvironments() for the ones that come with Texera, and the grammar every requirement
// passes (PythonRequirements.scala).

import { admin } from "../fixtures";
import { type MockResource, nextRid } from "./access";
import type { MockDb } from "./index";

/** The uid of the system account, which owns what comes with Texera (SystemAccount.scala). */
export const systemUid = 0;

export type MockBuildStatus = "PENDING" | "BUILDING" | "READY" | "FAILED";

/** A build of a version, as the catalog answers it, but with its times in epoch milliseconds. */
export interface MockEnvironmentBuild {
  bid: number;
  status: MockBuildStatus;
  hardware: "CPU" | "GPU";
  arch: string;
  current: boolean;
  error?: string;
  pythonFull?: string;
  packages?: string[];
  archiveBytes?: number;
  createdAt: number;
  finishedAt?: number;
}

/** A version of an environment, like a row of environment_version with its builds. */
export interface MockEnvironmentVersion {
  vno: number;
  /** In epoch milliseconds. */
  creationTime: number;
  creatorUid?: number;
  /** The version it is based on, by its environment's rid and its number. None for a version of Default. */
  base?: { rid: number; vno: number };
  /** The Python it runs: the one a version of Default brings, which every version based on it runs. */
  python: string;
  requirements: string[];
  gpu: boolean;
  builds: MockEnvironmentBuild[];
}

/** What the catalog keeps of an environment beside its resource row (db.resources). */
export interface MockEnvironment {
  rid: number;
  name: string;
  description: string | null;
  /** In epoch milliseconds. */
  creationTime: number;
  /** The key of one that comes with Texera, such as "default". */
  builtinKey?: string;
  /** Oldest first. */
  versions: MockEnvironmentVersion[];
}

/** An environment as a test describes it. Only the name is needed; the owner is the admin, and its builds are ready. */
export interface EnvironmentSeed {
  name: string;
  description?: string;
  ownerUid?: number;
  grants?: MockResource["grants"];
  isPublic?: boolean;
  builtinKey?: string;
  /** The project it is in, by its rid. */
  project?: number;
  creationTime?: number;
  /** The rid of the environment its first version is based on. Default's, when there is one and this is not Default. */
  base?: number;
  /** The number of the version of `base` it is based on: its newest, if none. */
  baseVno?: number;
  /** For Default: the Python it brings. */
  python?: string;
  requirements?: string[];
  gpu?: boolean;
  creatorUid?: number;
  /** How far its version's builds have come: ready, if none. */
  status?: MockBuildStatus;
  /** Why its builds failed, for builds that failed. */
  error?: string;
}

/** The processor every build of the fake backend is for. */
const arch = "x86_64";
/** The exact Python every ready build runs. */
const pythonFull = "3.12.16";

/** The newest version of an environment. */
export const newestOf = (environment: MockEnvironment) => environment.versions.at(-1)!;

/** The environment that brings Python, which every other is based on, while there is one. */
export const defaultOf = (db: MockDb) => db.environments.find(each => each.builtinKey === "default");

/** One version of an environment, by its number. */
export function versionOf(db: MockDb, rid: number, vno: number): MockEnvironmentVersion | undefined {
  return db.environments.find(each => each.rid === rid)?.versions.find(each => each.vno === vno);
}

/** The versions under a version, nearest first, down to a version of Default, which brings Python. */
function chainUnder(db: MockDb, version: Pick<MockEnvironmentVersion, "base">): MockEnvironmentVersion[] {
  const under = version.base && versionOf(db, version.base.rid, version.base.vno);
  return under ? [under, ...chainUnder(db, under)] : [];
}

/** A requirement as a build has it exactly: a bound is made a pin, and a package without one is pinned at 1.0. */
const pinned = (line: string) => {
  const [name] = splitRequirement(line);
  return line.includes("==") ? line : `${name}==1.0`;
};

/** The builds of a new version: one for CPUs, and one for GPUs as well where it is built for them. */
function buildsOf(
  db: MockDb,
  version: Omit<MockEnvironmentVersion, "builds">,
  status: MockBuildStatus,
  error: string | undefined,
  at: number
): MockEnvironmentBuild[] {
  const firstBid = Math.max(
    0,
    ...db.environments.flatMap(each => each.versions.flatMap(v => v.builds.map(b => b.bid)))
  );
  const packages = [version, ...chainUnder(db, version)]
    .flatMap(each => each.requirements)
    .map(pinned)
    .toSorted();
  return (version.gpu ? (["CPU", "GPU"] as const) : (["CPU"] as const)).map((hardware, index) => ({
    bid: firstBid + index + 1,
    status,
    hardware,
    arch,
    current: true,
    ...(status === "FAILED" && { error: error ?? "The package index could not be reached." }),
    ...(status === "READY" && { pythonFull, packages, archiveBytes: 1_000_000 * (packages.length + 1) }),
    createdAt: at,
    ...((status === "READY" || status === "FAILED") && { finishedAt: at + 10_000 }),
  }));
}

/** Adds a version to an environment, with its builds, and returns it. */
export function addVersion(
  db: MockDb,
  environment: MockEnvironment,
  {
    base,
    python,
    requirements,
    gpu,
    creatorUid,
    status = "READY",
    error,
    at = Date.now(),
  }: Pick<MockEnvironmentVersion, "base" | "requirements" | "gpu" | "creatorUid"> & {
    python?: string;
    status?: MockBuildStatus;
    error?: string;
    at?: number;
  }
): MockEnvironmentVersion {
  const under = base && versionOf(db, base.rid, base.vno);
  const fields = {
    vno: (environment.versions.at(-1)?.vno ?? 0) + 1,
    creationTime: at,
    ...(creatorUid !== undefined && { creatorUid }),
    ...(base && { base }),
    python: under?.python ?? python ?? "3.12",
    requirements,
    gpu,
  };
  const version = { ...fields, builds: buildsOf(db, fields, status, error, at) };
  environment.versions.push(version);
  return version;
}

/** Adds an environment with its first version, as if its owner had made it, and returns it. */
export function addEnvironment(db: MockDb, seed: EnvironmentSeed): MockEnvironment {
  const { name, ownerUid = admin.uid, grants = [], project } = seed;
  const creationTime = seed.creationTime ?? Date.UTC(2026, 11, 1, 12);
  const environment: MockEnvironment = {
    rid: nextRid(db),
    name,
    description: seed.description ?? null,
    creationTime,
    ...(seed.builtinKey !== undefined && { builtinKey: seed.builtinKey }),
    versions: [],
  };
  // Default is based on nothing; any other on the environment the seed names, or on Default.
  const on =
    seed.builtinKey === "default"
      ? undefined
      : seed.base !== undefined
        ? db.environments.find(each => each.rid === seed.base)
        : defaultOf(db);
  db.environments.push(environment);
  db.resources.push({
    type: "environment",
    id: environment.rid,
    ownerUid,
    isPublic: seed.isPublic ?? false,
    grants,
    ...(project !== undefined && { project }),
  });
  addVersion(db, environment, {
    ...(on && { base: { rid: on.rid, vno: seed.baseVno ?? newestOf(on).vno } }),
    python: seed.python,
    requirements: seed.requirements ?? [],
    gpu: seed.gpu ?? false,
    creatorUid: seed.creatorUid ?? ownerUid,
    status: seed.status,
    error: seed.error,
    at: creationTime,
  });
  return environment;
}

/**
 * Adds Default and Plotting, as the catalog makes the environments that come with Texera when it starts: owned by the
 * system account, public, and built.
 */
export function addBuiltinEnvironments(db: MockDb): { defaultEnvironment: MockEnvironment; plotting: MockEnvironment } {
  const builtin = { ownerUid: systemUid, isPublic: true, creationTime: Date.UTC(2026, 10, 1, 12) };
  const defaultEnvironment = addEnvironment(db, {
    ...builtin,
    name: "Default",
    builtinKey: "default",
    python: "3.12",
    requirements: ["numpy==2.1.3", "pandas==2.2.3", "pyarrow==18.1.0"],
  });
  const plotting = addEnvironment(db, {
    ...builtin,
    name: "Plotting",
    builtinKey: "plotting",
    requirements: ["plotly==5.24.1", "wordcloud==1.9.4"],
  });
  return { defaultEnvironment, plotting };
}

// The grammar of a requirement, as the catalog takes them: a package name, then nothing, or ==, >= or <= and a version.
const packageName = /^[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?$/;
const versionPattern = /^[A-Za-z0-9][A-Za-z0-9.+!*_-]{0,63}$/;
const boundOperators = ["==", ">=", "<="];
const maxRequirements = 200;

/** A text as a message of the service quotes it, cut after 64 characters. */
const quoted = (text: string) => `"${text.length > 64 ? `${text.slice(0, 64)}…` : text}"`;

/** Why pip would read the text as more than a package name or a version bound, if it would. */
function refusal(text: string): string | undefined {
  if (text.startsWith("-")) return "it starts with '-'";
  for (const character of text) {
    if (/\s/.test(character)) return "it contains whitespace";
    if (",;@/:[".includes(character)) return `it contains '${character}'`;
  }
  return undefined;
}

/** A requirement's package name and its version bound, which starts at the first of = < > ~ ! (split). */
function splitRequirement(line: string): [string, string] {
  const start = [...line].findIndex(character => "=<>~!".includes(character));
  return start < 0 ? [line, ""] : [line.slice(0, start), line.slice(start)];
}

/** What is wrong with a package and its version bound, in the service's words, if anything is (requirementLine). */
function requirementProblem(name: string, spec: string): string | undefined {
  const nameProblem = !name
    ? "the name is empty"
    : (refusal(name) ??
      (name.length > 128
        ? "a package name has at most 128 characters"
        : packageName.test(name)
          ? undefined
          : "a package name has letters, digits, '.', '_' or '-', and starts and ends with a letter or digit"));
  if (nameProblem) return `Package ${quoted(name)} is not valid: ${nameProblem}.`;
  // An empty bound is any version.
  if (!spec) return undefined;
  const operator = boundOperators.find(each => spec.startsWith(each));
  const specProblem =
    refusal(spec) ??
    (operator === undefined
      ? "a version bound starts with ==, >= or <="
      : versionPattern.test(spec.slice(operator.length))
        ? undefined
        : `the version after ${operator} has up to 64 letters, digits, '.', '+', '!', '*', '_' or '-', and starts with a letter or digit`);
  return specProblem && `Version ${quoted(spec)} of package ${quoted(name)} is not valid: ${specProblem}.`;
}

/**
 * The canonical lines of requirements as a user writes them: each trimmed, its package name in PEP 503's form, without
 * the empty ones, once each, in order; or, as a text, what is wrong with the first that breaks the grammar
 * (PythonRequirements.canonicalLines).
 */
export function canonicalLines(lines: string[]): string[] | string {
  const written = lines.map(line => line.trim()).filter(line => line !== "");
  if (written.length > maxRequirements) {
    return `An environment adds at most ${maxRequirements} packages; this one adds ${written.length}.`;
  }
  const canonical: string[] = [];
  for (const line of written) {
    const [name, spec] = splitRequirement(line);
    const problem = requirementProblem(name, spec);
    if (problem) return problem;
    canonical.push(name.replace(/[-_.]+/g, "-").toLowerCase() + spec);
  }
  return [...new Set(canonical)].toSorted();
}
