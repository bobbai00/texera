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

import { afterEach, describe, expect, mock, spyOn, test } from "bun:test";
import { env } from "../config/env";
import {
  createComputingUnit,
  engineMemoryOf,
  listComputingUnits,
  listFiles,
  listResources,
  listVersions,
  readFileStart,
  ServiceError,
  warehouseFor,
} from "./resource-api";

const TOKEN = "tok-123";
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

/** Answers each request by the path it asks, and remembers what was asked. */
function backend(routes: Record<string, (init: RequestInit) => Response>) {
  const asked: { path: string; init: RequestInit }[] = [];
  spyOn(globalThis, "fetch").mockImplementation((async (url: URL | string, init: RequestInit = {}) => {
    const { pathname } = new URL(String(url));
    asked.push({ path: pathname, init });
    const route = routes[pathname];
    return route ? route(init) : new Response("no such route", { status: 404 });
  }) as any);
  return asked;
}

afterEach(() => {
  mock.restore();
});

describe("listResources", () => {
  test("lists the user's models through the gateway, each with its newest version and that version's path", async () => {
    const asked = backend({
      "/api/model/list": () =>
        json([
          {
            model: {
              mid: 26,
              name: "Onset-risk",
              description: "Who develops it",
              repositoryName: "model-26",
              framework: "sklearn",
              format: "joblib",
            },
            ownerEmail: "alice@example.com",
          },
          {
            model: { mid: 27, name: "Empty", description: null, repositoryName: "model-27" },
            ownerEmail: "bob@example.com",
          },
        ]),
      "/api/model/26/version/list": () =>
        json([
          { mvid: 1, name: "v1 - first", versionHash: "aaa", creationTime: 10 },
          { mvid: 2, name: "v2 - refit, on more", versionHash: "bbb", creationTime: 20 },
        ]),
      "/api/model/27/version/list": () => json([]),
    });

    expect(await listResources(TOKEN, "model")).toEqual([
      {
        kind: "model",
        id: 26,
        name: "Onset-risk",
        ownerEmail: "alice@example.com",
        repositoryName: "model-26",
        description: "Who develops it",
        framework: "sklearn",
        format: "joblib",
        version: "v2 - refit, on more",
        path: "/model/alice@example.com/Onset-risk/v2 - refit, on more",
      },
      { kind: "model", id: 27, name: "Empty", ownerEmail: "bob@example.com", repositoryName: "model-27" },
    ]);
    expect(String(new URL(env.TEXERA_GATEWAY_ENDPOINT).origin)).toBeTruthy();
    expect(asked[0].init.headers).toMatchObject({ Authorization: `Bearer ${TOKEN}` });
  });

  test("fails with the service's answer when the list is refused", async () => {
    backend({ "/api/dataset/list": () => new Response("Unauthorized", { status: 401 }) });

    const failure = await listResources(TOKEN, "dataset").catch(error => error);

    expect(failure).toBeInstanceOf(ServiceError);
    expect((failure as ServiceError).status).toBe(401);
  });
});

describe("listVersions", () => {
  test("gives a dataset's versions newest first, each with the commit its files are read by", async () => {
    backend({
      "/api/dataset/5/version/list": () =>
        json([
          { dvid: 1, name: "v1", versionHash: "old", creationTime: 1 },
          { dvid: 2, name: "v2", versionHash: "new", creationTime: 2 },
        ]),
    });

    expect(await listVersions(TOKEN, "dataset", 5)).toEqual([
      { id: 2, name: "v2", hash: "new", createdAt: 2 },
      { id: 1, name: "v1", hash: "old", createdAt: 1 },
    ]);
  });
});

describe("listFiles", () => {
  test("gives every file of a version with its path in the version, folders walked", async () => {
    backend({
      "/api/dataset/5/version/2/rootFileNodes": () =>
        json({
          fileNodes: [
            { name: "README.md", type: "file", size: 12 },
            {
              name: "islands",
              type: "directory",
              children: [
                { name: "biscoe.csv", type: "file", size: 300 },
                { name: "deep", type: "directory", children: [{ name: "dream.csv", type: "file" }] },
              ],
            },
          ],
        }),
    });

    expect(await listFiles(TOKEN, "dataset", 5, 2)).toEqual([
      { path: "README.md", size: 12 },
      { path: "islands/biscoe.csv", size: 300 },
      { path: "islands/deep/dream.csv" },
    ]);
  });
});

describe("readFileStart", () => {
  test("reads a range through the File Service's storage proxy, with the user's token as the credential", async () => {
    const fetchSpy = spyOn(globalThis, "fetch").mockResolvedValue(
      new Response("a,b\n1,2\n", { status: 206, headers: { "content-range": "bytes 0-7/8000" } })
    );

    const start = await readFileStart(TOKEN, "dataset-5", "c0ffee", "by island/biscoe.csv", 8);

    expect(start).toEqual({ text: "a,b\n1,2\n", size: 8000, truncated: true, binary: false });
    const [url, init] = fetchSpy.mock.calls[0] as [URL, RequestInit];
    expect(String(url)).toBe(`${new URL(env.FILE_SERVICE_ENDPOINT).origin}/dataset-5/c0ffee/by%20island/biscoe.csv`);
    expect(init.headers).toEqual({ Authorization: `AWS ${TOKEN}:agent`, Range: "bytes=0-7" });
  });

  test("gives a file shorter than the range whole", async () => {
    spyOn(globalThis, "fetch").mockResolvedValue(new Response("# Notes\n", { status: 200 }));

    expect(await readFileStart(TOKEN, "model-1", "abc", "README.md", 4000)).toEqual({
      text: "# Notes\n",
      size: 8,
      truncated: false,
      binary: false,
    });
  });

  test("says of a file that is not text only that it is not", async () => {
    spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(new Uint8Array([0x80, 0x04, 0x00, 0x01]), {
        status: 206,
        headers: { "content-range": "bytes 0-3/3505" },
      })
    );

    expect(await readFileStart(TOKEN, "model-1", "abc", "model.joblib", 4)).toEqual({
      text: "",
      size: 3505,
      truncated: true,
      binary: true,
    });
  });

  test("fails for a file the proxy does not give, as one of a repository the user may not read", async () => {
    spyOn(globalThis, "fetch").mockResolvedValue(new Response("no read access", { status: 403 }));

    expect(readFileStart(TOKEN, "dataset-9", "abc", "secret.csv", 100)).rejects.toThrow(
      "Reading secret.csv failed (403)"
    );
  });
});

describe("computing units", () => {
  const listed = [
    {
      computingUnit: { cuid: 4, name: "Local unit", type: "local", resource: '{"cpuLimit":"NaN","memoryLimit":"NaN"}' },
      status: "Running",
      isOwner: true,
    },
    {
      computingUnit: { cuid: 9, name: "Big one", type: "kubernetes", resource: '{"cpuLimit":"4","memoryLimit":"8Gi"}' },
      status: "Pending",
      isOwner: false,
    },
  ];

  test("lists the user's units with their status, and their limits where they have them", async () => {
    backend({ "/api/computing-unit": () => json(listed) });

    expect(await listComputingUnits(TOKEN)).toEqual([
      { id: 4, name: "Local unit", status: "Running", type: "local", isOwner: true },
      { id: 9, name: "Big one", status: "Pending", type: "kubernetes", isOwner: false, cpu: "4", memory: "8Gi" },
    ]);
  });

  test("makes a unit that stands for the deployment's one engine where units are not a cluster's", async () => {
    const asked = backend({ "/api/computing-unit/create": () => json(listed[0]) });

    expect(await createComputingUnit(TOKEN, { name: "Local unit", type: "local" })).toMatchObject({ id: 4 });

    expect(JSON.parse(asked[0].init.body as string)).toEqual({
      unitType: "local",
      name: "Local unit",
      cpuLimit: "NaN",
      memoryLimit: "NaN",
      gpuLimit: "NaN",
      jvmMemorySize: "NaN",
      shmSize: "NaN",
      uri: env.WORKFLOW_EXECUTION_SERVICE_ENDPOINT,
    });
  });

  test("makes a cluster's unit with the CPUs and the memory asked for", async () => {
    const asked = backend({ "/api/computing-unit/create": () => json(listed[1]) });

    await createComputingUnit(TOKEN, { name: "Big one", type: "kubernetes", cpu: "4", memory: "8Gi" });

    // Every field is one the service takes: it makes no cluster unit whose engine or shared memory is not a size.
    expect(JSON.parse(asked[0].init.body as string)).toEqual({
      unitType: "kubernetes",
      name: "Big one",
      cpuLimit: "4",
      memoryLimit: "8Gi",
      gpuLimit: "0",
      jvmMemorySize: "2G",
      shmSize: "64Mi",
      uri: "",
    });
  });

  test("gives the engine of a cluster's unit 1G of a gibibyte or less, and 2G of more", () => {
    expect(["512Mi", "1Gi", "1536Mi", "2Gi", "16Gi"].map(engineMemoryOf)).toEqual(["1G", "1G", "1G", "2G", "2G"]);
  });
});

describe("warehouseFor", () => {
  test("gives none where the deployment keeps no warehouses", async () => {
    backend({ "/api/warehouse/status": () => json({ enabled: false, warehouses: [] }) });

    expect(await warehouseFor(TOKEN)).toBeUndefined();
  });

  test("gives the user's first warehouse", async () => {
    backend({ "/api/warehouse/status": () => json({ enabled: true, warehouses: [{ whid: 2 }, { whid: 5 }] }) });

    expect(await warehouseFor(TOKEN)).toBe(2);
  });

  test("makes one for a user who has none, where executions need one", async () => {
    let made = false;
    const asked = backend({
      "/api/warehouse/status": () => json({ enabled: true, warehouses: made ? [{ whid: 7 }] : [] }),
      "/api/warehouse": () => {
        made = true;
        return json({ whid: 7 });
      },
    });

    expect(await warehouseFor(TOKEN)).toBe(7);
    expect(asked.map(each => each.path)).toEqual(["/api/warehouse/status", "/api/warehouse", "/api/warehouse/status"]);
  });
});
