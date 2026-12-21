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

// The Resource Catalog Service (resource-catalog-service/, whose contract is api/): what every kind of resource
// shares, under /api/v1. It lists the resources a user reaches, says and changes who each is shared with and the
// project each is in, and keeps the chats with the agent, which are resources of the kind "conversation", the
// projects, the external resources, with their files (./external-resource), and the Python environments, with their
// versions and builds (./environment). Its answers and refusals are written from the service's code
// (ResourcesResource, AccessResource, ConversationsResource, ProjectsResource, EnvironmentsResource, Environments,
// UsersResource, ErrorMapper) and contract, and who may do what is the one rule of ./access.

import { http, HttpResponse } from "msw/http";
import { KINDS } from "@/components/resource/gen/kinds.gen";
import type { TestUser } from "../fixtures";
import {
  atLeast,
  type MockLevel,
  type MockResource,
  nextRid,
  projectFor,
  projectNamed,
  reaches,
  standingOf,
} from "./access";
import { signedInUser } from "./auth";
import {
  addEnvironment,
  addVersion,
  canonicalLines,
  defaultOf,
  type MockEnvironment,
  type MockEnvironmentVersion,
  newestOf,
  systemUid,
  versionOf,
} from "./environment";
import { sizeOf } from "./external-resource";
import type { MockDb } from "./index";
import { addSession, documents } from "./workflow";

/** What a chat with the agent adds to its resource (the conversation table). Who owns it and who it is shared with are in db.resources. */
export interface MockConversation {
  /** Its rid. */
  cid: number;
  name: string;
  description: string | null;
  /** The model that answers in it. */
  modelType: string;
  /** The workflow it is about, once it has one. */
  wid?: number;
  /** In epoch milliseconds. */
  creationTime: number;
  /** When its last message was appended. None while it holds no message. */
  lastMessageTime?: number;
  messageCount: number;
}

/** What a new chat is called until its first message names it (Conversations.Untitled). */
export const untitled = "New chat";

/** A chat as a test describes it. Only its owner is needed. */
export interface ConversationSeed {
  ownerUid: number;
  name?: string;
  modelType: string;
  workflowId?: number;
  grants?: MockResource["grants"];
  /** The project it is in, by its rid, which what it makes goes into too. */
  project?: number;
  /** The session it was started in, by its rid, which it is made in. */
  createdIn?: number;
  creationTime?: number;
}

/** Adds a conversation, as if its owner had started it, and returns it. */
export function addConversation(db: MockDb, seed: ConversationSeed): MockConversation {
  const conversation: MockConversation = {
    cid: nextRid(db),
    name: seed.name ?? untitled,
    description: null,
    modelType: seed.modelType,
    ...(seed.workflowId !== undefined && { wid: seed.workflowId }),
    creationTime: seed.creationTime ?? Date.now(),
    messageCount: 0,
  };
  db.conversations.push(conversation);
  db.resources.push({
    type: "conversation",
    id: conversation.cid,
    ownerUid: seed.ownerUid,
    isPublic: false,
    grants: seed.grants ?? [],
    ...(seed.project !== undefined && { project: seed.project }),
    ...(seed.createdIn !== undefined && { createdIn: seed.createdIn }),
  });
  return conversation;
}

/** What the catalog keeps of a project: a resource and nothing more, so its name, its description and its date. */
export interface MockProject {
  /** Its rid. */
  rid: number;
  name: string;
  description: string | null;
  /** In epoch milliseconds. */
  creationTime: number;
}

/** A project as a test describes it. Only its name is needed; its owner is the admin. */
export interface ProjectSeed {
  name: string;
  description?: string;
  ownerUid?: number;
  grants?: MockResource["grants"];
  creationTime?: number;
}

/** Adds a project, as if its owner had made it, and returns it. A project is never public. */
export function addProject(db: MockDb, seed: ProjectSeed): MockProject {
  const project: MockProject = {
    rid: nextRid(db),
    name: seed.name,
    description: seed.description ?? null,
    creationTime: seed.creationTime ?? Date.UTC(2026, 10, 12, 12),
  };
  db.projects.push(project);
  db.resources.push({
    type: "project",
    id: project.rid,
    ownerUid: seed.ownerUid ?? db.users.find(user => user.role === "ADMIN")!.uid,
    isPublic: false,
    grants: seed.grants ?? [],
  });
  return project;
}

/** Puts a resource into a project, or with undefined out of any, as its owner does through the catalog. */
export function putInProject(db: MockDb, rid: number, project: number | undefined): void {
  const resource = db.resources.find(each => each.id === rid);
  if (!resource) throw new Error(`No resource ${rid} to put in a project.`);
  if (project === undefined) delete resource.project;
  else resource.project = project;
}

/**
 * Records that a message was appended to a conversation, as the Agent Service does for each one. The first message a
 * person sends names a chat nobody has named: the start of its text, cut at a word (Conversations.nameFrom).
 */
export function appendMessage(db: MockDb, cid: number, text: string, at = Date.now()): void {
  const conversation = db.conversations.find(each => each.cid === cid);
  if (!conversation) return;
  const words = text.trim().replace(/\s+/g, " ");
  if (conversation.messageCount === 0 && conversation.name === untitled && words !== "") {
    const cut = words.slice(0, nameLength);
    const atWord = cut.lastIndexOf(" ");
    conversation.name = words.length <= nameLength ? words : `${atWord > nameLength / 2 ? cut.slice(0, atWord) : cut}…`;
  }
  conversation.messageCount += 1;
  conversation.lastMessageTime = at;
}

/** How much of a first message becomes the chat's name. */
const nameLength = 60;
const maxNameLength = 256;
const defaultPage = 50;
const maxPage = 200;

/** The words the service has for each status (ErrorMapper.codeOf). */
const codes: Record<number, string> = {
  400: "bad_request",
  401: "unauthorized",
  403: "forbidden",
  404: "not_found",
  405: "not_allowed",
};

/** A refusal in the contract's shape: a word for code to read, and a message for a person. */
function refusal(status: number, message: string) {
  return HttpResponse.json({ code: codes[status] ?? "refused", message }, { status });
}

/** A kind as a sentence names it: "computing unit" for "computing-unit" (ResourceAccess.kindWord). */
const kindWord = (kind: string) => kind.replace(/-/g, " ");

/** What a refusal calls the level an operation needs (ResourceAccess.wordFor). */
const levelWord = (level: MockLevel) => (level === "OWN" ? "to own" : level === "WRITE" ? "edit" : "view");

const iso = (time: number) => new Date(time).toISOString();

export function catalogHandlers(db: MockDb) {
  /** The part of a resource every kind shares, which its kind's own record holds here: its name and when it was made. */
  function sharedOf(resource: MockResource): { name: string; description?: string | null; creationTime: number } {
    const { type, id } = resource;
    const record =
      // A session's name is its draft's, as both are the one resource row (Workflows.joined).
      type === "workflow" || type === "session"
        ? db.workflows.find(each => each.wid === id)
        : type === "dataset"
          ? db.datasets.find(each => each.did === id)
          : type === "model"
            ? db.models.find(each => each.mid === id)
            : type === "computing-unit"
              ? db.computingUnits.find(each => each.cuid === id)
              : type === "external-resource"
                ? db.externalResources.find(each => each.rid === id)
                : type === "project"
                  ? db.projects.find(each => each.rid === id)
                  : type === "environment"
                    ? db.environments.find(each => each.rid === id)
                    : db.conversations.find(each => each.cid === id);
    // A test may put a resource among the records with nothing of its kind behind it.
    return record ?? { name: `${kindWord(type)} ${id}`, creationTime: 0 };
  }

  function userRef(uid: number) {
    // The system account, which owns what comes with Texera, signs in as no one.
    if (uid === systemUid) return { uid, name: "Texera" };
    const user = db.users.find(each => each.uid === uid);
    return user ? { uid, name: user.name, email: user.email } : { uid, name: "Former user" };
  }

  const resourceRef = (resource: MockResource) => ({
    rid: resource.id,
    kind: resource.type,
    name: sharedOf(resource).name,
  });

  const conversationOf = (rid: number | undefined) =>
    rid === undefined ? undefined : db.resources.find(each => each.type === "conversation" && each.id === rid);

  const projectOf = (rid: number | undefined) =>
    rid === undefined ? undefined : db.resources.find(each => each.type === "project" && each.id === rid);

  /** The refusal ./access answers with, if it refused, in the contract's shape. */
  const asRefusal = (checked: number | undefined | { status: number; message: string }) =>
    typeof checked === "object" ? refusal(checked.status, checked.message) : undefined;

  /** A resource as the contract answers it to a user (Views.fill). */
  function view(resource: MockResource, uid: number) {
    const { name, description, creationTime } = sharedOf(resource);
    const { level, through } = standingOf(db, resource, uid);
    const createdIn = conversationOf(resource.createdIn);
    const project = projectOf(resource.project);
    // The conversation or the project through which the user has it.
    const sharedThrough = conversationOf(through) ?? projectOf(through);
    return {
      rid: resource.id,
      kind: resource.type,
      name,
      ...(description && { description }),
      creationTime: iso(creationTime),
      createdBy: userRef(resource.ownerUid),
      owner: userRef(resource.ownerUid),
      isPublic: resource.isPublic,
      ...(createdIn && { createdIn: resourceRef(createdIn) }),
      ...(project && { project: resourceRef(project) }),
      accessLevel: level,
      ...(sharedThrough && { sharedThrough: resourceRef(sharedThrough) }),
    };
  }

  /** A conversation as the contract answers it: a resource, with what a chat adds to one. */
  function conversationView(resource: MockResource, uid: number) {
    const conversation = db.conversations.find(each => each.cid === resource.id)!;
    const workflow = db.resources.find(each => documents.has(each.type) && each.id === conversation.wid);
    return {
      ...view(resource, uid),
      modelType: conversation.modelType,
      ...(workflow && { workflow: resourceRef(workflow) }),
      ...(conversation.lastMessageTime !== undefined && { lastMessageTime: iso(conversation.lastMessageTime) }),
      messageCount: conversation.messageCount,
    };
  }

  /** An external resource as the contract answers it: a resource, with where it is kept and at what. */
  function externalView(resource: MockResource, uid: number) {
    const { provider, url, revision, ref, files } = db.externalResources.find(each => each.rid === resource.id)!;
    return {
      ...view(resource, uid),
      provider,
      url,
      revision,
      ...(ref !== undefined && { ref }),
      fileCount: Object.keys(files).length,
    };
  }

  /** A version of an environment as the contract answers it, with its builds (EnvironmentViews.versions). */
  function versionView(environment: MockEnvironment, version: MockEnvironmentVersion) {
    const base = version.base && db.environments.find(each => each.rid === version.base!.rid);
    return {
      rid: environment.rid,
      vno: version.vno,
      creationTime: iso(version.creationTime),
      ...(version.creatorUid !== undefined && { createdBy: userRef(version.creatorUid) }),
      ...(version.base &&
        base && {
          base: {
            rid: base.rid,
            name: base.name,
            vno: version.base.vno,
            ...(base.builtinKey !== undefined && { builtinKey: base.builtinKey }),
          },
        }),
      python: version.python,
      requirements: version.requirements,
      gpu: version.gpu,
      builds: version.builds.map(({ createdAt, finishedAt, ...build }) => ({
        ...build,
        createdAt: iso(createdAt),
        ...(finishedAt !== undefined && { finishedAt: iso(finishedAt) }),
      })),
    };
  }

  /** An environment as the contract answers it: a resource, with the key of a built-in one and its newest version. */
  function environmentView(resource: MockResource, uid: number) {
    const environment = db.environments.find(each => each.rid === resource.id)!;
    return {
      ...view(resource, uid),
      ...(environment.builtinKey !== undefined && { builtinKey: environment.builtinKey }),
      latest: versionView(environment, newestOf(environment)),
    };
  }

  /**
   * The version a new environment or version is based on: the one asked for, of an environment the user may read, at
   * its newest version unless a number is given; otherwise the service's refusal (Environments.baseVersion).
   */
  function baseFor(user: TestUser, asked: { rid: number; vno?: number }) {
    const resource = db.resources.find(each => each.id === asked.rid && each.type === "environment");
    const environment = db.environments.find(each => each.rid === asked.rid);
    if (!resource || !environment || !atLeast(standingOf(db, resource, user.uid).level, "READ")) {
      return refusal(404, `No environment ${asked.rid}.`);
    }
    const version = asked.vno === undefined ? newestOf(environment) : versionOf(db, asked.rid, asked.vno);
    if (!version) {
      return refusal(404, `The environment "${environment.name}" has no version${asked.vno ? ` ${asked.vno}` : ""}.`);
    }
    return { environment, version };
  }

  /**
   * The resource a path names and its user, when the user has the level the operation needs on it; otherwise the
   * service's refusal. A resource the user may not even read is not found, as one there is not, and a rid of another
   * kind than the path's is not found either (ResourceAccess.require, PermissionFilter).
   */
  function required(request: Request, params: { rid: string; kind?: string }, needs: MockLevel) {
    const user = signedInUser(db, request);
    if (user instanceof Response) return user;
    const kind = params.kind === undefined ? undefined : KINDS.find(each => each.plural === params.kind)?.kind;
    if (params.kind !== undefined && kind === undefined) {
      return refusal(404, `There is no kind of resource called ${params.kind}.`);
    }
    if (!/^\d+$/.test(params.rid)) return refusal(404, "No such resource.");
    const rid = Number(params.rid);
    const resource = db.resources.find(each => each.id === rid);
    const level = resource ? standingOf(db, resource, user.uid).level : "NONE";
    if (!resource || !atLeast(level, "READ")) return refusal(404, `No resource ${rid}.`);
    if (!atLeast(level, needs)) {
      return refusal(
        403,
        `You need ${levelWord(needs)} access to the ${kindWord(resource.type)} ${sharedOf(resource).name}.`
      );
    }
    if (kind !== undefined && kind !== resource.type) return refusal(404, `No ${kindWord(kind)} ${rid}.`);
    return { user, resource, level };
  }

  /** One page of a list: by default fifty, at most two hundred, from where the cursor says (Catalog.pageSize, Views.nextCursor). */
  function page<T>(items: T[], query: URLSearchParams) {
    const asked = Number(query.get("limit") ?? 0);
    const limit = asked > 0 ? Math.min(asked, maxPage) : defaultPage;
    const offset = Math.max(0, Number.parseInt(query.get("cursor") ?? "0", 10) || 0);
    const shown = items.slice(offset, offset + limit);
    return { items: shown, ...(shown.length >= limit && { nextCursor: String(offset + shown.length) }) };
  }

  /**
   * The resources a user reaches that match, newest first (Catalog.search), and, with `withPublic`, the public ones
   * too, unless only what others shared is asked for, as the environments are listed.
   */
  function search(user: TestUser, query: URLSearchParams, kind: string | undefined, withPublic = false) {
    const words = (query.get("q") ?? "").trim().toLowerCase();
    const shared = query.get("shared") === "true";
    const createdIn = query.get("createdIn");
    const project = query.get("project");
    return db.resources
      .filter(resource => {
        const { name, description } = sharedOf(resource);
        return (
          (reaches(db, resource, user.uid) || (withPublic && resource.isPublic && !shared)) &&
          (kind === undefined || resource.type === kind) &&
          (words === "" || `${name} ${description ?? ""}`.toLowerCase().includes(words)) &&
          (!shared || resource.ownerUid !== user.uid) &&
          (createdIn === null || resource.createdIn === Number(createdIn)) &&
          (project === null || resource.project === Number(project))
        );
      })
      .sort((a, b) => sharedOf(b).creationTime - sharedOf(a).creationTime || b.id - a.id);
  }

  /** The name a request gives a resource, trimmed, or the service's refusal of it (Resources.named). */
  function named(name: string): string | Response {
    const trimmed = name.trim();
    if (trimmed === "") return refusal(400, "A resource needs a name.");
    if (trimmed.length > maxNameLength) return refusal(400, `A name is at most ${maxNameLength} characters.`);
    return trimmed;
  }

  /**
   * Changes the shared fields a request gives, a writer's to do, and the public flag, its owner's alone
   * (ResourcesResource.update). It answers with a refusal where there is one.
   */
  function update(
    resource: MockResource,
    level: MockLevel,
    changes: { name?: string; description?: string; isPublic?: boolean }
  ): Response | undefined {
    if (changes.isPublic !== undefined && !atLeast(level, "OWN")) {
      return refusal(403, `You need to own access to the ${kindWord(resource.type)} ${sharedOf(resource).name}.`);
    }
    const shared = sharedOf(resource);
    if (changes.name !== undefined) {
      const name = named(changes.name);
      if (name instanceof Response) return name;
      shared.name = name;
    }
    // An empty description is no description.
    if (changes.description !== undefined) shared.description = changes.description.trim() || null;
    if (changes.isPublic !== undefined) resource.isPublic = changes.isPublic;
    return undefined;
  }

  /**
   * A workflow that a conversation is to be about, which its user must be able to read, or, as it is started, a session
   * it is started in, which they must be able to write in (Conversations.requireWorkflow, Resources.madeIn).
   */
  function workflowFor(user: TestUser, wid: number, orSession = false): Response | undefined {
    const workflow = db.resources.find(each => each.id === wid);
    const level = workflow ? standingOf(db, workflow, user.uid).level : "NONE";
    if (!workflow || !atLeast(level, "READ")) return refusal(404, `No resource ${wid}.`);
    if (orSession && workflow.type === "session") {
      return atLeast(level, "WRITE") ? undefined : refusal(403, `You need edit access to resource ${wid}.`);
    }
    if (workflow.type === "workflow") return undefined;
    return refusal(400, `Resource ${wid} is not a workflow${orSession ? " or a session" : ""}.`);
  }

  return [
    // GET /v1/users?email= -> the user who has exactly this email, whatever its case.
    http.get("/api/v1/users", ({ request }) => {
      const user = signedInUser(db, request);
      if (user instanceof Response) return user;
      const email = (new URL(request.url).searchParams.get("email") ?? "").trim();
      if (email === "") return refusal(400, "Give the email of the account to find.");
      const found = db.users.find(each => each.email.toLowerCase() === email.toLowerCase());
      return found ? HttpResponse.json(userRef(found.uid)) : refusal(404, `No account has the email ${email}.`);
    }),

    // GET /v1/resources?kind=&q=&shared=&createdIn=&limit=&cursor= -> what the user reaches, across kinds.
    http.get("/api/v1/resources", ({ request }) => {
      const user = signedInUser(db, request);
      if (user instanceof Response) return user;
      const query = new URL(request.url).searchParams;
      const found = search(user, query, query.get("kind") ?? undefined);
      return HttpResponse.json(
        page(
          found.map(resource => view(resource, user.uid)),
          query
        )
      );
    }),

    // GET /v1/resources/{rid} -> one resource, by its rid alone.
    http.get<{ rid: string }>("/api/v1/resources/:rid", ({ request, params }) => {
      const found = required(request, params, "READ");
      if (found instanceof Response) return found;
      return HttpResponse.json(view(found.resource, found.user.uid));
    }),

    // GET /v1/conversations?workflow=&limit=&cursor= -> the user's own chats and those shared with them, the one
    // written in last first.
    http.get("/api/v1/conversations", ({ request }) => {
      const user = signedInUser(db, request);
      if (user instanceof Response) return user;
      const query = new URL(request.url).searchParams;
      const workflow = query.get("workflow");
      const project = query.get("project");
      const lastWritten = (resource: MockResource) => {
        const { lastMessageTime, creationTime } = db.conversations.find(each => each.cid === resource.id)!;
        return lastMessageTime ?? creationTime;
      };
      const found = db.resources
        .filter(resource => resource.type === "conversation" && reaches(db, resource, user.uid))
        .filter(
          resource =>
            workflow === null || db.conversations.find(each => each.cid === resource.id)?.wid === Number(workflow)
        )
        .filter(resource => project === null || resource.project === Number(project))
        .sort((a, b) => lastWritten(b) - lastWritten(a) || b.id - a.id);
      return HttpResponse.json(
        page(
          found.map(resource => conversationView(resource, user.uid)),
          query
        )
      );
    }),

    // POST /v1/conversations {modelType, workflow?, name?} -> the conversation, which is the caller's, in the project
    // the Texera-Project header names, if it names one.
    http.post("/api/v1/conversations", async ({ request }) => {
      const user = signedInUser(db, request);
      if (user instanceof Response) return user;
      const asked = (await request.json()) as { modelType?: string; workflow?: number; name?: string };
      const project = projectFor(db, user.uid, "conversation", projectNamed(request));
      const notInProject = asRefusal(project);
      if (notInProject) return notInProject;
      if (!asked.modelType?.trim()) return refusal(400, "A conversation needs the model it talks to.");
      if (asked.workflow !== undefined) {
        const refused = workflowFor(user, asked.workflow, true);
        if (refused) return refused;
      }
      // A chat started in a session is made in it, and goes into its project unless the header names another.
      const session = db.resources.find(each => each.type === "session" && each.id === asked.workflow);
      const inProject = typeof project === "number" ? project : session?.project;
      const conversation = addConversation(db, {
        ownerUid: user.uid,
        name: asked.name?.trim() || undefined,
        modelType: asked.modelType.trim(),
        workflowId: asked.workflow,
        ...(session && { createdIn: session.id }),
        ...(inProject !== undefined && { project: inProject }),
      });
      return HttpResponse.json(conversationView(conversationOf(conversation.cid)!, user.uid));
    }),

    // GET /v1/conversations/{rid}/resources -> {created, read}: what the chat made, and what it read. The fake
    // Agent Service records no reads.
    http.get<{ rid: string }>("/api/v1/conversations/:rid/resources", ({ request, params }) => {
      const found = required(request, { ...params, kind: "conversations" }, "READ");
      if (found instanceof Response) return found;
      const created = db.resources
        .filter(resource => resource.createdIn === found.resource.id && reaches(db, resource, found.user.uid))
        .map(resource => view(resource, found.user.uid));
      return HttpResponse.json({ created, read: [] });
    }),

    http.get<{ rid: string }>("/api/v1/conversations/:rid", ({ request, params }) => {
      const found = required(request, { ...params, kind: "conversations" }, "READ");
      if (found instanceof Response) return found;
      return HttpResponse.json(conversationView(found.resource, found.user.uid));
    }),

    // PATCH /v1/conversations/{rid} {name?, description?, isPublic?, workflow?}: a writer's to do.
    http.patch<{ rid: string }>("/api/v1/conversations/:rid", async ({ request, params }) => {
      const found = required(request, { ...params, kind: "conversations" }, "WRITE");
      if (found instanceof Response) return found;
      const changes = (await request.json()) as {
        name?: string;
        description?: string;
        isPublic?: boolean;
        workflow?: number;
      };
      const refused =
        update(found.resource, found.level, changes) ??
        (changes.workflow === undefined ? undefined : workflowFor(found.user, changes.workflow));
      if (refused) return refused;
      if (changes.workflow !== undefined) {
        db.conversations.find(each => each.cid === found.resource.id)!.wid = changes.workflow;
      }
      return HttpResponse.json(conversationView(found.resource, found.user.uid));
    }),

    // DELETE /v1/conversations/{rid}: its owner's to do. Its messages go with it; what it made stays, and is no longer
    // anyone's through it.
    http.delete<{ rid: string }>("/api/v1/conversations/:rid", ({ request, params }) => {
      const found = required(request, { ...params, kind: "conversations" }, "OWN");
      if (found instanceof Response) return found;
      const { id } = found.resource;
      db.resources = db.resources.filter(resource => resource !== found.resource);
      db.conversations = db.conversations.filter(conversation => conversation.cid !== id);
      for (const resource of db.resources) if (resource.createdIn === id) delete resource.createdIn;
      db.agent.chats = db.agent.chats.filter(chat => chat.id !== id);
      return new HttpResponse(null, { status: 204 });
    }),

    // GET /v1/external-resources?q=&shared=&createdIn=&limit=&cursor= -> the external resources the user reaches.
    http.get("/api/v1/external-resources", ({ request }) => {
      const user = signedInUser(db, request);
      if (user instanceof Response) return user;
      const query = new URL(request.url).searchParams;
      return HttpResponse.json(
        page(
          search(user, query, "external-resource").map(resource => externalView(resource, user.uid)),
          query
        )
      );
    }),

    // GET /v1/external-resources/{rid} -> one, with where it is kept and at what.
    http.get<{ rid: string }>("/api/v1/external-resources/:rid", ({ request, params }) => {
      const found = required(request, { ...params, kind: "external-resources" }, "READ");
      if (found instanceof Response) return found;
      return HttpResponse.json(externalView(found.resource, found.user.uid));
    }),

    // DELETE /v1/external-resources/{rid}: its owner's to do. What it refers to stays where it is kept.
    http.delete<{ rid: string }>("/api/v1/external-resources/:rid", ({ request, params }) => {
      const found = required(request, { ...params, kind: "external-resources" }, "OWN");
      if (found instanceof Response) return found;
      db.resources = db.resources.filter(resource => resource !== found.resource);
      db.externalResources = db.externalResources.filter(each => each.rid !== found.resource.id);
      return new HttpResponse(null, { status: 204 });
    }),

    // GET /v1/external-resources/{rid}/files?prefix= -> {items, truncated}: its files at its revision, in the order
    // of their paths, or those under a folder.
    http.get<{ rid: string }>("/api/v1/external-resources/:rid/files", ({ request, params }) => {
      const found = required(request, { ...params, kind: "external-resources" }, "READ");
      if (found instanceof Response) return found;
      const { files, truncated } = db.externalResources.find(each => each.rid === found.resource.id)!;
      const prefix = new URL(request.url).searchParams.get("prefix") ?? "";
      const items = Object.entries(files)
        .filter(([path]) => path.startsWith(prefix))
        .map(([path, file]) => ({ path, size: sizeOf(file) }))
        .sort((a, b) => (a.path < b.path ? -1 : 1));
      return HttpResponse.json({ items, truncated });
    }),

    // GET /v1/external-resources/{rid}/file?path= -> {path, revision, size, text?, withheld?}: one file at its
    // revision.
    http.get<{ rid: string }>("/api/v1/external-resources/:rid/file", ({ request, params }) => {
      const found = required(request, { ...params, kind: "external-resources" }, "READ");
      if (found instanceof Response) return found;
      const { name, revision, files } = db.externalResources.find(each => each.rid === found.resource.id)!;
      const path = new URL(request.url).searchParams.get("path");
      if (!path) return refusal(400, "Give the path of the file to read.");
      const file = files[path];
      if (file === undefined) return refusal(404, `${name} has no file ${path} at ${revision.slice(0, 7)}.`);
      return HttpResponse.json({
        path,
        revision,
        size: sizeOf(file),
        ...(typeof file === "string" ? { text: file } : { withheld: file.withheld }),
      });
    }),

    // GET /v1/environments?q=&shared=&createdIn=&project=&limit=&cursor= -> the environments the user may use: the
    // ones that come with Texera, which are public, their own and those shared with them (EnvironmentsResource.list).
    http.get("/api/v1/environments", ({ request }) => {
      const user = signedInUser(db, request);
      if (user instanceof Response) return user;
      const query = new URL(request.url).searchParams;
      return HttpResponse.json(
        page(
          search(user, query, "environment", true).map(resource => environmentView(resource, user.uid)),
          query
        )
      );
    }),

    // POST /v1/environments {name, description?, base?, requirements, gpu?} -> the environment, which the caller owns,
    // its first version based on the newest version of `base`, or of Default, and its builds waiting
    // (Environments.create). The project header puts it in a project.
    http.post("/api/v1/environments", async ({ request }) => {
      const user = signedInUser(db, request);
      if (user instanceof Response) return user;
      const asked = (await request.json()) as {
        name?: string;
        description?: string;
        base?: { rid: number; vno?: number };
        requirements?: string[];
        gpu?: boolean;
      } | null;
      const name = named(asked?.name ?? "");
      if (name instanceof Response) return name;
      const lines = canonicalLines(asked?.requirements ?? []);
      if (typeof lines === "string") return refusal(400, lines);
      const fallback = defaultOf(db);
      if (!asked?.base && !fallback) return refusal(409, "Default is not there yet, so nothing can be based on it.");
      const on = baseFor(user, asked?.base ?? { rid: fallback!.rid });
      if (on instanceof Response) return on;
      const taken = db.resources.some(
        each => each.type === "environment" && each.ownerUid === user.uid && sharedOf(each).name === name
      );
      if (taken) return refusal(409, `You already have an environment called "${name}".`);
      const project = projectFor(db, user.uid, "environment", projectNamed(request));
      if (typeof project === "object") return refusal(project.status, project.message);
      const environment = addEnvironment(db, {
        name,
        ...(asked?.description && { description: asked.description }),
        ownerUid: user.uid,
        ...(project !== undefined && { project }),
        creationTime: Date.now(),
        base: on.environment.rid,
        baseVno: on.version.vno,
        requirements: lines,
        gpu: asked?.gpu ?? false,
        status: "PENDING",
      });
      return HttpResponse.json(
        environmentView(
          db.resources.find(each => each.id === environment.rid)!,
          user.uid
        )
      );
    }),

    // GET /v1/environments/{rid} -> one, with its newest version.
    http.get<{ rid: string }>("/api/v1/environments/:rid", ({ request, params }) => {
      const found = required(request, { ...params, kind: "environments" }, "READ");
      if (found instanceof Response) return found;
      return HttpResponse.json(environmentView(found.resource, found.user.uid));
    }),

    // DELETE /v1/environments/{rid}: its owner's to do, with its versions and their builds. Default cannot be, nor an
    // environment others are based on (Environments.delete).
    http.delete<{ rid: string }>("/api/v1/environments/:rid", ({ request, params }) => {
      const found = required(request, { ...params, kind: "environments" }, "OWN");
      if (found instanceof Response) return found;
      const environment = db.environments.find(each => each.rid === found.resource.id)!;
      if (environment.builtinKey === "default") {
        return refusal(409, "Default cannot be removed: every environment is based on it.");
      }
      const dependents = db.environments
        .filter(each => each !== environment)
        .flatMap(each => each.versions)
        .filter(version => version.base?.rid === environment.rid).length;
      if (dependents > 0) {
        return refusal(
          409,
          `${dependents} ${dependents === 1 ? "version" : "versions"} of other environments ${dependents === 1 ? "is" : "are"} based on "${environment.name}", so it cannot be removed while they are.`
        );
      }
      db.resources = db.resources.filter(resource => resource !== found.resource);
      db.environments = db.environments.filter(each => each !== environment);
      return new HttpResponse(null, { status: 204 });
    }),

    // GET /v1/environments/{rid}/versions -> {items}: its versions, newest first, each with its builds.
    http.get<{ rid: string }>("/api/v1/environments/:rid/versions", ({ request, params }) => {
      const found = required(request, { ...params, kind: "environments" }, "READ");
      if (found instanceof Response) return found;
      const environment = db.environments.find(each => each.rid === found.resource.id)!;
      return HttpResponse.json({
        items: environment.versions.toReversed().map(version => versionView(environment, version)),
      });
    }),

    // POST /v1/environments/{rid}/versions {base?, requirements?, gpu?, python?} -> the new version, a writer's to
    // make. What is left out is what the newest version has, but the base, which moves to the newest version of the
    // environment the newest version is based on. One that would change nothing is refused (Environments.addVersion).
    http.post<{ rid: string }>("/api/v1/environments/:rid/versions", async ({ request, params }) => {
      const found = required(request, { ...params, kind: "environments" }, "WRITE");
      if (found instanceof Response) return found;
      const environment = db.environments.find(each => each.rid === found.resource.id)!;
      const latest = newestOf(environment);
      const asked =
        ((await request.json()) as {
          base?: { rid: number; vno?: number };
          requirements?: string[] | null;
          gpu?: boolean;
          python?: string;
        } | null) ?? {};
      const isDefault = latest.base === undefined;
      if (isDefault && asked.base) return refusal(400, "Default is based on no environment: it brings Python itself.");
      if (!isDefault && asked.python !== undefined) {
        return refusal(
          400,
          "Only a version of Default names its Python: every other version runs the Python of the Default it is based on."
        );
      }
      let base: MockEnvironmentVersion["base"];
      if (!isDefault) {
        const on = baseFor(found.user, asked.base ?? { rid: latest.base!.rid });
        if (on instanceof Response) return on;
        if (on.environment.rid === environment.rid) return refusal(400, "An environment is not based on itself.");
        base = { rid: on.environment.rid, vno: on.version.vno };
      }
      const lines = asked.requirements == null ? latest.requirements : canonicalLines(asked.requirements);
      if (typeof lines === "string") return refusal(400, lines);
      const python = isDefault ? (asked.python ?? latest.python) : versionOf(db, base!.rid, base!.vno)!.python;
      const gpu = asked.gpu ?? latest.gpu;
      const unchanged =
        latest.base?.rid === base?.rid &&
        latest.base?.vno === base?.vno &&
        latest.python === python &&
        latest.gpu === gpu &&
        latest.requirements.join("\n") === lines.join("\n");
      if (unchanged) {
        return refusal(
          409,
          `Version ${latest.vno} of "${environment.name}" already has this, so a new version would change nothing.`
        );
      }
      const version = addVersion(db, environment, {
        base,
        python,
        requirements: lines,
        gpu,
        creatorUid: found.user.uid,
        status: "PENDING",
      });
      return HttpResponse.json(versionView(environment, version));
    }),

    // GET /v1/environments/{rid}/versions/{vno} -> one version, with its builds.
    http.get<{ rid: string; vno: string }>("/api/v1/environments/:rid/versions/:vno", ({ request, params }) => {
      const found = required(request, { rid: params.rid, kind: "environments" }, "READ");
      if (found instanceof Response) return found;
      const environment = db.environments.find(each => each.rid === found.resource.id)!;
      const version = versionOf(db, environment.rid, Number(params.vno));
      if (!version) return refusal(404, `The environment "${environment.name}" has no version ${params.vno}.`);
      return HttpResponse.json(versionView(environment, version));
    }),

    // POST /v1/projects {name, description?} -> the project, which the caller owns, private to them until they share
    // it (ProjectsResource.createProject).
    http.post("/api/v1/projects", async ({ request }) => {
      const user = signedInUser(db, request);
      if (user instanceof Response) return user;
      const asked = (await request.json()) as { name?: string; description?: string } | null;
      if (!asked) return refusal(400, "Name the project.");
      const name = named(asked.name ?? "");
      if (name instanceof Response) return name;
      const project = addProject(db, {
        name,
        description: asked.description?.trim() || undefined,
        ownerUid: user.uid,
        creationTime: Date.now(),
      });
      return HttpResponse.json(view(projectOf(project.rid)!, user.uid));
    }),

    // POST /v1/sessions {name, description?} -> the session, which the caller owns, private to them until they share
    // it, with its empty draft, in the project the Texera-Project header names, if it names one
    // (SessionsResource.createSession).
    http.post("/api/v1/sessions", async ({ request }) => {
      const user = signedInUser(db, request);
      if (user instanceof Response) return user;
      const asked = (await request.json()) as { name?: string; description?: string } | null;
      if (!asked) return refusal(400, "Name the session.");
      const name = named(asked.name ?? "");
      if (name instanceof Response) return name;
      const project = projectFor(db, user.uid, "session", projectNamed(request));
      const notInProject = asRefusal(project);
      if (notInProject) return notInProject;
      const draft = addSession(db, {
        name,
        description: asked.description?.trim() || null,
        ownerUid: user.uid,
        creationTime: Date.now(),
        ...(typeof project === "number" && { project }),
      });
      return HttpResponse.json(
        view(
          db.resources.find(each => each.id === draft.wid)!,
          user.uid
        )
      );
    }),

    // PUT /v1/{kind}/{rid}/project {project} -> the resource, in that project: its owner's to do, who must be able to
    // write in the project (ResourcesResource.moveToProject).
    http.put<{ kind: string; rid: string }>("/api/v1/:kind/:rid/project", async ({ request, params }) => {
      const found = required(request, params, "OWN");
      if (found instanceof Response) return found;
      const asked = (await request.json()) as { project?: number } | null;
      if (asked?.project === undefined) return refusal(400, "Name the project to put it in.");
      const project = projectFor(db, found.user.uid, found.resource.type, asked.project);
      const notInProject = asRefusal(project);
      if (notInProject) return notInProject;
      found.resource.project = project as number;
      return HttpResponse.json(view(found.resource, found.user.uid));
    }),

    // DELETE /v1/{kind}/{rid}/project -> the resource, in no project: its owner's to do.
    http.delete<{ kind: string; rid: string }>("/api/v1/:kind/:rid/project", ({ request, params }) => {
      const found = required(request, params, "OWN");
      if (found instanceof Response) return found;
      delete found.resource.project;
      return HttpResponse.json(view(found.resource, found.user.uid));
    }),

    // GET /v1/{kind}/{rid}/access -> {owner, isPublic, entries, follows?, through?, project?}, to whoever may read it.
    http.get<{ kind: string; rid: string }>("/api/v1/:kind/:rid/access", ({ request, params }) => {
      const found = required(request, params, "READ");
      if (found instanceof Response) return found;
      const { resource } = found;
      const through = conversationOf(resource.createdIn);
      return HttpResponse.json({
        owner: userRef(resource.ownerUid),
        isPublic: resource.isPublic,
        entries: resource.grants
          .flatMap(({ uid, privilege }) => (db.users.some(each => each.uid === uid) ? [{ uid, privilege }] : []))
          .map(({ uid, privilege }) => ({ user: userRef(uid), privilege }))
          .sort((a, b) => a.user.name.localeCompare(b.user.name) || a.user.uid - b.user.uid),
        // What a conversation made is shared with whoever the conversation is shared with.
        ...(resource.type === "conversation" && {
          follows: db.resources.filter(each => each.createdIn === resource.id).map(resourceRef),
        }),
        ...(through && { through: resourceRef(through) }),
        // What is in a project is shared with whoever the project is shared with.
        ...(projectOf(resource.project) && { project: resourceRef(projectOf(resource.project)!) }),
      });
    }),

    // PUT /v1/{kind}/{rid}/access/{uid} {privilege}: shares the resource, or changes what the person was given.
    http.put<{ kind: string; rid: string; uid: string }>(
      "/api/v1/:kind/:rid/access/:uid",
      async ({ request, params }) => {
        const found = required(request, params, "WRITE");
        if (found instanceof Response) return found;
        const { privilege } = (await request.json()) as { privilege?: string };
        if (privilege !== "READ" && privilege !== "WRITE") return refusal(400, "Share with READ or WRITE.");
        const uid = Number(params.uid);
        if (!db.users.some(each => each.uid === uid)) return refusal(404, `No user ${params.uid}.`);
        if (uid === found.resource.ownerUid) return refusal(400, "The owner already has every access to it.");
        found.resource.grants = [...found.resource.grants.filter(grant => grant.uid !== uid), { uid, privilege }];
        return HttpResponse.json({ user: userRef(uid), privilege });
      }
    ),

    // DELETE /v1/{kind}/{rid}/access/{uid}: a writer takes back anyone's share; a person gives up their own with no
    // more than read.
    http.delete<{ kind: string; rid: string; uid: string }>("/api/v1/:kind/:rid/access/:uid", ({ request, params }) => {
      const user = signedInUser(db, request);
      if (user instanceof Response) return user;
      const uid = Number(params.uid);
      const found = required(request, params, uid === user.uid ? "READ" : "WRITE");
      if (found instanceof Response) return found;
      found.resource.grants = found.resource.grants.filter(grant => grant.uid !== uid);
      return new HttpResponse(null, { status: 204 });
    }),

    // GET /v1/{kind}/{rid} -> one resource under its kind.
    http.get<{ kind: string; rid: string }>("/api/v1/:kind/:rid", ({ request, params }) => {
      const found = required(request, params, "READ");
      if (found instanceof Response) return found;
      return HttpResponse.json(view(found.resource, found.user.uid));
    }),

    // PATCH /v1/{kind}/{rid} {name?, description?, isPublic?}: what every kind has in common.
    http.patch<{ kind: string; rid: string }>("/api/v1/:kind/:rid", async ({ request, params }) => {
      const found = required(request, params, "WRITE");
      if (found instanceof Response) return found;
      const changes = (await request.json()) as { name?: string; description?: string; isPublic?: boolean };
      const refused = update(found.resource, found.level, changes);
      if (refused) return refused;
      return HttpResponse.json(view(found.resource, found.user.uid));
    }),

    // DELETE /v1/{kind}/{rid}: a project is deleted here, and what was in it stays, in no project. A kind that keeps
    // more than its rows is deleted through its own service.
    http.delete<{ kind: string; rid: string }>("/api/v1/:kind/:rid", ({ request, params }) => {
      const found = required(request, params, "OWN");
      if (found instanceof Response) return found;
      if (found.resource.type === "project") {
        const { id } = found.resource;
        db.resources = db.resources.filter(resource => resource !== found.resource);
        db.projects = db.projects.filter(project => project.rid !== id);
        for (const resource of db.resources) if (resource.project === id) delete resource.project;
        return new HttpResponse(null, { status: 204 });
      }
      return refusal(
        405,
        `A ${kindWord(found.resource.type)} is deleted through its own service, which removes what it keeps elsewhere.`
      );
    }),

    // GET /v1/{kind}?q=&shared=&createdIn=&limit=&cursor= -> the resources of one kind that the user reaches.
    http.get<{ kind: string }>("/api/v1/:kind", ({ request, params }) => {
      const user = signedInUser(db, request);
      if (user instanceof Response) return user;
      const kind = KINDS.find(each => each.plural === params.kind)?.kind;
      if (kind === undefined) return refusal(404, `There is no kind of resource called ${params.kind}.`);
      const query = new URL(request.url).searchParams;
      return HttpResponse.json(
        page(
          search(user, query, kind).map(resource => view(resource, user.uid)),
          query
        )
      );
    }),
  ];
}
