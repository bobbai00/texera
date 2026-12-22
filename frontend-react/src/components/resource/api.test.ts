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

import { QueryClient } from "@tanstack/react-query";
import { waitFor } from "@testing-library/react";
import { delay } from "msw";
import { http, HttpResponse } from "msw/http";
import { beforeEach, describe, expect, it } from "vitest";
import { ApiError } from "@/lib/api-client";
import type { NamedVersion } from "@/components/resource/api";
import { getSignedInUser, publicKey, type Reader } from "@/lib/sign-in";
import { admin, newcomer, reader } from "@/testing/fixtures";
import { db } from "@/testing/mock-api";
import { addChat } from "@/testing/mock-api/agent";
import { addProject } from "@/testing/mock-api/catalog";
import { addDataset } from "@/testing/mock-api/dataset";
import { addExternalResource } from "@/testing/mock-api/external-resource";
import { addModel } from "@/testing/mock-api/model";
import { addWorkflow } from "@/testing/mock-api/workflow";
import { server } from "@/testing/server";
import { signInAs } from "@/testing/sign-in";
import {
  accessQuery,
  provenanceOf,
  versionedResourceQuery,
  renameResource,
  resourceKey,
  resourceListKey,
  resourceListQuery,
  resourceLookupQuery,
  setPublic,
  shareResource,
  unshareResource,
  versionListQuery,
} from "./api";

const nov12 = Date.UTC(2026, 10, 12, 12);

beforeEach(() => {
  signInAs(admin);
});

/** The first page that the search finds. */
async function search(...[options]: Parameters<typeof resourceListQuery>) {
  const { pages } = await new QueryClient().fetchInfiniteQuery(resourceListQuery(options));
  return pages[0];
}

describe("resourceListQuery", () => {
  it("reads a dataset of the server's answer as a resource", async () => {
    const { did } = addDataset(db, { name: "iris", description: "Iris flowers", isPublic: true });

    expect(await search({ kind: "dataset" })).toEqual({
      resources: [
        {
          kind: "dataset",
          id: did,
          name: "iris",
          description: "Iris flowers",
          owner: "texera",
          isPublic: true,
          createdAt: nov12,
          access: "owner",
        },
      ],
      more: false,
    });
  });

  it("reads a model like a dataset", async () => {
    const { mid } = addModel(db, {
      name: "iris-tree",
      ownerUid: reader.uid,
      grants: [{ uid: admin.uid, privilege: "WRITE" }],
    });

    expect((await search({ kind: "model" })).resources).toEqual([
      {
        kind: "model",
        id: mid,
        name: "iris-tree",
        description: "",
        owner: "reader@example.com",
        // The catalog names the owner of what someone else shared, where the search says only their email.
        ownerName: "reader",
        isPublic: false,
        createdAt: nov12,
        access: "edit",
      },
    ]);
  });

  it("reads a workflow, whose owner the server names, with when it last changed", async () => {
    const { wid } = addWorkflow(db, {
      name: "Iris classification",
      ownerUid: reader.uid,
      grants: [{ uid: admin.uid, privilege: "READ" }],
    });

    expect((await search({ kind: "workflow" })).resources).toEqual([
      {
        kind: "workflow",
        id: wid,
        name: "Iris classification",
        description: "",
        owner: "reader",
        isPublic: false,
        createdAt: nov12,
        changedAt: nov12,
        access: "view",
      },
    ]);
  });

  it("lists everyone's public ones beside the user's own, each to view, and only the public or the others when asked", async () => {
    const own = addWorkflow(db, { name: "Mine" });
    const shown = addWorkflow(db, { name: "Shown to everyone", ownerUid: reader.uid, isPublic: true });
    addWorkflow(db, { name: "Kept", ownerUid: reader.uid });
    const found = async (visibility?: "public" | "private") =>
      (await search({ kind: "workflow", orderBy: "NameAsc", visibility })).resources.map(each => [
        each.id,
        each.isPublic,
        each.access,
      ]);

    expect(await found()).toEqual([
      [own.wid, false, "owner"],
      [shown.wid, true, "view"],
    ]);
    expect(await found("public")).toEqual([[shown.wid, true, "view"]]);
    expect(await found("private")).toEqual([[own.wid, false, "owner"]]);
  });

  it("lists a guest the public ones alone, from the search anyone may ask, under the public key", async () => {
    localStorage.clear();
    const { did } = addDataset(db, { name: "penguins", ownerUid: reader.uid, isPublic: true });
    addDataset(db, { name: "kept", ownerUid: reader.uid });
    const queries = recordSearches("publicSearch");

    expect((await search({ kind: "dataset", reader: "guest" })).resources).toMatchObject([{ id: did, access: "view" }]);
    expect(queries[0].get("includePublic")).toBeNull();
    expect(resourceListQuery({ kind: "dataset", reader: "guest" }).queryKey.slice(0, 1)).toEqual(publicKey);
  });

  it("asks the search for one kind, the public ones too, the keywords, the order, and twenty resources from where the last page ended", async () => {
    const queries: URLSearchParams[] = [];
    server.use(
      http.get("/api/dashboard/search", ({ request }) => void queries.push(new URL(request.url).searchParams))
    );
    for (let number = 1; number <= 21; number++) addDataset(db, { name: `iris-${number}` });
    const queryClient = new QueryClient();
    const options = resourceListQuery({ kind: "dataset", keywords: "iris", orderBy: "NameAsc" });

    await queryClient.fetchInfiniteQuery(options);
    const { pages } = await queryClient.fetchInfiniteQuery({ ...options, pages: 2 });

    expect(Object.fromEntries(queries[0])).toEqual({
      resourceType: "dataset",
      query: "iris",
      orderBy: "NameAsc",
      start: "0",
      count: "20",
      includePublic: "true",
    });
    expect(queries.at(-1)?.get("start")).toBe("20");
    expect(pages.map(page => [page.resources.length, page.more])).toEqual([
      [20, true],
      [1, false],
    ]);
  });

  it("lists newest first unless told otherwise", async () => {
    addDataset(db, { name: "older", creationTime: nov12 });
    addDataset(db, { name: "newer", creationTime: nov12 + 1 });

    expect((await search({ kind: "dataset" })).resources.map(resource => resource.name)).toEqual(["newer", "older"]);
  });

  it("reads the external resources from the catalog, which alone keeps them, all at once, in the order asked for", async () => {
    const chat = addChat(db, { by: admin, title: "Use brainglobe" });
    addExternalResource(db, { name: "cellfinder", creationTime: nov12, createdIn: chat.id });
    addExternalResource(db, {
      name: "brainglobe-utils",
      description: "Shared tools",
      creationTime: nov12 + 1,
      url: "https://github.com/brainglobe/brainglobe-utils",
      revision: "9f3b2c1d8e7a6b5c4d3e2f1a0b9c8d7e6f5a4b3c",
      ref: "main",
      files: { "README.md": "# brainglobe-utils\n", "setup.py": "" },
    });

    const { resources, more } = await search({ kind: "external-resource" });

    expect(more).toBe(false);
    expect(resources.map(resource => resource.name)).toEqual(["brainglobe-utils", "cellfinder"]);
    expect(resources[0]).toEqual({
      kind: "external-resource",
      id: resources[0].id,
      name: "brainglobe-utils",
      description: "Shared tools",
      owner: "texera",
      isPublic: false,
      createdAt: nov12 + 1,
      access: "owner",
      provider: "github",
      url: "https://github.com/brainglobe/brainglobe-utils",
      revision: "9f3b2c1d8e7a6b5c4d3e2f1a0b9c8d7e6f5a4b3c",
      ref: "main",
      fileCount: 2,
    });
    // What a chat made says so, as the catalog tells it of every kind.
    expect(resources[1].createdIn).toEqual({ kind: "conversation", id: chat.id, name: "Use brainglobe" });
    expect((await search({ kind: "external-resource", orderBy: "NameAsc" })).resources.map(each => each.name)).toEqual([
      "brainglobe-utils",
      "cellfinder",
    ]);
    expect((await search({ kind: "external-resource", keywords: "tools" })).resources.map(each => each.name)).toEqual([
      "brainglobe-utils",
    ]);
  });
});

describe("versionedResourceQuery", () => {
  it("reads a dataset, or a model with what it was made with and how it is saved, under the resource's key", async () => {
    const { did } = addDataset(db, { name: "iris" });
    const { mid } = addModel(db, { name: "resnet", framework: "PyTorch", format: "safetensors" });
    const queryClient = new QueryClient();

    expect(await queryClient.fetchQuery(versionedResourceQuery({ kind: "dataset", id: did }))).toEqual({
      kind: "dataset",
      id: did,
      name: "iris",
      description: "",
      owner: "texera",
      isPublic: false,
      createdAt: nov12,
      access: "owner",
    });
    expect(await queryClient.fetchQuery(versionedResourceQuery({ kind: "model", id: mid }))).toMatchObject({
      kind: "model",
      id: mid,
      name: "resnet",
      framework: "PyTorch",
      format: "safetensors",
    });
    expect(versionedResourceQuery({ kind: "model", id: mid }).queryKey).toEqual(
      resourceKey({ kind: "model", id: mid })
    );
  });

  it("fails with the server's message for a model the user may not read", async () => {
    const { mid } = addModel(db, { name: "resnet", ownerUid: reader.uid });

    await expect(new QueryClient().fetchQuery(versionedResourceQuery({ kind: "model", id: mid }))).rejects.toThrow(
      "User has no access to this model"
    );
  });
});

describe("the query keys", () => {
  it("nest what is known about a resource under its key, and the lists of a kind under theirs", () => {
    const iris = { kind: "dataset", id: 12 } as const;

    expect(accessQuery(iris).queryKey.slice(0, 3)).toEqual(resourceKey(iris));
    expect(resourceListQuery({ kind: "dataset" }).queryKey.slice(0, 3)).toEqual(resourceListKey("dataset"));
    expect(resourceListKey("dataset")).not.toEqual(resourceKey(iris).slice(0, 3));
  });
});

/** The path of a file of reader's dataset "penguins", as a workflow names it. */
const penguinsPath: NamedVersion = {
  kind: "dataset",
  owner: reader.email,
  name: "penguins",
  version: "v1",
  file: "penguins.csv",
};

/** What a lookup finds of the resource a path names, as a page reads it: or null. */
const lookUp = (path: NamedVersion, reader: Reader = "user") =>
  new QueryClient().fetchQuery(resourceLookupQuery(path, reader));

/** Records the query of each request to the search: the user's, or with `publicSearch`, the one anyone may ask. */
function recordSearches(search: "search" | "publicSearch" = "search"): URLSearchParams[] {
  const queries: URLSearchParams[] = [];
  server.use(
    http.get(`/api/dashboard/${search}`, ({ request }) => void queries.push(new URL(request.url).searchParams))
  );
  return queries;
}

describe("resourceLookupQuery", () => {
  it("finds the dataset a path names by its owner and its name, a public one of someone else's too", async () => {
    const { did } = addDataset(db, { name: "penguins", description: "Palmer penguins", ownerUid: reader.uid });
    db.resources.find(resource => resource.type === "dataset" && resource.id === did)!.isPublic = true;
    const queries = recordSearches();

    expect(await lookUp(penguinsPath)).toEqual({
      kind: "dataset",
      id: did,
      name: "penguins",
      description: "Palmer penguins",
      owner: reader.email,
      isPublic: true,
      createdAt: nov12,
      access: "view",
    });
    // Every dataset of the owner's that the user may read, by no words: the search finds words, not names.
    expect(Object.fromEntries(queries[0])).toMatchObject({
      resourceType: "dataset",
      query: "",
      owner: reader.email,
      includePublic: "true",
    });
  });

  it("matches the name exactly, though the owner has others whose names hold it", async () => {
    addDataset(db, { name: "penguins-2023", ownerUid: reader.uid, grants: [{ uid: admin.uid, privilege: "READ" }] });
    addDataset(db, { name: "Penguins", ownerUid: reader.uid, grants: [{ uid: admin.uid, privilege: "READ" }] });
    const { did } = addDataset(db, {
      name: "penguins",
      ownerUid: reader.uid,
      grants: [{ uid: admin.uid, privilege: "READ" }],
    });

    expect(await lookUp(penguinsPath)).toMatchObject({ id: did, name: "penguins", access: "view" });
  });

  it("reads on, a page at a time, until it finds the name", async () => {
    for (let number = 1; number <= 24; number++) addDataset(db, { name: `a-${String(number).padStart(2, "0")}` });
    const { did } = addDataset(db, { name: "zebras" });
    const queries = recordSearches();

    expect(await lookUp({ ...penguinsPath, owner: admin.email, name: "zebras" })).toMatchObject({ id: did });
    expect(queries.map(query => query.get("start"))).toEqual(["0", "20"]);
  });

  it("finds a model with what it was made with and how it is saved", async () => {
    const { mid } = addModel(db, { name: "resnet", framework: "PyTorch", format: "safetensors" });

    expect(await lookUp({ kind: "model", owner: admin.email, name: "resnet", version: "v3" })).toMatchObject({
      kind: "model",
      id: mid,
      name: "resnet",
      framework: "PyTorch",
      format: "safetensors",
    });
  });

  it.each([
    [
      "a dataset of that name that the user may not read",
      () => addDataset(db, { name: "penguins", ownerUid: reader.uid }),
    ],
    ["one of that name of another owner's", () => addDataset(db, { name: "penguins", isPublic: true })],
    [
      "one of that name of another kind",
      () => addModel(db, { name: "penguins", ownerUid: reader.uid, isPublic: true }),
    ],
    ["nothing at all", () => undefined],
  ])("finds nothing where there is %s", async (_, seed) => {
    seed();

    expect(await lookUp(penguinsPath)).toBeNull();
  });

  it("finds only public ones, under the public key, for whoever is not signed in", async () => {
    localStorage.clear();
    const { did } = addDataset(db, { name: "penguins", ownerUid: reader.uid, isPublic: true });
    const queries = recordSearches("publicSearch");

    expect(await lookUp(penguinsPath, "guest")).toMatchObject({ id: did, access: "view" });
    expect(Object.fromEntries(queries[0])).toMatchObject({ resourceType: "dataset", owner: reader.email });
    expect(resourceLookupQuery(penguinsPath, "guest").queryKey.slice(0, 1)).toEqual(publicKey);
    // What the signed-in user may read goes with their sign-in, with the lists of its kind.
    expect(resourceLookupQuery(penguinsPath, "user").queryKey.slice(0, 3)).toEqual(resourceListKey("dataset"));
  });

  it("finds no private one of the owner's for whoever is not signed in", async () => {
    localStorage.clear();
    addDataset(db, { name: "penguins", ownerUid: reader.uid });

    expect(await lookUp(penguinsPath, "guest")).toBeNull();
  });

  it.each([
    ["refuses it", () => HttpResponse.json({ code: 403, message: "Not allowed" }, { status: 403 }), "Not allowed"],
    [
      "fails",
      () => HttpResponse.json({ code: 500, message: "The search is down" }, { status: 500 }),
      "The search is down",
    ],
    ["sends an answer that cannot be read", () => HttpResponse.text("{"), "could not be read"],
  ])("fails with why when the search %s", async (_, response, message) => {
    server.use(http.get("/api/dashboard/search", response));

    await expect(lookUp(penguinsPath)).rejects.toThrow(message);
  });

  it("stops at a page that brings nothing, though the search says there are more after it", async () => {
    let pages = 0;
    // An answer that is never the last, and brings nothing; the fiftieth is, should the lookup read on so far.
    server.use(http.get("/api/dashboard/search", () => HttpResponse.json({ results: [], more: ++pages < 50 })));

    expect(await lookUp(penguinsPath)).toBeNull();
    expect(pages).toBe(1);
  });

  it("stops asking the search when it is called off, as when whoever asked has gone", async () => {
    const asked: Request[] = [];
    server.use(
      http.get("/api/dashboard/search", async ({ request }) => {
        asked.push(request);
        await delay("infinite");
      })
    );
    const client = new QueryClient();
    const lookup = client.fetchQuery(resourceLookupQuery(penguinsPath, "user")).catch(() => "called off");
    await waitFor(() => expect(asked).toHaveLength(1));

    await client.cancelQueries();

    expect(await lookup).toBe("called off");
    expect(asked[0].signal.aborted).toBe(true);
  });
});

describe("versionListQuery", () => {
  /** The versions as a page reads them. */
  const versionsOf = (...[resource, reader]: Parameters<typeof versionListQuery>) =>
    new QueryClient().fetchQuery(versionListQuery(resource, reader));

  it("lists a dataset's versions newest first, each with its number, under the key its versions always had", async () => {
    const { did, versions } = addDataset(db, {
      name: "penguins",
      versions: [
        { name: "v1", files: { "penguins.csv": "" } },
        { name: "v2 - by island", files: { "penguins.csv": "" } },
      ],
    });
    const penguins = { kind: "dataset", id: did } as const;

    expect(await versionsOf(penguins)).toEqual([
      { id: versions[1].dvid, vno: 2, name: "v2 - by island", createdAt: versions[1].creationTime },
      { id: versions[0].dvid, vno: 1, name: "v1", createdAt: versions[0].creationTime },
    ]);
    expect(versionListQuery(penguins).queryKey).toEqual([...resourceKey(penguins), "versions"]);
  });

  it("lists a model's versions as a dataset's", async () => {
    const { mid, versions } = addModel(db, { name: "resnet", versions: [{ name: "v1" }, { name: "v2" }] });

    expect(await versionsOf({ kind: "model", id: mid })).toEqual([
      { id: versions[1].mvid, vno: 2, name: "v2", createdAt: versions[1].creationTime },
      { id: versions[0].mvid, vno: 1, name: "v1", createdAt: versions[0].creationTime },
    ]);
  });

  it("lists the versions of a public one for whoever is not signed in, under the public key", async () => {
    localStorage.clear();
    const { did, versions } = addDataset(db, {
      name: "penguins",
      ownerUid: reader.uid,
      isPublic: true,
      versions: [{ name: "v1", files: {} }],
    });
    const penguins = { kind: "dataset", id: did } as const;

    expect(await versionsOf(penguins, "guest")).toEqual([
      { id: versions[0].dvid, vno: 1, name: "v1", createdAt: versions[0].creationTime },
    ]);
    expect(versionListQuery(penguins, "guest").queryKey.slice(0, 1)).toEqual(publicKey);
  });

  it.each([
    ["one the user may not read", () => addDataset(db, { name: "penguins", ownerUid: reader.uid }).did, "no access"],
    ["one that is not there", () => 404, "Dataset 404 not found"],
  ])("fails with the server's message for %s", async (_, idOf, message) => {
    await expect(versionsOf({ kind: "dataset", id: idOf() })).rejects.toThrow(message);
  });

  it("fails with the server's message for a private one, for whoever is not signed in", async () => {
    localStorage.clear();
    const { mid } = addModel(db, { name: "resnet", ownerUid: reader.uid });

    await expect(versionsOf({ kind: "model", id: mid }, "guest")).rejects.toThrow("User has no access to this model");
  });

  it.each([
    [
      "fails",
      () => HttpResponse.json({ code: 500, message: "The file space is not mounted" }, { status: 500 }),
      "The file space is not mounted",
    ],
    ["sends an answer that cannot be read", () => HttpResponse.text("["), "could not be read"],
  ])("fails with why when the server %s", async (_, response, message) => {
    server.use(http.get("/api/dataset/:did/version/list", response));

    await expect(versionsOf({ kind: "dataset", id: addDataset(db, { name: "penguins" }).did })).rejects.toThrow(
      message
    );
  });
});

/** Records each request to the catalog that changes something, or that looks a user up: its method and its address. */
function recordCatalog(): string[] {
  const asked: string[] = [];
  server.events.on("request:start", ({ request }) => {
    const { pathname, search } = new URL(request.url);
    if (pathname.startsWith("/api/v1/")) asked.push(`${request.method} ${pathname}${search}`);
  });
  return asked;
}

describe("who a resource is shared with", () => {
  const accessOf = (resource: Parameters<typeof accessQuery>[0]) => new QueryClient().fetchQuery(accessQuery(resource));

  it("reads the owner, whether it is public, and everyone it is shared with, in the app's words", async () => {
    const { did } = addDataset(db, {
      name: "iris",
      isPublic: true,
      grants: [
        { uid: reader.uid, privilege: "WRITE" },
        { uid: newcomer.uid, privilege: "READ" },
      ],
    });

    expect(await accessOf({ kind: "dataset", id: did })).toEqual({
      owner: "texera",
      ownerName: "texera",
      isPublic: true,
      people: [
        { uid: newcomer.uid, email: newcomer.email, name: "newcomer", access: "view" },
        { uid: reader.uid, email: reader.email, name: "reader", access: "edit" },
      ],
    });
  });

  it("reads what follows a chat, and the chat that something made in one follows", async () => {
    const chat = addChat(db, { by: admin, title: "How many neurons are there?" });
    const { wid } = addWorkflow(db, { name: "Neuron count", createdIn: chat.id });

    expect(await accessOf({ kind: "conversation", id: chat.id })).toMatchObject({
      follows: [{ kind: "workflow", id: wid, name: "Neuron count" }],
    });
    expect(await accessOf({ kind: "workflow", id: wid })).toMatchObject({
      through: { kind: "conversation", id: chat.id, name: "How many neurons are there?" },
    });
    // Nothing follows a workflow, and a chat follows nothing.
    expect(await accessOf({ kind: "workflow", id: wid })).not.toHaveProperty("follows");
    expect(await accessOf({ kind: "conversation", id: chat.id })).not.toHaveProperty("through");
  });

  it.each([
    ["workflow", "workflows", () => addWorkflow(db, { name: "w" }).wid],
    ["dataset", "datasets", () => addDataset(db, { name: "d" }).did],
    ["model", "models", () => addModel(db, { name: "m" }).mid],
    ["conversation", "conversations", () => addChat(db, { by: admin }).id],
  ] as const)(
    "shares a %s by finding the account, then granting, and takes it back, under %s",
    async (kind, plural, add) => {
      const id = add();
      const asked = recordCatalog();

      await shareResource({ kind, id }, reader.email, "edit");

      expect(asked).toEqual([
        `GET /api/v1/users?email=${encodeURIComponent(reader.email)}`,
        `PUT /api/v1/${plural}/${id}/access/${reader.uid}`,
      ]);
      expect(db.resources.find(each => each.id === id)?.grants).toEqual([{ uid: reader.uid, privilege: "WRITE" }]);

      await unshareResource({ kind, id }, { uid: reader.uid });

      expect(asked.at(-1)).toBe(`DELETE /api/v1/${plural}/${id}/access/${reader.uid}`);
      expect(db.resources.find(each => each.id === id)?.grants).toEqual([]);
      server.events.removeAllListeners();
    }
  );

  it("says that no account has an email, and grants nothing", async () => {
    const { wid } = addWorkflow(db, { name: "w" });
    const asked = recordCatalog();

    const refused = shareResource({ kind: "workflow", id: wid }, "nobody@example.com", "view");

    await expect(refused).rejects.toMatchObject({
      status: 404,
      message: "No Texera account has the email nobody@example.com.",
    });
    await expect(refused).rejects.toBeInstanceOf(ApiError);
    expect(asked).toEqual(["GET /api/v1/users?email=nobody%40example.com"]);
    server.events.removeAllListeners();
  });

  it("makes a resource public and private again, which only its owner may", async () => {
    const { wid } = addWorkflow(db, { name: "Iris", grants: [{ uid: reader.uid, privilege: "WRITE" }] });
    const iris = { kind: "workflow", id: wid } as const;

    await setPublic(iris, true);
    expect((await accessOf(iris)).isPublic).toBe(true);
    await setPublic(iris, false);
    expect((await accessOf(iris)).isPublic).toBe(false);

    signInAs(reader);
    await expect(setPublic(iris, true)).rejects.toMatchObject({
      status: 403,
      message: "You need to own access to the workflow Iris.",
    });
  });

  it("gives a resource another name, which someone who may only read it may not", async () => {
    const chat = addChat(db, { by: admin, grants: [{ uid: reader.uid, privilege: "READ" }] });

    await renameResource({ kind: "conversation", id: chat.id }, "  Neurons by region ");
    expect(db.conversations[0].name).toBe("Neurons by region");

    await expect(renameResource({ kind: "conversation", id: chat.id }, " ")).rejects.toThrow(
      "A resource needs a name."
    );
    signInAs(reader);
    await expect(renameResource({ kind: "conversation", id: chat.id }, "Mine")).rejects.toMatchObject({
      status: 403,
      message: "You need edit access to the conversation Neurons by region.",
    });
  });

  it("does not find what the user may not read, as it does not find what is not there", async () => {
    const { wid } = addWorkflow(db, { name: "Theirs", ownerUid: reader.uid });

    await expect(accessOf({ kind: "workflow", id: wid })).rejects.toMatchObject({
      status: 404,
      message: `No resource ${wid}.`,
    });
    await expect(accessOf({ kind: "workflow", id: 404 })).rejects.toMatchObject({ status: 404 });
    // A dataset's id is not a workflow's.
    const { did } = addDataset(db, { name: "iris" });
    await expect(accessOf({ kind: "workflow", id: did })).rejects.toThrow(`No workflow ${did}.`);
  });

  it.each([
    ["fails", () => HttpResponse.json({ code: "failed", message: "The catalog is down" }, { status: 500 }), 500],
    ["cannot be reached", () => HttpResponse.error(), 0],
    ["sends an answer that cannot be read", () => HttpResponse.text("{"), 200],
  ])("fails with an error that says its status when the catalog %s", async (_, response, status) => {
    server.use(http.get("/api/v1/datasets/12/access", response));

    const failed = await accessOf({ kind: "dataset", id: 12 }).catch((error: unknown) => error);

    expect(failed).toBeInstanceOf(ApiError);
    expect(failed).toMatchObject({ status });
  });

  it("ends the sign-in when the catalog no longer accepts its token", async () => {
    server.use(http.get("/api/v1/datasets/12/access", () => new HttpResponse(null, { status: 401 })));

    await expect(accessOf({ kind: "dataset", id: 12 })).rejects.toMatchObject({ status: 401 });

    expect(getSignedInUser()).toBeNull();
  });

  it("sends the sign-in's token with every call", async () => {
    const { wid } = addWorkflow(db, { name: "w" });
    let sent: string | null = null;
    server.events.on("request:start", ({ request }) => {
      sent = request.headers.get("Authorization");
    });

    await accessOf({ kind: "workflow", id: wid });

    expect(sent).toBe(`Bearer ${getSignedInUser()!.token}`);
    server.events.removeAllListeners();
  });
});

describe("where a resource came from", () => {
  /** Bob's chat, the workflow it made, and one he made by hand: the reader is "Alice". */
  function chatThatMadeAWorkflow() {
    const chat = addChat(db, { by: admin, title: "How many neurons are there?" });
    const made = addWorkflow(db, { name: "Neuron count", createdIn: chat.id });
    const byHand = addWorkflow(db, { name: "By hand" });
    return { chat, made, byHand, ref: { kind: "conversation", id: chat.id, name: "How many neurons are there?" } };
  }

  it("lists a workflow that reached the user through a chat, marked with the chat, until the chat is taken back", async () => {
    const { chat, made, ref } = chatThatMadeAWorkflow();
    signInAs(reader);
    // Before the chat is shared the other person has neither.
    expect((await search({ kind: "workflow" })).resources).toEqual([]);

    // The owner shares the chat, and nothing else.
    signInAs(admin);
    await shareResource({ kind: "conversation", id: chat.id }, reader.email, "edit");

    signInAs(reader);
    expect((await search({ kind: "workflow" })).resources).toEqual([
      expect.objectContaining({ id: made.wid, name: "Neuron count", access: "edit", sharedThrough: ref }),
    ]);

    signInAs(admin);
    await unshareResource({ kind: "conversation", id: chat.id }, { uid: reader.uid });

    signInAs(reader);
    expect((await search({ kind: "workflow" })).resources).toEqual([]);
  });

  it("gives the chat's level and no more: someone the chat is shared with to read only reads what it made", async () => {
    const { chat, made } = chatThatMadeAWorkflow();
    db.resources.find(each => each.id === chat.id)!.grants = [{ uid: reader.uid, privilege: "READ" }];
    signInAs(reader);

    expect((await search({ kind: "workflow" })).resources).toEqual([
      expect.objectContaining({ id: made.wid, access: "view" }),
    ]);
  });

  it("marks nothing that is shared with the user itself, or that is theirs", async () => {
    const { chat, made, byHand } = chatThatMadeAWorkflow();
    for (const { wid } of [made, byHand]) {
      db.resources.find(each => each.id === wid)!.grants = [{ uid: reader.uid, privilege: "WRITE" }];
    }
    db.resources.find(each => each.id === chat.id)!.grants = [{ uid: reader.uid, privilege: "READ" }];
    signInAs(reader);

    const listed = (await search({ kind: "workflow" })).resources;

    expect(listed.map(({ name, access }) => [name, access])).toEqual([
      ["Neuron count", "edit"],
      ["By hand", "edit"],
    ]);
    expect(listed.every(resource => resource.sharedThrough === undefined)).toBe(true);
    // The owner's own list says nothing of a chat either: the workflow is theirs.
    signInAs(admin);
    expect((await search({ kind: "workflow" })).resources.every(each => each.sharedThrough === undefined)).toBe(true);
  });

  it("asks the catalog only about a list that holds something of someone else's", async () => {
    chatThatMadeAWorkflow();
    const asked = recordCatalog();

    await search({ kind: "workflow" });
    expect(asked).toEqual([]);

    addWorkflow(db, { name: "Theirs", ownerUid: reader.uid, grants: [{ uid: admin.uid, privilege: "READ" }] });
    await search({ kind: "workflow" });
    expect(asked).toEqual(["GET /api/v1/workflows?shared=true&limit=200"]);
    server.events.removeAllListeners();
  });

  it.each([
    ["fails", () => HttpResponse.json({ code: "failed", message: "The catalog is down" }, { status: 500 })],
    ["cannot be reached", () => HttpResponse.error()],
    ["sends an answer that cannot be read", () => HttpResponse.text("{")],
  ])("lists the resources all the same when the catalog %s", async (_, response) => {
    const { chat, made } = chatThatMadeAWorkflow();
    db.resources.find(each => each.id === chat.id)!.grants = [{ uid: reader.uid, privilege: "WRITE" }];
    server.use(http.get("/api/v1/workflows", response));
    signInAs(reader);

    expect((await search({ kind: "workflow" })).resources).toEqual([
      {
        kind: "workflow",
        id: made.wid,
        name: "Neuron count",
        description: "",
        owner: "texera",
        createdAt: nov12,
        changedAt: nov12,
        isPublic: false,
        access: "edit",
      },
    ]);
  });

  it("reads every page the catalog has of what is shared with the user", async () => {
    const chat = addChat(db, { by: admin, title: "Many", grants: [{ uid: reader.uid, privilege: "READ" }] });
    for (let number = 1; number <= 201; number++) addWorkflow(db, { name: `w-${number}`, createdIn: chat.id });
    const asked = recordCatalog();
    signInAs(reader);

    const { resources } = await search({ kind: "workflow", orderBy: "NameAsc" });

    expect(resources).toHaveLength(20);
    expect(resources.every(resource => resource.sharedThrough?.id === chat.id)).toBe(true);
    expect(asked).toEqual([
      "GET /api/v1/workflows?shared=true&limit=200",
      "GET /api/v1/workflows?shared=true&limit=200&cursor=200",
    ]);
    server.events.removeAllListeners();
  });

  it("says of one resource the chat that made it, and the chat it reached the user through", async () => {
    const { chat, made, byHand, ref } = chatThatMadeAWorkflow();
    db.resources.find(each => each.id === chat.id)!.grants = [{ uid: reader.uid, privilege: "WRITE" }];

    expect(await provenanceOf({ kind: "workflow", id: made.wid })).toEqual({ createdIn: ref, access: "owner" });
    expect(await provenanceOf({ kind: "workflow", id: byHand.wid })).toEqual({ access: "owner" });

    signInAs(reader);
    expect(await provenanceOf({ kind: "workflow", id: made.wid })).toEqual({
      createdIn: ref,
      sharedThrough: ref,
      access: "edit",
    });
  });

  it("says the project a resource is in, and the project it reached the user through", async () => {
    const lab = addProject(db, { name: "Lab", grants: [{ uid: reader.uid, privilege: "READ" }] });
    const { wid } = addWorkflow(db, { name: "Screening", project: lab.rid });
    const project = { kind: "project", id: lab.rid, name: "Lab" };

    expect(await provenanceOf({ kind: "workflow", id: wid })).toEqual({ project, access: "owner" });

    signInAs(reader);
    expect(await provenanceOf({ kind: "workflow", id: wid })).toEqual({
      project,
      sharedThrough: project,
      access: "view",
    });
  });

  it("says nothing of a resource the catalog cannot tell of", async () => {
    expect(await provenanceOf({ kind: "workflow", id: 404 })).toEqual({});
    server.use(http.get("/api/v1/datasets/12", () => HttpResponse.error()));
    expect(await provenanceOf({ kind: "dataset", id: 12 })).toEqual({});
  });
});
