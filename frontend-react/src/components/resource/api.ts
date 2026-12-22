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

// The calls that are the same for every kind of resource: listing them, finding the one a path names, reading a
// dataset or a model, their versions, who a resource is shared with, where it came from, and the project it is in. The
// answers are turned into the app's own shapes here, so the backend's words stop at this file: its privilege, READ or
// WRITE, is the app's access level, "view" or "edit", and its rid, did, mid, wid, cuid, dvid and mvid are an id. Lists
// and versions are still read from each kind's own service, but for the external resources, the projects and the
// environments, which only the catalog keeps; who a resource is shared with, the chat it came from and its project are
// the catalog's to say for every kind (catalog.ts).

import { infiniteQueryOptions, type QueryClient, queryOptions } from "@tanstack/react-query";
import { api, ApiError } from "@/lib/api-client";
import { publicKey, type Reader } from "@/lib/sign-in";
import {
  type AccessLevel,
  accessLevelOf,
  isOwn,
  type NamedResourceRef,
  type Resource,
  type ResourceDeletion,
  type ResourceKind,
  type ResourceRef,
  type ResourceVersion,
  toAccessLevel,
} from "@/lib/resource";
import {
  type AccessList,
  type CatalogEnvironment,
  type CatalogEnvironmentBuild,
  type CatalogEnvironmentVersion,
  type CatalogExternalResource,
  type CatalogResource,
  type CatalogResourceRef,
  findUser,
  getResourceOfKind,
  grantAccess,
  kindPath,
  listAccess,
  listEnvironments,
  listExternalResources,
  listProjects,
  listResources,
  moveToProject,
  removeFromProject,
  revokeAccess,
  updateResource,
} from "./catalog";

// Query keys. Everything the cache holds about one resource nests under resourceKey, and every list of a kind
// under resourceListKey, so a change to a resource can refresh or forget all of it without knowing the queries. What
// a guest reads is what anyone may, so it is kept apart, under `publicKey`, and stays when the sign-in changes.

/** The key that every query of one reader starts with. */
function readerKey(reader: Reader) {
  return reader === "guest" ? publicKey : [];
}

/** The key that every query about one resource starts with, as the user reads it, or as a guest does. */
export function resourceKey({ kind, id }: ResourceRef, reader: Reader = "user") {
  return [...readerKey(reader), "resources", kind, id] as const;
}

/** The key that every list of the resources of a kind starts with, as the user reads it, or as a guest does. */
export function resourceListKey(kind: ResourceKind, reader: Reader = "user") {
  return [...readerKey(reader), "resources", kind, "list"] as const;
}

type Privilege = "NONE" | "READ" | "WRITE";

/** A dataset as every endpoint sends it (DashboardDataset), with the fields the app reads. */
export interface DatasetAnswer {
  dataset: { did: number; name: string; description: string | null; isPublic: boolean; creationTime: number };
  ownerEmail: string;
  /** "NONE" for a public dataset that is not shared with the user. */
  accessPrivilege: Privilege;
  isOwner: boolean;
  /** What its files take, in bytes, where the endpoint says. */
  size?: number;
}

/**
 * A model, which the server sends like a dataset (DashboardModel), with what it was made with and how it is saved,
 * null where its owner did not say.
 */
interface ModelAnswer extends Omit<DatasetAnswer, "dataset"> {
  model: {
    mid: number;
    name: string;
    description: string | null;
    isPublic: boolean;
    creationTime: number;
    framework: string | null;
    format: string | null;
  };
}

/** A workflow as the search sends it (DashboardWorkflow): owned by name. */
interface WorkflowAnswer {
  workflow: {
    wid: number;
    name: string;
    description: string | null;
    isPublic: boolean;
    creationTime: number;
    lastModifiedTime?: number | null;
  };
  ownerName: string;
  accessLevel: Privilege;
  isOwner: boolean;
}

/** The dataset of a server's answer, as a resource. */
export function fromDatasetAnswer({ dataset, ...answer }: DatasetAnswer): Resource & { kind: "dataset" } {
  return fromVersionedAnswer("dataset", dataset.did, dataset, answer);
}

/** The model of a server's answer, as a resource, with what its owner said it was made with and how it is saved. */
function fromModelAnswer({ model, ...answer }: ModelAnswer): Model {
  const { framework, format } = model;
  return {
    ...fromVersionedAnswer("model", model.mid, model, answer),
    ...(framework && { framework }),
    ...(format && { format }),
  };
}

function fromVersionedAnswer<K extends VersionedKind>(
  kind: K,
  id: number,
  { name, description, isPublic, creationTime }: DatasetAnswer["dataset"] | ModelAnswer["model"],
  { ownerEmail, accessPrivilege, isOwner, size }: Omit<DatasetAnswer, "dataset">
): Resource & { kind: K } {
  return {
    kind,
    id,
    name,
    description: description ?? "",
    owner: ownerEmail,
    isPublic,
    createdAt: creationTime,
    access: toAccessLevel({ isOwner, privilege: accessPrivilege, isPublic }),
    ...(typeof size === "number" && { size }),
  };
}

function fromWorkflowAnswer({ workflow, ownerName, accessLevel, isOwner }: WorkflowAnswer): Resource {
  return {
    kind: "workflow",
    id: workflow.wid,
    name: workflow.name,
    description: workflow.description ?? "",
    owner: ownerName,
    isPublic: workflow.isPublic,
    createdAt: workflow.creationTime,
    access: toAccessLevel({ isOwner, privilege: accessLevel, isPublic: workflow.isPublic }),
    ...(typeof workflow.lastModifiedTime === "number" && { changedAt: workflow.lastModifiedTime }),
  };
}

/**
 * The kinds whose resources a list page lists. A chat is listed where chats are, by the feature that has them, which
 * keeps its lists under resourceListKey too.
 */
export type ListedKind = Exclude<ResourceKind, "conversation">;

/**
 * The kinds the Dashboard Service's search finds. Computing units are listed by their own service, and external
 * resources, projects and environments by the catalog, which alone keeps them.
 */
export type SearchableKind = Exclude<ListedKind, "computing-unit" | "external-resource" | "project" | "environment">;

/** The kinds whose resources have versions, of files, which workflows read by the ids of a version. */
export type VersionedKind = Extract<ResourceKind, "dataset" | "model">;

/**
 * A version of a dataset or a model as people name it: by its resource's kind, owner and name, and its own name; and a
 * file in it, where one is meant. A workflow names a version by its ids instead, which a rename leaves as they are.
 */
export interface NamedVersion {
  kind: VersionedKind;
  /** The email of the user who owns it. Not every one has an @: the first administrator's is "texera". */
  owner: string;
  name: string;
  /** The name of the version, such as "v1" or "v2 - by island". */
  version: string;
  /** The path of a file in the version, such as "islands/biscoe.csv". */
  file?: string;
}

/**
 * A model: what every resource has, and what it was made with, such as "PyTorch", and how it is saved, where its
 * owner said.
 */
export interface Model extends Resource {
  kind: "model";
  framework?: string;
  format?: string;
}

/** A dataset or a model, as either is read: a model says what it was made with and how it is saved, where it does. */
export type VersionedResource = Resource & { kind: VersionedKind } & Partial<Pick<Model, "framework" | "format">>;

/**
 * Something kept outside Texera that Texera refers to, at one revision: for now a repository on GitHub, whose files
 * the catalog lists and reads at that revision.
 */
export interface ExternalResource extends Resource {
  kind: "external-resource";
  /** Where it is kept: "github". */
  provider: string;
  /** Its address, as a person opens it: https://github.com/<owner>/<repository>. */
  url: string;
  /** The revision it is pinned at, a commit, at which whatever Texera reads of it is read. */
  revision: string;
  /** The branch or tag whose head the revision was when it was added, where the catalog says. */
  ref?: string;
  /** How many files it holds at its revision. */
  fileCount: number;
}

/** How far a build of an environment version has come: waiting, being made, made, or failed. */
export type EnvironmentBuildStatus = "PENDING" | "BUILDING" | "READY" | "FAILED";

/**
 * An environment version built for one Python runtime, hardware and processor: what a computing unit fetches, once
 * for each machine, and runs read-only.
 */
export interface EnvironmentBuild {
  id: number;
  status: EnvironmentBuildStatus;
  /** "GPU" for a build with CUDA, "CPU" for one without. */
  hardware: "CPU" | "GPU";
  /** The processor it is built for: "x86_64" or "aarch64". */
  arch: string;
  /** Whether it is built for the Python runtime this Texera runs. One for an earlier runtime is kept for the runs in it. */
  current: boolean;
  /** Why it failed, in the builder's words. */
  error?: string;
  /** The exact Python it runs, once it is ready: "3.12.11". */
  python?: string;
  /** Every package it runs with, exactly, those of the versions under it included, once it is ready. */
  packages?: string[];
  /** What its archive takes, in bytes, once it is ready. */
  size?: number;
  /** When it was asked for, in epoch milliseconds. */
  createdAt: number;
  /** When it was ready or failed, in epoch milliseconds. */
  finishedAt?: number;
}

/** An environment version by its environment and its number: enough to name it and to link to it. */
export interface EnvironmentVersionRef {
  /** The id of the environment. */
  id: number;
  /** The name of the environment. */
  name: string;
  /** The number of the version within the environment. */
  version: number;
  /** The key of the environment, when it comes with Texera, such as "plotting". */
  builtinKey?: string;
}

/** A version of an environment: what it adds to the version it is based on. It never changes: a change is a new one. */
export interface EnvironmentVersion {
  /** Its number within the environment, from 1. */
  number: number;
  /** In epoch milliseconds. */
  createdAt: number;
  /** The name of who made it, where that is recorded. */
  createdBy?: string;
  /** The version it is based on, whose packages come with it. None for a version of Default, which brings Python. */
  base?: EnvironmentVersionRef;
  /** The Python it runs, as uv names it: "3.12". Every version runs the Python of the Default it is based on. */
  python: string;
  /** What it adds, one requirement each, as pip reads them: "nltk==3.9.1". */
  requirements: string[];
  /** Whether it is built for GPUs as well as for CPUs. */
  gpu: boolean;
  /** Its builds, for each Python runtime, hardware and processor, the current runtime's first. */
  builds: EnvironmentBuild[];
}

/**
 * A Python environment, which the operators' Python runs with: what every resource has, the key of one that comes
 * with Texera, and its newest version.
 */
export interface Environment extends Resource {
  kind: "environment";
  /**
   * The key of one that comes with Texera: "default", "plotting", "scikit-learn", "hugging-face" or "reddit". Every
   * signed-in user may use one, and only an administrator adds a version to it. Absent for one a user made.
   */
  builtinKey?: string;
  latest: EnvironmentVersion;
}

/** What each kind of resource is in the app: workflows and datasets are no more than a resource. */
interface ResourcesOfKinds {
  workflow: Resource;
  dataset: Resource;
  model: Model;
  "computing-unit": ComputingUnit;
  "external-resource": ExternalResource;
  project: Resource;
  environment: Environment;
}

export type ResourceOf<K extends ListedKind> = ResourcesOfKinds[K];

/**
 * What a list can be narrowed to by whether a resource is public, as its filter words each: everything, what anyone
 * may open, or what only its owner and the people it is shared with may.
 */
export const resourceVisibilities = { all: "All", public: "Public", private: "Private" } as const;

export type ResourceVisibility = keyof typeof resourceVisibilities;

/** The orders a list can be in, as the search names them. Every searchable kind has a name and a creation time. */
export const resourceOrders = {
  CreateTimeDesc: "Newest first",
  CreateTimeAsc: "Oldest first",
  NameAsc: "Name, A to Z",
  NameDesc: "Name, Z to A",
} as const;

export type ResourceOrder = keyof typeof resourceOrders;

export interface ResourceListSearch<K extends ListedKind = ListedKind> {
  kind: K;
  /**
   * Who reads the list. By default the user, who has everything they may open: their own, those shared with them
   * and, of a kind that can be public, everyone's public ones. A guest has the public ones alone.
   */
  reader?: Reader;
  /** Words to look for in names and descriptions. Without any, every resource is found. */
  keywords?: string;
  orderBy?: ResourceOrder;
  /** Only the public ones, or only the others, of a kind that can be public. By default all of them. */
  visibility?: ResourceVisibility;
  /**
   * Only what is in one project, by its id, of the user's list: their working project. Without one, what is in any
   * project or in none. A project is in no project, so a list of projects is never narrowed.
   */
  project?: number;
}

/** A part of a list, as every list is read: some of its resources, and whether there are more after them. */
export interface ListedResources<T extends Resource = Resource> {
  resources: T[];
  more: boolean;
}

/** One entry of the search's answer (DashboardClickableFileEntry): only the field of its kind is there. */
interface SearchEntry {
  resourceType: SearchableKind;
  workflow?: WorkflowAnswer;
  dataset?: DatasetAnswer;
  model?: ModelAnswer;
}

/** The search returns this many resources at a time. */
const pageSize = 20;

/** How often a list is read again while one of its resources is changing, such as a unit that is starting. */
const changingIntervalMs = 3_000;

/**
 * The resources of a kind that whoever reads may open, with the words asked for, in the order asked for, a part at a
 * time: the user's own, those shared with them and everyone's public ones, in one project or in all, or, for a guest,
 * the public ones alone. Either is narrowed to the public ones, or to the others, where the search says so.
 * Workflows, datasets and models are found by the one search the Dashboard Service has for them
 * (DashboardResource.scala). Computing units are listed by their own service, and external resources, projects and
 * environments by the catalog, all at once, so they are ordered here; none of them can be public. One of the user's
 * list that someone
 * else owns says its owner's name (`ownerName`), and the chat or the project it reached them through
 * (`sharedThrough`), as the catalog tells them. A list in which a resource is
 * changing, such as a unit that is starting or ending, is read again until none is.
 */
export function resourceListQuery<K extends ListedKind>({
  kind,
  reader = "user",
  keywords = "",
  orderBy = "CreateTimeDesc",
  visibility = "all",
  project,
}: ResourceListSearch<K>) {
  // Only the user's list is narrowed to a project, and never a list of projects.
  const inProject = reader === "user" && kind !== "project" ? project : undefined;
  const search = { keywords, orderBy, visibility, ...(inProject !== undefined && { project: inProject }) };
  return infiniteQueryOptions({
    queryKey: [...resourceListKey(kind, reader), search],
    queryFn: async ({ pageParam: start, client, signal }) => {
      // The catalog says itself what reached the user through a chat or a project.
      if (kind === "external-resource") return (await listExternal(search, signal)) as ListedResources<ResourceOf<K>>;
      if (kind === "project") return (await listAllProjects(search, signal)) as ListedResources<ResourceOf<K>>;
      if (kind === "environment") return (await listAllEnvironments(search, signal)) as ListedResources<ResourceOf<K>>;
      const listed = await (kind === "computing-unit"
        ? listComputingUnits(search)
        : searchResources(kind, reader, search, start));
      const resources = reader === "user" ? await withShared(client, kind, listed.resources) : listed.resources;
      return { ...listed, resources } as ListedResources<ResourceOf<K>>;
    },
    initialPageParam: 0,
    getNextPageParam: (lastPage, pages) => (lastPage.more ? pages.length * pageSize : undefined),
    refetchInterval: query =>
      query.state.data?.pages.some(page => page.resources.some(isChanging)) ? changingIntervalMs : false,
  });
}

/** What a list is asked for, besides the kind and who reads it. */
interface ListSearch {
  keywords: string;
  orderBy: ResourceOrder;
  /** The id of the project whose resources alone are found. */
  project?: number;
}

/** What the search is asked for, besides the kind and who reads it. */
interface Search extends ListSearch {
  /** Whether only the public ones are found, or only the others. */
  visibility: ResourceVisibility;
  /** The email of the one whose resources alone are found. */
  owner?: string;
}

/**
 * What the Dashboard Service's search finds of a kind for whoever reads: for the user, their own, those shared with
 * them and everyone's public ones; for a guest, the public ones, from the search anyone may ask.
 */
async function searchResources(
  kind: SearchableKind,
  reader: Reader,
  { keywords, orderBy, visibility, owner, project }: Search,
  start: number,
  signal?: AbortSignal
): Promise<ListedResources<ResourceOf<SearchableKind>>> {
  const query = {
    resourceType: kind,
    query: keywords,
    orderBy,
    start,
    count: pageSize,
    ...(reader === "user" && { includePublic: true }),
    ...(visibility !== "all" && { isPublic: visibility === "public" }),
    ...(owner !== undefined && { owner }),
    ...(project !== undefined && { project }),
  };
  const { results, more } = await api<{ results: SearchEntry[]; more: boolean }>(
    reader === "guest" ? "/dashboard/publicSearch" : "/dashboard/search",
    { query, signal }
  );
  return { resources: results.map(fromSearchEntry), more };
}

/**
 * The dataset or the model that a path names, found by its owner and its name among those whoever reads may open: for
 * the user, their own, the ones shared with them and the public ones; for a guest, the public ones alone. Null where
 * it is none of them. The search is asked for every resource of the kind of the owner's, without words, a page at a
 * time until the name is there: it finds words, not names, and the name is matched exactly, as the server reads a
 * path (FileResolver.scala). It reads no further than a page that brings nothing, whatever the search says of more,
 * and stops asking once whoever asked has gone, as a chip that is closed.
 */
export function resourceLookupQuery(
  { kind, owner, name }: Pick<NamedVersion, "kind" | "owner" | "name">,
  reader: Reader
) {
  return queryOptions({
    queryKey: [...resourceListKey(kind, reader), "named", owner, name],
    // A dataset, or a model, which says what it was made with and how it is saved.
    queryFn: async ({ signal }): Promise<VersionedResource | null> => {
      const search: Search = { keywords: "", orderBy: "NameAsc", visibility: "all", owner };
      for (let start = 0; ; start += pageSize) {
        const { resources, more } = await searchResources(kind, reader, search, start, signal);
        const found = resources.find(resource => resource.name === name && resource.owner === owner);
        if (found) return { ...found, kind };
        if (!more || resources.length === 0) return null;
      }
    },
  });
}

/**
 * A dataset or a model, as the signed-in user sees it, with the chat it was made in, if the catalog says it was made in
 * one. A model says what it was made with and how it is saved, where its owner said. Its versions and their files nest
 * under it in the cache, so refreshing or forgetting it covers them.
 */
export function versionedResourceQuery(resource: { kind: VersionedKind; id: number }) {
  const { kind, id } = resource;
  return queryOptions({
    queryKey: resourceKey(resource),
    queryFn: async (): Promise<VersionedResource> => {
      const [answer, provenance] = await Promise.all([
        api<DatasetAnswer | ModelAnswer>(`/${kind}/${id}`),
        provenanceOf(resource),
      ]);
      return { ...("model" in answer ? fromModelAnswer(answer) : fromDatasetAnswer(answer)), ...provenance };
    },
  });
}

/**
 * A version as the server sends it (DatasetVersion, ModelVersion), by the id of its kind's. Its name is "v1", or
 * "v2 - " and the description it was made with.
 */
export type VersionAnswer = { vno: number; name: string; creationTime: number } & ({ dvid: number } | { mvid: number });

/** The version of a server's answer, as a version of any kind. */
export function fromVersionAnswer(answer: VersionAnswer): ResourceVersion {
  const { vno, name, creationTime } = answer;
  return { id: "dvid" in answer ? answer.dvid : answer.mvid, vno, name, createdAt: creationTime };
}

/**
 * The versions of a dataset or a model, newest first: of one the user may read, or of a public one, for a guest. They
 * nest under the resource's key, so refreshing or forgetting it covers them.
 */
export function versionListQuery(resource: { kind: VersionedKind; id: number }, reader: Reader = "user") {
  return queryOptions({
    queryKey: [...resourceKey(resource, reader), "versions"],
    queryFn: () => versionsOf(resource, reader),
  });
}

/** The versions of a dataset or a model, newest first, as `versionListQuery` asks for them. */
export async function versionsOf({ kind, id }: { kind: VersionedKind; id: number }, reader: Reader) {
  return (await api<VersionAnswer[]>(`/${kind}/${id}/${reader === "guest" ? "publicVersion" : "version"}/list`))
    .map(fromVersionAnswer)
    .sort((a, b) => b.createdAt - a.createdAt);
}

/**
 * A public dataset or model, as anyone may read it, signed in or not (DatasetResource.getPublicDataset,
 * ModelResource.getPublicModel): null where there is none of that kind by that id. One that is not public is refused.
 */
export async function publicVersionedResource({
  kind,
  id,
}: {
  kind: VersionedKind;
  id: number;
}): Promise<VersionedResource | null> {
  try {
    const answer = await api<DatasetAnswer | ModelAnswer>(`/${kind}/public/${id}`);
    return "model" in answer ? fromModelAnswer(answer) : fromDatasetAnswer(answer);
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return null;
    throw error;
  }
}

/** How each order sorts resources, for a list that is ordered here and not by the search. */
const orderings: Record<ResourceOrder, (a: Resource, b: Resource) => number> = {
  CreateTimeDesc: (a, b) => b.createdAt - a.createdAt,
  CreateTimeAsc: (a, b) => a.createdAt - b.createdAt,
  NameAsc: (a, b) => a.name.localeCompare(b.name),
  NameDesc: (a, b) => b.name.localeCompare(a.name),
};

/** An external resource of a catalog's answer, as the app's own. */
export function fromExternalResource(answer: CatalogExternalResource): ExternalResource {
  const { provider, url, revision, ref, fileCount } = answer;
  return {
    ...fromCatalogResource({ ...answer, kind: "external-resource" }),
    kind: "external-resource",
    provider,
    url,
    revision,
    ...(ref && { ref }),
    fileCount,
  };
}

/** Every item of a list of the catalog, read a page at a time from the cursor each page gives for the next. */
async function allPages<T>(page: (cursor?: string) => Promise<{ items: T[]; nextCursor?: string }>): Promise<T[]> {
  const items: T[] = [];
  let cursor: string | undefined;
  do {
    const answer = await page(cursor);
    items.push(...answer.items);
    // It reads no further than a page that brings nothing, whatever the catalog says of more.
    cursor = answer.items.length > 0 ? answer.nextCursor : undefined;
  } while (cursor !== undefined);
  return items;
}

/** The external resources the user reaches, with the words asked for, all at once, in the order asked for. */
async function listExternal(
  { keywords, orderBy, project }: ListSearch,
  signal?: AbortSignal
): Promise<ListedResources<ExternalResource>> {
  const items = await allPages(
    async cursor =>
      (
        await listExternalResources({
          query: {
            ...(keywords && { q: keywords }),
            ...(project !== undefined && { project }),
            limit: catalogPageSize,
            cursor,
          },
          signal,
          throwOnError: true,
        })
      ).data
  );
  return { resources: items.map(fromExternalResource).toSorted(orderings[orderBy]), more: false };
}

/** The projects the user may read, with the words asked for, all at once, in the order asked for. */
async function listAllProjects(
  { keywords, orderBy }: ListSearch,
  signal?: AbortSignal
): Promise<ListedResources<Resource>> {
  const items = await allPages(
    async cursor =>
      (
        await listProjects({
          query: { ...(keywords && { q: keywords }), limit: catalogPageSize, cursor },
          signal,
          throwOnError: true,
        })
      ).data
  );
  const resources = items.map(project => fromCatalogResource({ ...project, kind: "project" }));
  return { resources: resources.toSorted(orderings[orderBy]), more: false };
}

/**
 * The environments the user may use, with the words asked for, all at once, in the order asked for: the ones that come
 * with Texera, their own, and those shared with them, or, in a project, those in it.
 */
async function listAllEnvironments(
  { keywords, orderBy, project }: ListSearch,
  signal?: AbortSignal
): Promise<ListedResources<Environment>> {
  const items = await allPages(
    async cursor =>
      (
        await listEnvironments({
          query: {
            ...(keywords && { q: keywords }),
            ...(project !== undefined && { project }),
            limit: catalogPageSize,
            cursor,
          },
          signal,
          throwOnError: true,
        })
      ).data
  );
  return { resources: items.map(fromEnvironment).toSorted(orderings[orderBy]), more: false };
}

/** A build of a catalog's answer, as the app's own. */
function fromEnvironmentBuild(build: CatalogEnvironmentBuild): EnvironmentBuild {
  const { bid, status, hardware, arch, current, error, pythonFull, packages, archiveBytes, createdAt, finishedAt } =
    build;
  return {
    id: bid,
    status,
    hardware,
    arch,
    current,
    ...(error !== undefined && { error }),
    ...(pythonFull !== undefined && { python: pythonFull }),
    ...(packages !== undefined && { packages }),
    ...(archiveBytes !== undefined && { size: archiveBytes }),
    createdAt: Date.parse(createdAt),
    ...(finishedAt !== undefined && { finishedAt: Date.parse(finishedAt) }),
  };
}

/** An environment version of a catalog's answer, as the app's own. */
export function fromEnvironmentVersion(answer: CatalogEnvironmentVersion): EnvironmentVersion {
  const { vno, creationTime, createdBy, base, python, requirements, gpu, builds } = answer;
  return {
    number: vno,
    createdAt: Date.parse(creationTime),
    ...(createdBy && { createdBy: createdBy.name }),
    ...(base && {
      base: {
        id: base.rid,
        name: base.name,
        version: base.vno,
        ...(base.builtinKey !== undefined && { builtinKey: base.builtinKey }),
      },
    }),
    python,
    requirements,
    gpu,
    builds: builds.map(fromEnvironmentBuild),
  };
}

/** An environment of a catalog's answer, as the app's own. */
export function fromEnvironment(answer: CatalogEnvironment): Environment {
  return {
    ...fromCatalogResource({ ...answer, kind: "environment" }),
    kind: "environment",
    ...(answer.builtinKey !== undefined && { builtinKey: answer.builtinKey }),
    latest: fromEnvironmentVersion(answer.latest),
  };
}

/** Whether a build of the version for this Texera's Python runtime is still to be made: waiting, or being made. */
export function isBuilding(version: Pick<EnvironmentVersion, "builds">): boolean {
  return version.builds.some(build => build.current && (build.status === "PENDING" || build.status === "BUILDING"));
}

async function listComputingUnits({ keywords, orderBy, project }: ListSearch): Promise<ListedResources<ComputingUnit>> {
  const words = keywords.toLowerCase().split(/\s+/).filter(Boolean);
  const units = (await fetchComputingUnits(project)).filter(unit => {
    const text = `${unit.name} ${unit.description}`.toLowerCase();
    return words.every(word => text.includes(word));
  });
  return { resources: units.toSorted(orderings[orderBy]), more: false };
}

/** Whether a resource is on its way to another state: a unit that is starting or ending, an environment being built. */
const isChanging = (resource: Resource) =>
  ("status" in resource && (resource.status === "Pending" || resource.status === "Terminating")) ||
  (resource.kind === "environment" && isBuilding((resource as Environment).latest));

function fromSearchEntry({ workflow, dataset, model }: SearchEntry): ResourceOf<SearchableKind> {
  if (workflow) return fromWorkflowAnswer(workflow);
  if (dataset) return fromDatasetAnswer(dataset);
  if (model) return fromModelAnswer(model);
  throw new Error("The server sent a search result of a kind this app does not know.");
}

// Where a resource came from, which the catalog says of every kind: the chat that made it, the project it is in, and
// the chat or the project through which it reached the user. The lists and the pages of a kind still come from the
// kind's own service, which says none of them, so what they read is told the rest from the catalog, by its id.

/** What the catalog says of a resource that the kind's own service does not. */
export type Provenance = Pick<Resource, "createdIn" | "project" | "sharedThrough">;

/** A chat or a project a catalog's answer names, as the app names a resource: nothing, of a kind the app does not know. */
function namedRefOf(ref: CatalogResourceRef | undefined): NamedResourceRef | undefined {
  if (!ref || !Object.hasOwn(kindTable, ref.kind)) return undefined;
  return { kind: ref.kind as ResourceKind, id: ref.rid, name: ref.name };
}

/** The kinds the app knows, by the names the catalog gives them. */
const kindTable: Record<ResourceKind, true> = {
  workflow: true,
  dataset: true,
  model: true,
  "computing-unit": true,
  conversation: true,
  "external-resource": true,
  project: true,
  environment: true,
};

/** Whether the app knows a kind the catalog names. */
export function isAppKind(kind: string): kind is ResourceKind {
  return Object.hasOwn(kindTable, kind);
}

/** Where the catalog says a resource came from, and the project it is in. */
function provenanceIn({ createdIn, project, sharedThrough }: CatalogResource): Provenance {
  const made = namedRefOf(createdIn);
  const inProject = namedRefOf(project);
  const through = namedRefOf(sharedThrough);
  return {
    ...(made && { createdIn: made }),
    ...(inProject && { project: inProject }),
    ...(through && { sharedThrough: through }),
  };
}

/** A resource of a catalog's answer, as the app's own: the part every kind shares. */
export function fromCatalogResource(resource: CatalogResource & { kind: ResourceKind }): Resource {
  const { rid, kind, name, description, owner, isPublic, creationTime, accessLevel } = resource;
  return {
    kind,
    id: rid,
    name,
    description: description ?? "",
    owner: owner.name,
    isPublic,
    createdAt: Date.parse(creationTime),
    access: accessLevelOf(accessLevel),
    ...provenanceIn(resource),
    ...(owner.uid === systemUid && { builtin: true }),
  };
}

/** The uid of the system account, which owns what comes with Texera (SystemAccount.scala). */
const systemUid = 0;

/** The most resources the catalog answers at a time. */
const catalogPageSize = 200;

/** What the catalog says of a resource that someone else shared with the user. */
interface Shared {
  /** Its owner's name. */
  ownerName: string;
  /** The chat or the project through which it reached the user, if that is how it did. */
  through?: NamedResourceRef;
}

/**
 * What the catalog says of each resource of a kind that others own and the user may read, by the resource's id: its
 * owner's name, and the chat or the project it reached the user through, for one that was made in a chat, or is in a
 * project, that is shared with them.
 */
function sharedQuery(kind: ListedKind) {
  return queryOptions({
    queryKey: [...resourceListKey(kind), "shared"],
    queryFn: async ({ signal }) => {
      const shared = new Map<number, Shared>();
      let cursor: string | undefined;
      do {
        const { data } = await listResources({
          path: { kind: kindPath(kind) },
          query: { shared: true, limit: catalogPageSize, cursor },
          signal,
          throwOnError: true,
        });
        for (const resource of data.items) {
          const through = namedRefOf(resource.sharedThrough);
          shared.set(resource.rid, { ownerName: resource.owner.name, ...(through && { through }) });
        }
        // It reads no further than a page that brings nothing, whatever the catalog says of more.
        cursor = data.items.length > 0 ? data.nextCursor : undefined;
      } while (cursor !== undefined);
      return shared;
    },
  });
}

/**
 * The resources of a list, each of someone else's with its owner's name and the chat or the project it reached the
 * user through, where the catalog says them. The catalog is asked only about a list that holds something of someone
 * else's, and a list it cannot be asked about is shown as it is: who shared a resource and the way it came are
 * something more to say, never a reason not to list.
 */
async function withShared<T extends Resource>(client: QueryClient, kind: ListedKind, resources: T[]): Promise<T[]> {
  if (resources.every(isOwn)) return resources;
  const shared = await client.fetchQuery(sharedQuery(kind)).catch(() => undefined);
  if (!shared) return resources;
  return resources.map(resource => {
    const said = isOwn(resource) ? undefined : shared.get(resource.id);
    if (!said) return resource;
    const { ownerName, through } = said;
    return {
      ...resource,
      // A name that only repeats `owner` says nothing more.
      ...(ownerName !== resource.owner && { ownerName }),
      ...(through && { sharedThrough: through }),
    };
  });
}

/**
 * Where a resource came from, as the catalog says it: the chat that made it, the project it is in, and the chat or
 * the project through which it reached the user, with what the signed-in user may do with it. A kind's own service,
 * which a page of the kind reads, says none of the first three, and not every one says the last. Nothing, where the
 * catalog cannot say.
 */
export async function provenanceOf(resource: ResourceRef): Promise<Provenance & Partial<Pick<Resource, "access">>> {
  try {
    const { data } = await getResourceOfKind({
      path: { kind: kindPath(resource.kind), rid: resource.id },
      throwOnError: true,
    });
    return { ...provenanceIn(data), access: accessLevelOf(data.accessLevel) };
  } catch {
    return {};
  }
}

/** Gives a resource another name, in the catalog, for a kind whose name the catalog alone keeps, as a chat's. */
export async function renameResource(resource: ResourceRef, name: string): Promise<void> {
  await updateResource({
    path: { kind: kindPath(resource.kind), rid: resource.id },
    body: { name },
    throwOnError: true,
  });
}

/** The access a resource can be shared at. Its owner has more, and is never one of the people it is shared with. */
export type SharedAccess = Extract<AccessLevel, "view" | "edit">;

/** A person a resource is shared with. */
export interface SharedWith {
  /** Their id, which taking their access back names them by. */
  uid: number;
  /** Their email, or their name where the catalog says no email of them. */
  email: string;
  name: string;
  access: SharedAccess;
}

/** A resource the catalog names, of any kind it has: the app may have no pages for its kind, and names it all the same. */
export interface FollowedResource {
  kind: CatalogResourceRef["kind"];
  id: number;
  name: string;
}

/** Who may reach a resource of any kind: the one rule of the catalog, and what it gives. */
export interface ResourceAccess {
  /** Its owner, by their email, or by their name where the catalog says no email of them. */
  owner: string;
  /** Its owner's name. */
  ownerName: string;
  /** Whether anyone finds it in the list of its kind and may open it, signed in or not. */
  isPublic: boolean;
  /** Everyone it is shared with, except its owner. */
  people: SharedWith[];
  /**
   * For a chat: what it made. Whoever the chat is shared with has each of these too, at the chat's level, and loses
   * them when the chat is taken back. None for any other kind, which nothing follows.
   */
  follows?: FollowedResource[];
  /** For a resource made in a chat: that chat, whose people have the resource too. */
  through?: NamedResourceRef;
  /** For a resource in a project: that project, whose people reach the resource too. */
  project?: NamedResourceRef;
}

const sharedPrivileges = { view: "READ", edit: "WRITE" } as const satisfies Record<SharedAccess, Privilege>;

function fromAccessList({ owner, isPublic, entries, follows, through, project }: AccessList): ResourceAccess {
  const chat = namedRefOf(through);
  const inProject = namedRefOf(project);
  return {
    owner: owner.email ?? owner.name,
    ownerName: owner.name,
    isPublic,
    people: entries.map(({ user, privilege }) => ({
      uid: user.uid,
      email: user.email ?? user.name,
      name: user.name,
      access: privilege === "WRITE" ? "edit" : "view",
    })),
    ...(follows && { follows: follows.map(({ rid, kind, name }) => ({ kind, id: rid, name })) }),
    ...(chat && { through: chat }),
    ...(inProject && { project: inProject }),
  };
}

// Every kind is shared through the same routes of the catalog, /v1/{kind}/{rid}/access, by the one access rule.

/**
 * Who may reach a resource: its owner, whether it is public, everyone it is shared with, what follows it if it is a
 * chat, the chat it follows if it was made in one, and the project it is in, if it is in one.
 */
export function accessQuery(resource: ResourceRef) {
  const { kind, id } = resource;
  return queryOptions({
    queryKey: [...resourceKey(resource), "access"],
    queryFn: async ({ signal }): Promise<ResourceAccess> => {
      const { data } = await listAccess({ path: { kind: kindPath(kind), rid: id }, signal, throwOnError: true });
      return fromAccessList(data);
    },
  });
}

/**
 * Shares the resource with the account that has this email, or changes what they may do with it. The catalog knows a
 * person by their id, so the account is found by its email first: an email no account has is said to be one.
 */
export async function shareResource({ kind, id }: ResourceRef, email: string, access: SharedAccess): Promise<void> {
  const person = await findUser({ query: { email }, throwOnError: true }).catch((error: unknown) => {
    if (error instanceof ApiError && error.status === 404) {
      throw new ApiError(404, `No Texera account has the email ${email}.`, error.body);
    }
    throw error;
  });
  await grantAccess({
    path: { kind: kindPath(kind), rid: id, uid: person.data.uid },
    body: { privilege: sharedPrivileges[access] },
    throwOnError: true,
  });
}

/** Changes what a person the resource is shared with may do with it. */
export async function changeAccess({ kind, id }: ResourceRef, person: Pick<SharedWith, "uid">, access: SharedAccess) {
  await grantAccess({
    path: { kind: kindPath(kind), rid: id, uid: person.uid },
    body: { privilege: sharedPrivileges[access] },
    throwOnError: true,
  });
}

/** Stops sharing the resource with a person. */
export async function unshareResource({ kind, id }: ResourceRef, person: Pick<SharedWith, "uid">): Promise<void> {
  await revokeAccess({ path: { kind: kindPath(kind), rid: id, uid: person.uid }, throwOnError: true });
}

/** Makes a resource public, so that anyone finds it in the list of its kind, or private again. Only its owner may. */
export async function setPublic({ kind, id }: ResourceRef, makePublic: boolean): Promise<void> {
  await updateResource({ path: { kind: kindPath(kind), rid: id }, body: { isPublic: makePublic }, throwOnError: true });
}

/**
 * Puts a resource into a project, by the project's id, out of the one it was in, or with none takes it out of its
 * project. Only its owner may, and putting it in needs write access to the project: the project's people reach it
 * from then on, and no longer once it is out.
 */
export async function moveResource({ kind, id }: ResourceRef, project: number | null): Promise<void> {
  const path = { kind: kindPath(kind), rid: id };
  if (project === null) await removeFromProject({ path, throwOnError: true });
  else await moveToProject({ path, body: { project }, throwOnError: true });
}

/** A computing unit: where workflows are executed. */
export interface ComputingUnit extends Resource {
  kind: "computing-unit";
  /** As the unit reports it: "Running", "Pending", "Failed", "Terminating" or "Unknown". */
  status: string;
  /** A unit of the cluster, made for the user, or one that runs elsewhere, at an address. */
  type: "kubernetes" | "local";
  /** What the unit was made with, as the backend writes it, such as "2" CPUs and "4Gi". A local unit has none. */
  limits?: { cpu: string; memory: string; gpu: string };
  /** The nodes a unit of the cluster has beside its main node, if it has any. */
  workerNodes?: number;
}

/** A unit as the server sends it (DashboardWorkflowComputingUnit), with the fields the app reads. */
export interface ComputingUnitAnswer {
  computingUnit: { cuid: number; name: string; creationTime: number; type: string; resource: string };
  status: string;
  isOwner: boolean;
  accessPrivilege: Privilege;
  ownerName: string;
}

/**
 * All the computing units the user owns or that are shared with them, to pick one from. Their status changes, so
 * it is asked often.
 */
export function computingUnitListQuery() {
  return queryOptions({
    queryKey: [...resourceListKey("computing-unit"), "all"],
    queryFn: () => fetchComputingUnits(),
    staleTime: 5_000,
  });
}

/** The units the user reaches, or only those in one project, by its id. */
async function fetchComputingUnits(project?: number): Promise<ComputingUnit[]> {
  const query = project === undefined ? undefined : { project };
  return (await api<ComputingUnitAnswer[]>("/computing-unit", { query })).map(fromComputingUnitAnswer);
}

/** Ending a unit, which only its owner or an administrator may: it is what deleting it is. */
export const computingUnitDeletion: ResourceDeletion = {
  run: id => api(`/computing-unit/${id}/terminate`, { method: "DELETE", responseType: "void" }),
  consequence: "An execution on it stops, and the workflows executed on it need another unit.",
};

/** A unit of a server's answer, as a resource. */
export function fromComputingUnitAnswer({
  computingUnit,
  status,
  isOwner,
  accessPrivilege,
  ownerName,
}: ComputingUnitAnswer): ComputingUnit {
  const resource = JSON.parse(computingUnit.resource || "{}") as Record<string, string | number | undefined>;
  const { cpuLimit, memoryLimit, gpuLimit } = resource as Record<string, string>;
  // A local unit's limits are "NaN": the backend does not set them.
  const limited = computingUnit.type === "kubernetes" && cpuLimit && cpuLimit !== "NaN";
  const workerNodes = Number(resource.workerNodes ?? 0);
  return {
    kind: "computing-unit",
    id: computingUnit.cuid,
    name: computingUnit.name,
    description: "",
    owner: ownerName,
    createdAt: computingUnit.creationTime,
    access: toAccessLevel({ isOwner, privilege: accessPrivilege }),
    status,
    type: computingUnit.type === "kubernetes" ? "kubernetes" : "local",
    ...(limited && { limits: { cpu: cpuLimit, memory: memoryLimit, gpu: gpuLimit } }),
    ...(workerNodes > 0 && { workerNodes }),
  };
}
