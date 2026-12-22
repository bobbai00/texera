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

// An external resource, and a version of a dataset or a model, as the agent reads them at the catalog: asked over HTTP
// of a stand-in for the catalog that follows the catalog's rules, through the real generated client.

import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { env } from "../config/env";
import { StubCatalog, tokenOf } from "../testing/stub-catalog";
import { readExternalResource, readVersion } from "./catalog-api";

const alice = tokenOf(3, "Alice");
const bob = tokenOf(4, "Bob");
const commit = "4bd7d1c2e5a0b1f3c6d9e8a7b6c5d4e3f2a1b0c9";

describe("readExternalResource", () => {
  let catalog: StubCatalog;
  const gateway = env.TEXERA_GATEWAY_ENDPOINT;

  beforeAll(() => {
    catalog = new StubCatalog();
    env.TEXERA_GATEWAY_ENDPOINT = catalog.url;
  });
  afterAll(() => {
    env.TEXERA_GATEWAY_ENDPOINT = gateway;
    catalog.stop();
  });
  afterEach(() => {
    catalog.requests.length = 0;
    catalog.failing = () => undefined;
  });

  test("reads one the person may read, in their name: its name and the commit it is pinned at", async () => {
    const rid = catalog.addExternalResource(alice, {
      name: "brainglobe-utils",
      url: "https://github.com/brainglobe/brainglobe-utils",
      revision: commit,
      fileCount: 120,
    });
    catalog.share(rid, bob, "READ");

    const read = await readExternalResource(bob, rid);

    expect(read).toMatchObject({
      rid,
      kind: "external-resource",
      name: "brainglobe-utils",
      provider: "github",
      url: "https://github.com/brainglobe/brainglobe-utils",
      revision: commit,
      fileCount: 120,
      accessLevel: "READ",
    });
    expect(catalog.requests).toEqual([
      { method: "GET", path: `/external-resources/${rid}`, by: "Bob", body: undefined },
    ]);
  });

  test("refuses, in the catalog's words, one the person may not read, and a rid of another kind", async () => {
    const theirs = catalog.addExternalResource(alice, {
      name: "private-tools",
      url: "https://github.com/a/b",
      revision: commit,
    });
    const chat = catalog.start(bob);

    await expect(readExternalResource(bob, theirs)).rejects.toThrow(`No resource ${theirs}.`);
    await expect(readExternalResource(bob, 999)).rejects.toThrow("No resource 999.");
    await expect(readExternalResource(bob, chat)).rejects.toThrow(`No external resource ${chat}.`);
    await expect(readExternalResource(undefined, theirs)).rejects.toThrow(
      "Credentials are required to access this resource."
    );
  });

  test("says what failed when the catalog fails or cannot be reached", async () => {
    const rid = catalog.addExternalResource(alice, {
      name: "tools",
      url: "https://github.com/a/tools",
      revision: commit,
    });
    catalog.failing = () => 503;

    await expect(readExternalResource(alice, rid)).rejects.toThrow("The catalog answered 503.");

    env.TEXERA_GATEWAY_ENDPOINT = "http://127.0.0.1:9";
    try {
      await expect(readExternalResource(alice, rid)).rejects.toThrow("The catalog could not be reached: ");
    } finally {
      env.TEXERA_GATEWAY_ENDPOINT = catalog.url;
    }
  });
});

describe("readVersion", () => {
  let catalog: StubCatalog;
  const gateway = env.TEXERA_GATEWAY_ENDPOINT;

  beforeAll(() => {
    catalog = new StubCatalog();
    env.TEXERA_GATEWAY_ENDPOINT = catalog.url;
  });
  afterAll(() => {
    env.TEXERA_GATEWAY_ENDPOINT = gateway;
    catalog.stop();
  });
  afterEach(() => {
    catalog.requests.length = 0;
    catalog.failing = () => undefined;
  });

  test("reads a version of a dataset the person may read, in their name, by the resource's kind", async () => {
    const rid = catalog.addVersioned(alice, { kind: "dataset", name: "fruit", versions: 3 });
    catalog.share(rid, bob, "READ");

    expect(await readVersion(bob, rid, 3)).toMatchObject({ rid, vno: 3 });
    expect(catalog.requests).toEqual([
      { method: "GET", path: `/resources/${rid}`, by: "Bob", body: undefined },
      { method: "GET", path: `/datasets/${rid}/versions/3`, by: "Bob", body: undefined },
    ]);
  });

  test("reads a version of a model by the models' path", async () => {
    const rid = catalog.addVersioned(alice, { kind: "model", name: "onset-risk", versions: 1 });

    expect(await readVersion(alice, rid, 1)).toMatchObject({ rid, vno: 1 });
    expect(catalog.requests.at(-1)?.path).toBe(`/models/${rid}/versions/1`);
  });

  test("refuses, in the catalog's words, a version that is not there and one of a resource the person may not read", async () => {
    const rid = catalog.addVersioned(alice, { kind: "dataset", name: "fruit", versions: 3 });

    await expect(readVersion(alice, rid, 4)).rejects.toThrow("The dataset fruit has no version 4.");
    await expect(readVersion(bob, rid, 3)).rejects.toThrow(`No resource ${rid}.`);
    await expect(readVersion(alice, 999, 1)).rejects.toThrow("No resource 999.");
  });

  test("refuses a resource of another kind than a dataset or a model, asking for no version of it", async () => {
    const tools = catalog.addExternalResource(alice, {
      name: "tools",
      url: "https://github.com/a/tools",
      revision: commit,
    });

    await expect(readVersion(alice, tools, 1)).rejects.toThrow(`Resource ${tools} is not a dataset or a model.`);
    expect(catalog.requests.map(request => request.path)).toEqual([`/resources/${tools}`]);
  });

  test("says what failed when the catalog fails", async () => {
    const rid = catalog.addVersioned(alice, { kind: "dataset", name: "fruit", versions: 1 });
    catalog.failing = request => (request.path.includes("/versions/") ? 503 : undefined);

    await expect(readVersion(alice, rid, 1)).rejects.toThrow("The catalog answered 503.");
  });
});
