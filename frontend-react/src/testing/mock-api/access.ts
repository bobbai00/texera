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
// chat shares what the chat made everywhere at once.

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
 * it, whether it is public, who it is shared with, and the conversation that made it.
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
  /** The conversation that made it, by its rid, for a resource made in one. */
  createdIn?: number;
}

/** The id of the next resource, whatever its kind: the one sequence of rids. */
export function nextRid(db: MockDb): number {
  return Math.max(0, ...db.resources.map(resource => resource.id)) + 1;
}

/** What the resource alone gives a user: its owner owns it, its access list gives what it says, and anyone reads a public one. */
function directLevel(resource: MockResource, uid: number): MockLevel {
  if (resource.ownerUid === uid) return "OWN";
  return resource.grants.find(grant => grant.uid === uid)?.privilege ?? (resource.isPublic ? "READ" : "NONE");
}

/** The conversation a resource was made in, while that conversation is there. */
function madeIn(db: MockDb, resource: MockResource): MockResource | undefined {
  if (resource.createdIn === undefined) return undefined;
  return db.resources.find(each => each.type === "conversation" && each.id === resource.createdIn);
}

/**
 * A user's level on a resource: the highest of what the resource itself gives them and what they have on the
 * conversation it was made in, up to WRITE. `through` is that conversation's rid, when the level comes through it
 * (ResourceAccess.standingIn).
 */
export function standingOf(db: MockDb, resource: MockResource, uid: number): { level: MockLevel; through?: number } {
  const direct = directLevel(resource, uid);
  const chat = madeIn(db, resource);
  const onChat = chat ? directLevel(chat, uid) : "NONE";
  const through: MockLevel = atLeast(onChat, "WRITE") ? "WRITE" : onChat;
  return chat && ranks[through] > ranks[direct] ? { level: through, through: chat.id } : { level: direct };
}

/**
 * Whether a list of the user's own holds the resource: it is theirs, it is shared with them, or it was made in a
 * conversation that is theirs or shared with them. Being public alone lists it nowhere but the hub
 * (ResourceAccess.reachable).
 */
export function reaches(db: MockDb, resource: MockResource, uid: number): boolean {
  const mine = (each: MockResource) => each.ownerUid === uid || each.grants.some(grant => grant.uid === uid);
  const chat = madeIn(db, resource);
  return mine(resource) || (chat !== undefined && mine(chat));
}

/**
 * What a user may do with a resource, as each kind's own endpoints say it: READ, WRITE, which its owner has too, or
 * NONE for one they reach only because it is public.
 */
export function privilegeOf(db: MockDb, resource: MockResource, uid: number): MockPrivilege | "NONE" {
  const { level } = standingOf(db, { ...resource, isPublic: false }, uid);
  return level === "OWN" ? "WRITE" : level;
}

/** An error as Dropwizard writes it. */
export function errorResponse(status: number, message: string) {
  return HttpResponse.json({ code: status, message }, { status });
}
