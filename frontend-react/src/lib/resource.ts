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

// What every kind of resource has in common. Workflows, datasets, models, computing units, chats with the agent,
// external resources and Python environments are each owned by one user, shared with others at an access level, and
// listed, opened, shared and deleted in the same way. A feature's api.ts turns the backend's answer for its kind into this shape, so the
// shared components in components/resource/ never read a kind's own field names.

/**
 * The kinds of resources, named as the Texera API names them (api/). A chat with the agent is a "conversation", and
 * what Texera refers to that is kept elsewhere, such as a repository on GitHub, an "external-resource".
 */
export type ResourceKind =
  | "workflow"
  | "dataset"
  | "model"
  | "computing-unit"
  | "conversation"
  | "external-resource"
  | "project"
  | "environment";

/** A resource by its kind and id: all the backend needs to find it. One sequence numbers the ids of every kind. */
export interface ResourceRef {
  kind: ResourceKind;
  id: number;
}

/** A resource by its kind, its id and its name: enough to name it and to link to it. */
export interface NamedResourceRef extends ResourceRef {
  name: string;
}

/** What the signed-in user may do with a resource. Each level includes the ones before it. */
export const accessLevels = ["none", "view", "edit", "owner"] as const;
export type AccessLevel = (typeof accessLevels)[number];

/** How the app words each access level, wherever it shows one. */
export const accessLabels: Record<AccessLevel, string> = {
  none: "No access",
  view: "Can view",
  edit: "Can edit",
  owner: "Owner",
};

/** A resource of any kind, as the signed-in user sees it. */
export interface Resource extends ResourceRef {
  name: string;
  description: string;
  /**
   * Who owns it, as the backend names them: by name for a workflow, a chat or an external resource, by email for a
   * dataset or a model.
   */
  owner: string;
  /**
   * Its owner's name, where the backend says it beside an `owner` that is an email: of a dataset or a model of someone
   * else's that the catalog names in a list.
   */
  ownerName?: string;
  /** Whether anyone signed in may view it. Undefined where the backend does not say, as for a workflow in a list. */
  isPublic?: boolean;
  /** In epoch milliseconds. */
  createdAt: number;
  /** When it last changed, in epoch milliseconds, where the backend says: of a workflow. */
  changedAt?: number;
  /** What its files take, in bytes, where the backend says: of a dataset or a model. */
  size?: number;
  access: AccessLevel;
  /** The chat that made it, for a resource made in one. */
  createdIn?: NamedResourceRef;
  /** The project it is in, for a resource in one, where the backend says. */
  project?: NamedResourceRef;
  /**
   * The chat or the project through which the resource reached the user, when that is how it did: it was made in
   * that chat, or it is in that project, and the chat or the project is shared with them. Whoever takes the chat or
   * the project back takes the resource back with it.
   */
  sharedThrough?: NamedResourceRef;
  /**
   * Whether it comes with Texera, as the built-in environments do: the system account owns it, for which an
   * administrator acts, and every signed-in user may use it. So it is shared with no one and put in no project.
   */
  builtin?: boolean;
}

/** A saved state of a resource that can be opened again. */
export interface ResourceVersion {
  id: number;
  /** Its number among the resource's versions, counted from 1 in the order they were made: how a workflow names it. */
  vno: number;
  name: string;
  /** In epoch milliseconds. */
  createdAt: number;
}

/** How a resource of one kind is deleted: the one thing about deleting that differs between the kinds. */
export interface ResourceDeletion {
  /** The call that deletes the resource with this id. */
  run: (id: number) => Promise<void>;
  /** What goes with the resource, such as "Its versions and files are deleted too." */
  consequence?: string;
}

/** The access level the backend's three answers add up to: who owns it, what was granted, and whether it is public. */
export function toAccessLevel(answer: {
  isOwner: boolean;
  privilege: "NONE" | "READ" | "WRITE";
  isPublic?: boolean;
}): AccessLevel {
  if (answer.isOwner) return "owner";
  if (answer.privilege === "WRITE") return "edit";
  if (answer.privilege === "READ" || answer.isPublic) return "view";
  return "none";
}

/** The access levels as the Texera API names them (api/), each as the app's own level. */
const apiLevels = { NONE: "none", READ: "view", WRITE: "edit", OWN: "owner" } as const satisfies Record<
  string,
  AccessLevel
>;

/** The app's access level for the level the Texera API says the user has on a resource. */
export function accessLevelOf(level: keyof typeof apiLevels): AccessLevel {
  return apiLevels[level];
}

/**
 * What a user can do with a resource, and the least access level each takes. The backend enforces the same: whether
 * a resource is public is its owner's alone to say, as deleting it is.
 */
const requiredAccess = {
  view: "view",
  edit: "edit",
  share: "edit",
  publish: "owner",
  delete: "owner",
  // Putting it into a project, or taking it out, which shares it with the project's people or stops sharing it.
  move: "owner",
} as const satisfies Record<string, AccessLevel>;

export type ResourceAction = keyof typeof requiredAccess;

/** Whether the signed-in user may do this with the resource. Every button that acts on a resource asks here. */
export function can(resource: Pick<Resource, "access">, action: ResourceAction): boolean {
  return accessLevels.indexOf(resource.access) >= accessLevels.indexOf(requiredAccess[action]);
}

/**
 * The headers of a request that makes a resource, naming the project it goes into: every service that makes resources
 * reads the header. Nothing, for a resource that goes into no project.
 */
export function inProject(project: number | undefined): Record<string, string> {
  return project === undefined ? {} : { "Texera-Project": String(project) };
}

/** Whether the resource is the signed-in user's own, and not one that reached them from someone else. */
export function isOwn(resource: Pick<Resource, "access">): boolean {
  return accessLevels.indexOf(resource.access) >= accessLevels.indexOf("owner");
}
