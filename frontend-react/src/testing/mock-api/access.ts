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

// The one rule for what a user may do with a resource of any kind (ResourceAccess.scala), and the rows it reads. Every
// handler of the fake backend asks here, the old endpoints of each kind and the unified ones alike, so that sharing a
// chat shares what the chat made everywhere at once, and sharing a project what is in it.

import { HttpResponse } from "msw/http";
import type { MockDb } from "./index";

/** What a person may do with a resource they are given: view it, or also change it (PrivilegeEnum). */
export type MockPrivilege = "READ" | "WRITE";

/** What a user may do with a resource, each level including the ones before it (AccessLevel.scala). */
export type MockLevel = "NONE" | "READ" | "WRITE" | "OWN";

const ranks: Record<MockLevel, number> = { NONE: 0, READ: 1, WRITE: 2, OWN: 3 };

/** Whether a level allows what another does. */
export const atLeast = (level: MockLevel, needs: MockLevel) => ranks[level] >= ranks[needs];

/**
 * A resource of any kind as the access rule sees it, like a row of the resource table with its access list: who owns
 * it, whether it is public, who it is shared with, the conversation that made it, and the project it is in.
 */
export interface MockResource {
  /** Its kind, as a resource says it, such as "dataset". A chat with the agent is a "conversation". */
  type: string;
  /** Its rid. One sequence numbers the resources of every kind, so a wid, a did and a chat's id never collide. */
  id: number;
  ownerUid: number;
  /** Anyone signed in may view a public resource. */
  isPublic: boolean;
  /** The people it is shared with and what each may do, like the rows of resource_access. Never the owner. */
  grants: { uid: number; privilege: MockPrivilege }[];
  /** The conversation or the session it was made in, by its rid, for a resource made in one. */
  createdIn?: number;
  /** The project it is in, by its rid, for a resource in one. */
  project?: number;
}

/** The id of the next resource, whatever its kind: the one sequence of rids. */
export function nextRid(db: MockDb): number {
  return Math.max(0, ...db.resources.map(resource => resource.id)) + 1;
}

/** The uid of the system account, which owns what comes with Texera, and for which an administrator acts. */
const systemUid = 0;

/**
 * What the resource alone gives a user: its owner owns it, and so does an administrator what the system account owns,
 * its access list gives what it says, and anyone reads a public one (ResourceAccess.rank, systemRank).
 */
function directLevel(db: MockDb, resource: MockResource, uid: number): MockLevel {
  if (resource.ownerUid === uid) return "OWN";
  if (resource.ownerUid === systemUid && db.users.some(user => user.uid === uid && user.role === "ADMIN")) return "OWN";
  return resource.grants.find(grant => grant.uid === uid)?.privilege ?? (resource.isPublic ? "READ" : "NONE");
}

/** The conversation or the session a resource was made in, while it is there (ResourceAccess.Containers). */
function madeIn(db: MockDb, resource: MockResource): MockResource | undefined {
  if (resource.createdIn === undefined) return undefined;
  return db.resources.find(
    each => (each.type === "conversation" || each.type === "session") && each.id === resource.createdIn
  );
}

/** The project a resource is in, while that project is there. */
function inProject(db: MockDb, resource: MockResource): MockResource | undefined {
  if (resource.project === undefined) return undefined;
  return db.resources.find(each => each.type === "project" && each.id === resource.project);
}

/** What a level gives through a conversation or a project: at most WRITE, as only the owner owns a resource. */
const upToWrite = (level: MockLevel): MockLevel => (atLeast(level, "WRITE") ? "WRITE" : level);

/**
 * A user's level on a resource: the highest of what the resource itself gives them, what they have on the conversation
 * or the session it was made in, and what they have on the project it is in, each of the last two up to WRITE.
 * `through` is that conversation's, session's or project's rid, when the level comes through one; the conversation or
 * the session, where both give as much (ResourceAccess.standingIn).
 */
export function standingOf(db: MockDb, resource: MockResource, uid: number): { level: MockLevel; through?: number } {
  const direct = directLevel(db, resource, uid);
  // One step: what the conversation or the session was made in gives nothing here.
  const chat = madeIn(db, resource);
  const onChat = chat ? upToWrite(directLevel(db, chat, uid)) : "NONE";
  const project = inProject(db, resource);
  const onProject = project ? upToWrite(directLevel(db, project, uid)) : "NONE";
  if (chat && ranks[onChat] > ranks[direct] && ranks[onChat] >= ranks[onProject])
    return { level: onChat, through: chat.id };
  if (project && ranks[onProject] > ranks[direct]) return { level: onProject, through: project.id };
  return { level: direct };
}

/**
 * Whether the resource has reached the user: it is theirs, it is shared with them, or it was made in a conversation,
 * or is in a project, that is theirs or shared with them. Being public alone is not reaching them
 * (ResourceAccess.reachable).
 */
export function reaches(db: MockDb, resource: MockResource, uid: number): boolean {
  const mine = (each: MockResource) => each.ownerUid === uid || each.grants.some(grant => grant.uid === uid);
  const chat = madeIn(db, resource);
  const project = inProject(db, resource);
  return mine(resource) || (chat !== undefined && mine(chat)) || (project !== undefined && mine(project));
}

/** The header of a request that makes a resource, naming the project it goes into (Resources.ProjectHeader). */
export const projectHeader = "Texera-Project";

/** The project a request's header names, by its rid, or undefined where it names none. */
export function projectNamed(request: Request): number | undefined {
  const named = request.headers.get(projectHeader);
  return named === null || named.trim() === "" ? undefined : Number(named);
}

/**
 * The project a resource of `kind` goes into when `uid` makes it or moves it: the one asked for, else the one of the
 * conversation it is made in, else none. The user must be able to write in it, and a project goes into none. Its rid,
 * or undefined for none, or the refusal, as a status and a message (Resources.projectFor).
 */
export function projectFor(
  db: MockDb,
  uid: number,
  kind: string,
  asked: number | undefined,
  createdIn?: number
): number | undefined | { status: number; message: string } {
  const pid =
    asked ?? (createdIn === undefined ? undefined : db.resources.find(each => each.id === createdIn)?.project);
  if (pid === undefined) return undefined;
  if (kind === "project") return { status: 400, message: "A project is not put in a project." };
  const project = Number.isInteger(pid) ? db.resources.find(each => each.id === pid) : undefined;
  const level = project ? standingOf(db, project, uid).level : "NONE";
  if (!project || !atLeast(level, "READ")) return { status: 404, message: `No resource ${pid}.` };
  if (!atLeast(level, "WRITE")) {
    const name = db.projects.find(each => each.rid === pid)?.name;
    const what = name === undefined ? `resource ${pid}` : `project "${name}"`;
    return { status: 403, message: `You need edit access to ${what}.` };
  }
  if (project.type !== "project") return { status: 400, message: `Resource ${pid} is not a project.` };
  return pid;
}

/**
 * What a user may do with a resource, as each kind's own endpoints say it: READ, WRITE, which its owner has too, or
 * NONE for one they reach only because it is public.
 */
export function privilegeOf(db: MockDb, resource: MockResource, uid: number): MockPrivilege | "NONE" {
  const { level } = standingOf(db, { ...resource, isPublic: false }, uid);
  return level === "OWN" ? "WRITE" : level;
}

/**
 * The project a request to a kind's own service makes a resource in, as projectFor finds it from the request's header,
 * or the service's refusal, as Dropwizard writes it.
 */
export function projectOfRequest(
  db: MockDb,
  request: Request,
  uid: number,
  kind: string
): number | undefined | Response {
  const checked = projectFor(db, uid, kind, projectNamed(request));
  return typeof checked === "object" ? errorResponse(checked.status, checked.message) : checked;
}

/** An error as Dropwizard writes it. */
export function errorResponse(status: number, message: string) {
  return HttpResponse.json({ code: status, message }, { status });
}
