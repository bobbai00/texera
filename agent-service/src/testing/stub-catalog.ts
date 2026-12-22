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

// For tests only. A stand-in for the Resource Catalog Service: the conversation routes of the Texera API that this
// service asks, kept in memory and served over HTTP, so that a test goes through the real chat store and the real
// generated client. It follows the catalog's own rules, as its handlers have them
// (resource-catalog-service, ConversationsResource and Conversations):
//
//   - who asks is who the bearer token is for, and what they may do with a conversation is OWN for its owner, and
//     READ or WRITE for whoever it is shared with. A conversation someone may not read is not there for them (404),
//     and writing in one they may only read is refused (403);
//   - a message's place is its number in the conversation, from 1. An append names the place it believes is the last
//     and is refused with 409 when it is not, and all of an append is stored or none of it;
//   - a person's message is stored as sent by whoever appended it;
//   - the first message a person sends names a conversation that is still called "New chat";
//   - a message's content is stored as it was sent and answered so, with the keys of every object in the order they
//     came in. What is kept beside it, `meta`, is kept as PostgreSQL's jsonb keeps a value: an object comes back with
//     its keys in jsonb's order, by length and then by letter, whatever order they were sent in;
//   - an external resource is read by its rid as a resource of any kind is (ResourceAccess.check, then
//     ResourcesResource.require): one that is not there, or that the caller may not read, is "No resource <rid>.",
//     and a rid of another kind, such as a conversation the caller reads, is "No external resource <rid>.", both 404;
//   - a dataset or a model is read the same way, by its rid alone or with its kind, and so is a version of one, which
//     its resource not having is "The <kind> <name> has no version <vno>.", 404.

import { extractUserFromToken, validateToken } from "../api/auth-api";

/**
 * A token as the services take one: who it is for is in its claims. Nothing checks its signature here.
 *
 * @param expiresInSeconds how long it is good for from now, to the millisecond: a negative time is a token that is over
 */
export function tokenOf(uid: number, name: string, expiresInSeconds = 3600): string {
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const claims = { sub: name, userId: uid, email: `${name.toLowerCase()}@example.com`, role: "REGULAR" };
  return `${part({ alg: "HS256" })}.${part({ ...claims, exp: Date.now() / 1000 + expiresInSeconds })}.signature`;
}

interface Person {
  uid: number;
  name: string;
  email: string;
}

/** A message as the catalog stores it and answers it. */
export interface StubMessage {
  seq: number;
  role: string;
  content: unknown;
  sender?: Person;
  creationTime: string;
  meta?: Record<string, unknown>;
}

export interface StubConversation {
  rid: number;
  name: string;
  modelType: string;
  owner: Person;
  creationTime: string;
  /** The rid of the workflow it is about, once it has one. */
  workflow?: number;
  /** Who it is shared with, by uid. */
  access: Map<number, "READ" | "WRITE">;
  messages: StubMessage[];
  /** What it read: each resource's rid, with the uid of whoever recorded it. */
  reads: { rid: number; by: number }[];
}

/** An external resource as the catalog keeps it: a repository on GitHub, pinned at one commit. */
export interface StubExternalResource {
  rid: number;
  name: string;
  description?: string;
  owner: Person;
  creationTime: string;
  url: string;
  revision: string;
  fileCount: number;
  /** Who it is shared with, by uid. */
  access: Map<number, "READ" | "WRITE">;
}

/** A dataset or a model, as far as the catalog's routes for it go: its versions by their numbers. */
export interface StubVersioned {
  rid: number;
  kind: "dataset" | "model";
  name: string;
  owner: Person;
  creationTime: string;
  /** The numbers of its versions, from 1. */
  vnos: number[];
  /** Who it is shared with, by uid. */
  access: Map<number, "READ" | "WRITE">;
}

/** A request the catalog was sent, as far as tests look at one. */
export interface StubRequest {
  method: string;
  /** The path under /api/v1, such as /conversations/1/messages. */
  path: string;
  /** Who asked, by the name in their token: none for a request without a valid one. */
  by?: string;
  body?: unknown;
}

const untitled = "New chat";
const nameLength = 60;

/** A chat's name from its first message: the start of its text, cut at a word. */
function nameFrom(content: unknown): string | undefined {
  const text =
    typeof content === "string"
      ? content
      : Array.isArray(content)
        ? content
            .filter(part => part?.type === "text")
            .map(part => String(part.text ?? ""))
            .join(" ")
        : "";
  const words = text.trim().replace(/\s+/g, " ");
  if (!words) return undefined;
  if (words.length <= nameLength) return words;
  const cut = words.slice(0, nameLength);
  const atWord = cut.lastIndexOf(" ");
  return `${atWord > nameLength / 2 ? cut.slice(0, atWord) : cut}…`;
}

/** A value as jsonb gives it back: each object's keys by length, then by letter. */
function asJsonb(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(asJsonb);
  if (typeof value !== "object" || value === null) return value;
  const byLength = (a: string, b: string) => a.length - b.length || (a < b ? -1 : a > b ? 1 : 0);
  return Object.fromEntries(
    Object.keys(value)
      .sort(byLength)
      .map(key => [key, asJsonb((value as Record<string, unknown>)[key])])
  );
}

const answer = (status: number, body?: unknown) =>
  body === undefined
    ? new Response(null, { status })
    : new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

const refusal = (status: number, code: string, message: string) => answer(status, { code, message });

export class StubCatalog {
  readonly conversations = new Map<number, StubConversation>();
  readonly externalResources = new Map<number, StubExternalResource>();
  readonly versioned = new Map<number, StubVersioned>();
  /** The names of the workflows the catalog knows, by rid. One it does not know is called "Workflow <rid>". */
  readonly workflows = new Map<number, string>();
  /** The resources nobody may read, by rid: recording that a conversation read one is refused. */
  readonly unreadable = new Set<number>();
  /** Every request it was sent, in order. */
  readonly requests: StubRequest[] = [];
  /** The most messages one read answers, as the catalog has such a number. */
  messagesAtOnce = 1000;
  /**
   * What a request is answered with in place of what the catalog would do, as a test has it fail: a status, for a
   * request this picks. Nothing is done for such a request.
   */
  failing: (request: StubRequest) => number | undefined = () => undefined;
  /** Called before a request is answered, as a test has something else happen at that moment. */
  before: (request: StubRequest) => void = () => {};

  private readonly server: ReturnType<typeof Bun.serve>;
  private nextRid = 100;

  constructor() {
    this.server = Bun.serve({ port: 0, fetch: request => this.handle(request) });
  }

  /** Where it is, as the gateway is named to the service: without /api. */
  get url(): string {
    return `http://localhost:${this.server.port}`;
  }

  stop(): void {
    void this.server.stop(true);
  }

  /** Starts a conversation, as the app does at the catalog. @returns its rid */
  start(owner: string, { name, modelType = "test-model", workflow }: Partial<StubConversation> = {}): number {
    const rid = this.nextRid++;
    this.conversations.set(rid, {
      rid,
      name: name?.trim() || untitled,
      modelType,
      owner: personOf(owner),
      creationTime: new Date().toISOString(),
      ...(workflow !== undefined && { workflow }),
      access: new Map(),
      messages: [],
      reads: [],
    });
    return rid;
  }

  /**
   * Adds a repository as an external resource of someone's, as `add_external_resource` does at the catalog.
   * @returns its rid
   */
  addExternalResource(
    owner: string,
    {
      name,
      url,
      revision,
      description,
      fileCount = 1,
    }: Pick<StubExternalResource, "name" | "url" | "revision"> &
      Partial<Pick<StubExternalResource, "description" | "fileCount">>
  ): number {
    const rid = this.nextRid++;
    this.externalResources.set(rid, {
      rid,
      name,
      ...(description && { description }),
      owner: personOf(owner),
      creationTime: new Date().toISOString(),
      url,
      revision,
      fileCount,
      access: new Map(),
    });
    return rid;
  }

  /** Adds a dataset or a model of someone's with as many versions as asked, numbered from 1. @returns its rid */
  addVersioned(
    owner: string,
    { kind, name, versions }: Pick<StubVersioned, "kind" | "name"> & { versions: number }
  ): number {
    const rid = this.nextRid++;
    this.versioned.set(rid, {
      rid,
      kind,
      name,
      owner: personOf(owner),
      creationTime: new Date().toISOString(),
      vnos: Array.from({ length: versions }, (_, index) => index + 1),
      access: new Map(),
    });
    return rid;
  }

  /**
   * Shares a conversation, an external resource, a dataset or a model with someone, as its owner does at the
   * catalog, or changes what they were given.
   */
  share(rid: number, withToken: string, privilege: "READ" | "WRITE"): void {
    this.shared(rid).access.set(personOf(withToken).uid, privilege);
  }

  unshare(rid: number, withToken: string): void {
    this.shared(rid).access.delete(personOf(withToken).uid);
  }

  private shared(rid: number): { access: Map<number, "READ" | "WRITE"> } {
    return (this.conversations.get(rid) ?? this.externalResources.get(rid) ?? this.versioned.get(rid))!;
  }

  /** Appends messages as someone, whatever the conversation holds by then: as another client of the catalog would. */
  append(rid: number, as: string, messages: Pick<StubMessage, "role" | "content" | "meta">[]): StubMessage[] {
    return this.store(this.conversations.get(rid)!, personOf(as), messages);
  }

  /** The requests of one kind, each by who asked: such as every POST to a path that ends in /messages. */
  asked(method: string, pathEnd: string): (string | undefined)[] {
    return this.requests
      .filter(request => request.method === method && request.path.endsWith(pathEnd))
      .map(each => each.by);
  }

  private store(
    conversation: StubConversation,
    sender: Person,
    messages: Pick<StubMessage, "role" | "content" | "meta">[]
  ): StubMessage[] {
    const first = conversation.messages.length === 0;
    const creationTime = new Date().toISOString();
    const stored = messages.map(({ role, content, meta }, index) => ({
      seq: conversation.messages.length + index + 1,
      role,
      content,
      ...(role === "user" && { sender }),
      creationTime,
      ...(meta && Object.keys(meta).length > 0 && { meta: asJsonb(meta) as Record<string, unknown> }),
    }));
    conversation.messages.push(...stored);
    const named = first ? nameFrom(messages.find(message => message.role === "user")?.content) : undefined;
    if (named && conversation.name === untitled) conversation.name = named;
    return stored;
  }

  private view(conversation: StubConversation, accessLevel: string) {
    const { rid, name, modelType, owner, creationTime, workflow, messages } = conversation;
    return {
      rid,
      kind: "conversation",
      name,
      creationTime,
      owner,
      isPublic: false,
      accessLevel,
      modelType,
      ...(workflow !== undefined && {
        workflow: { rid: workflow, kind: "workflow", name: this.workflows.get(workflow) ?? `Workflow ${workflow}` },
      }),
      messageCount: messages.length,
    };
  }

  private async handle(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname.replace(/^\/api\/v1/, "");
    const token = (request.headers.get("authorization") ?? "").replace(/^Bearer /, "");
    const caller = token && validateToken(token) ? personOf(token) : undefined;
    const body = request.method === "GET" ? undefined : await request.json().catch(() => undefined);
    const logged: StubRequest = { method: request.method, path, ...(caller && { by: caller.name }), body };
    this.requests.push(logged);
    this.before(logged);

    const failed = this.failing(logged);
    if (failed !== undefined) return refusal(failed, String(failed), `The catalog answered ${failed}.`);
    if (!url.pathname.startsWith("/api/v1/")) return refusal(404, "404", "HTTP 404 Not Found");
    if (!caller) return refusal(401, "401", "Credentials are required to access this resource.");

    const [, collection, id, part, vno] = path.split("/");
    if (collection === "external-resources" && part === undefined && request.method === "GET") {
      return this.externalResource(Number(id), caller);
    }
    if (collection === "resources" && part === undefined && request.method === "GET") {
      return this.resource(Number(id), caller);
    }
    if ((collection === "datasets" || collection === "models") && part === "versions" && request.method === "GET") {
      return this.version(collection === "datasets" ? "dataset" : "model", Number(id), Number(vno), caller);
    }
    const conversation = collection === "conversations" ? this.conversations.get(Number(id)) : undefined;
    const level = !conversation
      ? "NONE"
      : conversation.owner.uid === caller.uid
        ? "OWN"
        : (conversation.access.get(caller.uid) ?? "NONE");
    if (!conversation || level === "NONE") return refusal(404, "not_found", `No resource ${id}.`);
    const needsWrite = () =>
      level === "READ"
        ? refusal(403, "forbidden", `You need write access to the conversation ${conversation.name}.`)
        : undefined;

    if (part === undefined && request.method === "GET") return answer(200, this.view(conversation, level));

    if (part === undefined && request.method === "PATCH") {
      const { workflow, name } = (body ?? {}) as { workflow?: number; name?: string };
      const refused = needsWrite();
      if (refused) return refused;
      if (workflow !== undefined && this.unreadable.has(workflow))
        return refusal(404, "not_found", `No resource ${workflow}.`);
      if (name !== undefined) conversation.name = name;
      if (workflow !== undefined) conversation.workflow = workflow;
      return answer(200, this.view(conversation, level));
    }

    if (part === "messages" && request.method === "GET") {
      const after = Number(url.searchParams.get("after") ?? 0);
      const limit = Math.min(Number(url.searchParams.get("limit")) || this.messagesAtOnce, this.messagesAtOnce);
      const items = conversation.messages.filter(message => message.seq > after).slice(0, limit);
      return answer(200, { items, lastSeq: conversation.messages.length });
    }

    if (part === "messages" && request.method === "POST") {
      const refused = needsWrite();
      if (refused) return refused;
      const { messages, expectedLastSeq } = (body ?? {}) as {
        messages?: Pick<StubMessage, "role" | "content" | "meta">[];
        expectedLastSeq?: number;
      };
      if (!Array.isArray(messages)) return refusal(400, "bad_request", "Give the messages to append.");
      if (messages.some(message => message?.content === undefined || message.content === null))
        return refusal(400, "bad_request", "A message needs its content.");
      const lastSeq = conversation.messages.length;
      if (expectedLastSeq !== undefined && expectedLastSeq !== lastSeq) {
        return refusal(
          409,
          "conflict",
          `Conversation ${conversation.rid} has ${lastSeq} messages, not ${expectedLastSeq}: read the new ones first.`
        );
      }
      const items = this.store(conversation, caller, messages);
      return answer(200, { items, lastSeq: conversation.messages.length });
    }

    if (part === "reads" && request.method === "POST") {
      const refused = needsWrite();
      if (refused) return refused;
      const { rid } = (body ?? {}) as { rid?: number };
      if (typeof rid !== "number") return refusal(400, "bad_request", "Name the resource that was read.");
      if (this.unreadable.has(rid)) return refusal(404, "not_found", `No resource ${rid}.`);
      // Recording the same read again changes nothing.
      if (!conversation.reads.some(read => read.rid === rid)) conversation.reads.push({ rid, by: caller.uid });
      return answer(204);
    }

    return refusal(404, "404", "HTTP 404 Not Found");
  }

  /** A resource of any kind as the catalog answers one by its rid alone, to someone who may read it. */
  private resource(rid: number, caller: Person): Response {
    const found = this.versioned.get(rid) ?? this.externalResources.get(rid) ?? this.conversations.get(rid);
    const level = levelOf(found, caller);
    if (!found || level === "NONE") return refusal(404, "not_found", `No resource ${rid}.`);
    const kind = "kind" in found ? found.kind : this.externalResources.has(rid) ? "external-resource" : "conversation";
    const { name, creationTime, owner } = found;
    return answer(200, { rid, kind, name, creationTime, owner, isPublic: false, accessLevel: level });
  }

  /** A version of a dataset or a model, as the catalog answers it to someone who may read its resource. */
  private version(kind: StubVersioned["kind"], rid: number, vno: number, caller: Person): Response {
    const resource = this.versioned.get(rid) ?? this.externalResources.get(rid) ?? this.conversations.get(rid);
    if (!resource || levelOf(resource, caller) === "NONE") return refusal(404, "not_found", `No resource ${rid}.`);
    if (!("kind" in resource) || resource.kind !== kind) return refusal(404, "not_found", `No ${kind} ${rid}.`);
    if (resource.kind !== kind) return refusal(404, "not_found", `No ${kind} ${rid}.`);
    if (!resource.vnos.includes(vno)) {
      return refusal(404, "not_found", `The ${kind} ${resource.name} has no version ${vno}.`);
    }
    return answer(200, { rid, vno, creationTime: resource.creationTime, name: `v${vno}` });
  }

  /** An external resource as the catalog answers it to someone who may read it. */
  private externalResource(rid: number, caller: Person): Response {
    const resource = this.externalResources.get(rid);
    const level = levelOf(resource ?? this.conversations.get(rid) ?? this.versioned.get(rid), caller);
    if (level === "NONE") return refusal(404, "not_found", `No resource ${rid}.`);
    if (!resource) return refusal(404, "not_found", `No external resource ${rid}.`);
    const { name, description, owner, creationTime, url, revision, fileCount } = resource;
    return answer(200, {
      rid,
      kind: "external-resource",
      name,
      ...(description && { description }),
      creationTime,
      owner,
      isPublic: false,
      accessLevel: level,
      provider: "github",
      url,
      revision,
      fileCount,
    });
  }
}

/** What someone may do with a resource: none with one that is not there. */
function levelOf(
  resource: { owner: Person; access: Map<number, "READ" | "WRITE"> } | undefined,
  caller: Person
): "OWN" | "READ" | "WRITE" | "NONE" {
  if (!resource) return "NONE";
  return resource.owner.uid === caller.uid ? "OWN" : (resource.access.get(caller.uid) ?? "NONE");
}

function personOf(token: string): Person {
  const { uid, name, email } = extractUserFromToken(token);
  return { uid, name, email };
}
