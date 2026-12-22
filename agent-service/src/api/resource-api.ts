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

// What the agent finds for the user besides the workflow: their datasets and models with their versions and files,
// the computing units they may execute on, and their warehouses. Every call is made with the user's own token, so the
// agent sees exactly what they may see. Everything is asked of the services through the gateway. The bytes of a
// file come by a link the File Service gives to whoever may read the file, as a download in the browser does.

import { env } from "../config/env";
import type { ResourceReference } from "../types/chat";

export type ResourceKind = "dataset" | "model";

/** A dataset or a model as the File Service lists it (DashboardDataset, DashboardModel), with what is read here. */
interface ListedAnswer {
  dataset?: ResourceAnswer;
  model?: ResourceAnswer & { framework?: string | null; format?: string | null };
  ownerEmail: string;
}

interface ResourceAnswer {
  did?: number;
  mid?: number;
  name: string;
  description?: string | null;
}

interface VersionAnswer {
  dvid?: number;
  mvid?: number;
  vno: number;
  name: string;
  creationTime: number;
}

interface FileNodeAnswer {
  name: string;
  type: "file" | "directory";
  size?: number;
  children?: FileNodeAnswer[];
}

export interface ResourceVersion {
  id: number;
  /** The version's number among its resource's versions: a workflow reads the version by it, with the resource's id. */
  vno: number;
  name: string;
  createdAt: number;
}

export interface ResourceFile {
  /** The file's path in its version, such as "islands/biscoe.csv". */
  path: string;
  size?: number;
}

export interface ComputingUnit {
  id: number;
  name: string;
  /** As the unit reports it, such as "Running" or "Pending". */
  status: string;
  type: string;
  isOwner: boolean;
  cpu?: string;
  memory?: string;
}

/** A request a service did not do, with what it answered. */
export class ServiceError extends Error {
  readonly status: number;

  constructor(status: number, what: string, detail: string) {
    super(`${what} failed (${status})${detail ? `: ${detail.slice(0, 300)}` : ""}`);
    this.status = status;
  }
}

async function ask<T>(token: string, path: string, init: { method?: string; json?: unknown } = {}): Promise<T> {
  const response = await fetch(new URL(`/api${path}`, env.TEXERA_GATEWAY_ENDPOINT), {
    method: init.method ?? (init.json === undefined ? "GET" : "POST"),
    headers: {
      Authorization: `Bearer ${token}`,
      ...(init.json !== undefined && { "Content-Type": "application/json" }),
    },
    body: init.json === undefined ? undefined : JSON.stringify(init.json),
  });
  if (!response.ok) throw new ServiceError(response.status, path, await response.text().catch(() => ""));
  // What a service does without saying anything back, as a rename, has no answer to read.
  const text = await response.text();
  return (text ? JSON.parse(text) : undefined) as T;
}

/**
 * Gives a dataset another name, which only letters, digits, - and _ make up, and says what it holds. Its owner or
 * someone who may change it may. A workflow reads the dataset by its id, which stays.
 */
export async function keepDataset(token: string, id: number, name: string, description: string): Promise<void> {
  await ask<void>(token, "/dataset/update/name", { json: { did: id, name } });
  await ask<void>(token, "/dataset/update/description", { json: { did: id, description } });
}

/**
 * The path of a version of a dataset or of a model, by which the File Service gives its files (FileResolver.scala).
 * Only the File Service is asked by it: a workflow names a version by its resource's id and its vno.
 */
function versionPath(kind: ResourceKind, ownerEmail: string, name: string, version: string): string {
  return `/${kind}/${ownerEmail}/${name}/${version}`;
}

/** The id of a dataset or a model the File Service answered with. */
function idOf(kind: ResourceKind, answer: ListedAnswer): number {
  return (kind === "dataset" ? answer.dataset?.did : answer.model?.mid)!;
}

/** The versions of a dataset or a model, newest first: none for one that nothing was put into yet. */
async function versionsOf(token: string, kind: ResourceKind, id: number): Promise<ResourceVersion[]> {
  return listVersions(token, kind, id).catch(() => []);
}

/** A dataset or a model as the File Service answers with one, with the newest of its versions. */
function referenceOf(kind: ResourceKind, answer: ListedAnswer, versions: ResourceVersion[]): ResourceReference {
  const resource = (kind === "dataset" ? answer.dataset : answer.model)!;
  const id = idOf(kind, answer);
  const newest = versions.at(0);
  return {
    kind,
    id,
    name: resource.name,
    ownerEmail: answer.ownerEmail,
    ...(resource.description && { description: resource.description }),
    ...(answer.model?.framework && { framework: answer.model.framework }),
    ...(answer.model?.format && { format: answer.model.format }),
    ...(newest && { version: newest.name, vno: newest.vno }),
  };
}

/** The user's datasets or models, their own and those shared with them, each with its newest version. */
export async function listResources(token: string, kind: ResourceKind): Promise<ResourceReference[]> {
  const listed = await ask<ListedAnswer[]>(token, `/${kind}/list`);
  return Promise.all(
    listed.map(async answer => referenceOf(kind, answer, await versionsOf(token, kind, idOf(kind, answer))))
  );
}

/** One dataset or model by its id, as the user may read it, with its versions, newest first. */
export async function getResource(
  token: string,
  kind: ResourceKind,
  id: number
): Promise<{ resource: ResourceReference; versions: ResourceVersion[] }> {
  const answer = await ask<ListedAnswer>(token, `/${kind}/${id}`);
  const versions = await versionsOf(token, kind, id);
  return { resource: referenceOf(kind, answer, versions), versions };
}

/** The versions of a dataset or of a model, newest first. */
export async function listVersions(token: string, kind: ResourceKind, id: number): Promise<ResourceVersion[]> {
  const versions = await ask<VersionAnswer[]>(token, `/${kind}/${id}/version/list`);
  return versions
    .map(version => ({
      id: (kind === "dataset" ? version.dvid : version.mvid)!,
      vno: version.vno,
      name: version.name,
      createdAt: version.creationTime,
    }))
    .sort((a, b) => b.createdAt - a.createdAt);
}

/** Every file of a version, with its path in the version. */
export async function listFiles(
  token: string,
  kind: ResourceKind,
  id: number,
  versionId: number
): Promise<ResourceFile[]> {
  const { fileNodes } = await ask<{ fileNodes: FileNodeAnswer[] }>(
    token,
    `/${kind}/${id}/version/${versionId}/rootFileNodes`
  );
  const files: ResourceFile[] = [];
  const walk = (nodes: FileNodeAnswer[], folder: string) => {
    for (const node of nodes) {
      const path = folder ? `${folder}/${node.name}` : node.name;
      if (node.type === "directory") walk(node.children ?? [], path);
      else files.push({ path, ...(node.size !== undefined && { size: node.size }) });
    }
  };
  walk(fileNodes, "");
  return files;
}

/** The start of a file, as text where it is text. */
export interface FileStart {
  /** The text read. Empty for a file that is not text. */
  text: string;
  /** The size of the whole file, in bytes, where the storage says it. */
  size?: number;
  /** Whether the file goes on after what was read. */
  truncated: boolean;
  binary: boolean;
}

/**
 * Why the File Service gave no file, in words of the agent's own. What the service answers names the file by the path
 * it was asked with, which holds the email of the resource's owner and which the agent is not to write anywhere.
 */
function whyUnread(status: number): string {
  if (status === 401 || status === 403) return "you may not read it";
  if (status === 404) return "the version has no such file";
  return "the File Service did not give it";
}

/**
 * Reads the start of a file of a version, at most `maxBytes` of it. The File Service is asked for a link to the
 * file with the user's token, and gives one to whoever may read the dataset or the model. The link carries a token
 * of its own, which reads the bytes: it is relative to the service's origin, so it is followed at the gateway.
 *
 * @param resource the dataset or the model, as listResources or getResource gives it
 * @param version the version's name
 * @param file the file's path in the version, such as "islands/biscoe.csv"
 * @throws ServiceError naming the file by the resource, the version and the file, with why in words of its own: never
 *   by the path the File Service is asked with, nor in the service's words, which name that path
 */
export async function readFileStart(
  token: string,
  resource: Pick<ResourceReference, "kind" | "ownerEmail" | "name">,
  version: string,
  file: string,
  maxBytes: number
): Promise<FileStart> {
  const { kind } = resource;
  const path = `${versionPath(kind, resource.ownerEmail, resource.name, version)}/${file}`;
  const reading = `Reading ${file} of ${resource.name} "${version}"`;
  // The path is encoded twice: the service decodes it once more than a request's parameters are.
  const filePath = encodeURIComponent(encodeURIComponent(path));
  const linked = await fetch(
    new URL(`/api/${kind}/presign-download?filePath=${filePath}`, env.TEXERA_GATEWAY_ENDPOINT),
    {
      headers: { Authorization: `Bearer ${token}` },
    }
  );
  if (!linked.ok) throw new ServiceError(linked.status, reading, whyUnread(linked.status));
  const { presignedUrl } = (await linked.json()) as { presignedUrl: string };
  const response = await fetch(new URL(presignedUrl, env.TEXERA_GATEWAY_ENDPOINT), {
    headers: { Range: `bytes=0-${maxBytes - 1}` },
  });
  // An empty file has no first byte for a range to name, which the service answers as a range it cannot satisfy.
  if (response.status === 416) return { text: "", size: 0, truncated: false, binary: false };
  if (!response.ok) throw new ServiceError(response.status, reading, whyUnread(response.status));
  const bytes = new Uint8Array(await response.arrayBuffer());
  // "bytes 0-199/739" names the whole size; an answer without a range is the whole file.
  const whole = Number(/\/(\d+)$/.exec(response.headers.get("content-range") ?? "")?.[1]);
  const size = Number.isFinite(whole) ? whole : response.status === 200 ? bytes.length : undefined;
  const binary = bytes.subarray(0, 8000).includes(0);
  return {
    text: binary ? "" : new TextDecoder().decode(bytes),
    ...(size !== undefined && { size }),
    truncated: size !== undefined ? size > bytes.length : bytes.length >= maxBytes,
    binary,
  };
}

/** A unit as the service lists it (DashboardWorkflowComputingUnit), with what is read here. */
interface ComputingUnitAnswer {
  computingUnit: { cuid: number; name: string; type: string; resource?: string };
  status: string;
  isOwner: boolean;
}

function unitOf({ computingUnit, status, isOwner }: ComputingUnitAnswer): ComputingUnit {
  let limits: { cpuLimit?: string; memoryLimit?: string } = {};
  try {
    limits = JSON.parse(computingUnit.resource || "{}") as typeof limits;
  } catch {
    // A unit whose limits cannot be read is listed without them.
  }
  const said = (limit: string | undefined) => (limit && limit !== "NaN" ? limit : undefined);
  return {
    id: computingUnit.cuid,
    name: computingUnit.name,
    status,
    type: computingUnit.type,
    isOwner,
    ...(said(limits.cpuLimit) && { cpu: said(limits.cpuLimit) }),
    ...(said(limits.memoryLimit) && { memory: said(limits.memoryLimit) }),
  };
}

/** The computing units the user owns or that are shared with them. */
export async function listComputingUnits(token: string): Promise<ComputingUnit[]> {
  return (await ask<ComputingUnitAnswer[]>(token, "/computing-unit")).map(unitOf);
}

/** What kinds of unit this deployment makes, and with how much of what. */
export interface UnitChoices {
  types: string[];
  cpu: string[];
  memory: string[];
}

export async function unitChoices(token: string): Promise<UnitChoices> {
  const [{ typeOptions }, limits] = await Promise.all([
    ask<{ typeOptions: string[] }>(token, "/computing-unit/types"),
    ask<{ cpuLimitOptions: string[]; memoryLimitOptions: string[] }>(token, "/computing-unit/limits"),
  ]);
  return { types: typeOptions, cpu: limits.cpuLimitOptions, memory: limits.memoryLimitOptions };
}

/** The shared memory a cluster's unit gets: the default of the apps' dialogs, which do not ask for it either. */
const SHARED_MEMORY = "64Mi";

/**
 * The memory the engine's JVM takes of a cluster unit's memory limit, as the apps' dialogs choose it by default: 1G
 * of a unit of one gibibyte or less, 2G of a larger one.
 */
export function engineMemoryOf(memoryLimit: string): string {
  const [, amount = "", unit = ""] = /^(\d+(?:\.\d+)?)(Gi|Mi)?$/.exec(memoryLimit.trim()) ?? [];
  const gibibytes = unit === "Gi" ? Number(amount) : unit === "Mi" ? Math.floor(Number(amount) / 1024) : 1;
  return gibibytes > 1 ? "2G" : "1G";
}

/**
 * Makes a computing unit for the user. On a cluster it is a unit of their own with the CPUs and the memory asked for;
 * elsewhere it stands for the deployment's one engine, which every user's units share.
 */
export async function createComputingUnit(
  token: string,
  unit: { name: string; type: string; cpu?: string; memory?: string }
): Promise<ComputingUnit> {
  // The service reads every field, and takes "NaN" for one that does not apply to the type. Of a cluster's unit it
  // checks the engine's memory and the shared memory against the memory limit, and makes no unit without them.
  const cluster = unit.type === "kubernetes";
  const created = await ask<ComputingUnitAnswer>(token, "/computing-unit/create", {
    json: {
      unitType: unit.type,
      name: unit.name,
      cpuLimit: cluster ? (unit.cpu ?? "NaN") : "NaN",
      memoryLimit: cluster ? (unit.memory ?? "NaN") : "NaN",
      gpuLimit: cluster ? "0" : "NaN",
      jvmMemorySize: cluster && unit.memory ? engineMemoryOf(unit.memory) : "NaN",
      shmSize: cluster ? SHARED_MEMORY : "NaN",
      uri: cluster ? "" : env.WORKFLOW_EXECUTION_SERVICE_ENDPOINT,
    },
  });
  return unitOf(created);
}

/**
 * The warehouse an execution keeps its results in, where the deployment keeps them in each user's own warehouses
 * and the user's page named none: their first one, made for them if they have none. Undefined where there are none.
 */
export async function warehouseFor(token: string): Promise<number | undefined> {
  const { enabled, warehouses } = await ask<{ enabled: boolean; warehouses: { whid: number }[] }>(
    token,
    "/warehouse/status"
  );
  if (!enabled) return undefined;
  if (warehouses.length > 0) return warehouses[0].whid;
  await ask<unknown>(token, "/warehouse", { json: { name: "default" } });
  return (await ask<{ warehouses: { whid: number }[] }>(token, "/warehouse/status")).warehouses.at(0)?.whid;
}
