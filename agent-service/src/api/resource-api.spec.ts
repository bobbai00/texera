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
  getResource,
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
  }) as unknown as typeof fetch);
  return asked;
}

afterEach(() => {
  mock.restore();
});

describe("listResources", () => {
  test("lists the user's models through the gateway, each with its newest version by its vno and its name", async () => {
    const asked = backend({
      "/api/model/list": () =>
        json([
          {
            model: {
              mid: 26,
              name: "Onset-risk",
              description: "Who develops it",
              framework: "sklearn",
              format: "joblib",
            },
            ownerEmail: "alice@example.com",
          },
          {
            model: { mid: 27, name: "Empty", description: null },
            ownerEmail: "bob@example.com",
          },
        ]),
      "/api/model/26/version/list": () =>
        json([
          { mvid: 1, vno: 1, name: "v1 - first", creationTime: 10 },
          { mvid: 2, vno: 2, name: "v2 - refit, on more", creationTime: 20 },
        ]),
      "/api/model/27/version/list": () => json([]),
    });

    expect(await listResources(TOKEN, "model")).toEqual([
      {
        kind: "model",
        id: 26,
        name: "Onset-risk",
        ownerEmail: "alice@example.com",
        description: "Who develops it",
        framework: "sklearn",
        format: "joblib",
        version: "v2 - refit, on more",
        vno: 2,
      },
      { kind: "model", id: 27, name: "Empty", ownerEmail: "bob@example.com" },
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

describe("getResource", () => {
  test("gives one dataset by its rid, as the user may read it, with its versions, newest first", async () => {
    const asked = backend({
      "/api/dataset/5": () =>
        json({ dataset: { did: 5, name: "Penguins", description: "Three islands" }, ownerEmail: "alice@example.com" }),
      "/api/dataset/5/version/list": () =>
        json([
          { dvid: 8, vno: 1, name: "v1", creationTime: 1 },
          { dvid: 9, vno: 2, name: "v2", creationTime: 2 },
        ]),
    });

    expect(await getResource(TOKEN, "dataset", 5)).toEqual({
      resource: {
        kind: "dataset",
        id: 5,
        name: "Penguins",
        ownerEmail: "alice@example.com",
        description: "Three islands",
        version: "v2",
        vno: 2,
      },
      versions: [
        { id: 9, vno: 2, name: "v2", createdAt: 2 },
        { id: 8, vno: 1, name: "v1", createdAt: 1 },
      ],
    });
    // The versions are asked for once, for the newest and for the list alike.
    expect(asked.map(each => each.path)).toEqual(["/api/dataset/5", "/api/dataset/5/version/list"]);
    expect(asked[0].init.headers).toMatchObject({ Authorization: `Bearer ${TOKEN}` });
  });

  test("fails with the service's answer for one the user may not read", async () => {
    backend({ "/api/model/9": () => new Response("You do not have access to this model.", { status: 403 }) });

    await expect(getResource(TOKEN, "model", 9)).rejects.toThrow(
      "/model/9 failed (403): You do not have access to this model."
    );
  });
});

describe("listVersions", () => {
  test("gives a dataset's versions newest first, each with its vno, which a workflow reads it by, and its name", async () => {
    backend({
      "/api/dataset/5/version/list": () =>
        json([
          { dvid: 1, vno: 1, name: "v1", creationTime: 1 },
          { dvid: 2, vno: 2, name: "v2", creationTime: 2 },
        ]),
    });

    expect(await listVersions(TOKEN, "dataset", 5)).toEqual([
      { id: 2, vno: 2, name: "v2", createdAt: 2 },
      { id: 1, vno: 1, name: "v1", createdAt: 1 },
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
  const gateway = new URL(env.TEXERA_GATEWAY_ENDPOINT).origin;
  const penguins = { kind: "dataset" as const, name: "Penguins", ownerEmail: "alice@example.com" };
  const onsetRisk = { kind: "model" as const, name: "Onset-risk", ownerEmail: "alice@example.com" };
  /** The path the File Service names the file by: its owner's email, the dataset's name, the version's and the file's. */
  const biscoe = "/dataset/alice@example.com/Penguins/v2 - by island/by island/biscoe.csv";

  /**
   * The File Service behind the gateway: it gives a link to a file to whoever asks with a token, and the bytes of
   * the file to whoever asks with the link. `download` answers the link; what was asked is remembered.
   */
  function fileService(download: (init: RequestInit) => Response, link = "/api/dataset/download?token=l1nk.t0k3n") {
    const asked: { url: URL; init: RequestInit }[] = [];
    spyOn(globalThis, "fetch").mockImplementation((async (url: URL | string, init: RequestInit = {}) => {
      const requested = new URL(String(url));
      asked.push({ url: requested, init });
      if (requested.pathname.endsWith("/presign-download")) return json({ presignedUrl: link });
      if (requested.pathname.endsWith("/download")) return download(init);
      return new Response("no such route", { status: 404 });
    }) as unknown as typeof fetch);
    return asked;
  }

  test("asks the File Service for a link to the file as the user, and reads a range by the link alone", async () => {
    const asked = fileService(
      () => new Response("a,b\n1,2\n", { status: 206, headers: { "content-range": "bytes 0-7/8000" } })
    );

    const start = await readFileStart(TOKEN, penguins, "v2 - by island", "by island/biscoe.csv", 8);

    expect(start).toEqual({ text: "a,b\n1,2\n", size: 8000, truncated: true, binary: false });
    expect(asked).toHaveLength(2);
    // The link is asked for through the gateway, with the user's token and the path the File Service gives the file
    // by, made of the dataset's owner and name, the version's name and the file's path in the version.
    const [link, download] = asked;
    expect(link.url.origin + link.url.pathname).toBe(`${gateway}/api/dataset/presign-download`);
    expect(link.init.headers).toEqual({ Authorization: `Bearer ${TOKEN}` });
    // The service decodes the path once more than a request's parameters are, so it is sent encoded twice.
    expect(link.url.searchParams.get("filePath")).toBe(encodeURIComponent(biscoe));
    // The link is the service's own, relative to its origin: followed at the gateway, with the range, and without
    // the user's token, which the link's token stands in for.
    expect(String(download.url)).toBe(`${gateway}/api/dataset/download?token=l1nk.t0k3n`);
    expect(download.init.headers).toEqual({ Range: "bytes=0-7" });
  });

  test("names a file whose name has a plus or a percent sign as it is, which one encoding would not", async () => {
    const asked = fileService(() => new Response("a\n", { status: 206, headers: { "content-range": "bytes 0-1/2" } }));

    await readFileStart(TOKEN, penguins, "v1", "100% a+b.csv", 100);

    // What the service reads after decoding twice: the request's parameter, and then the path in it.
    const odd = "/dataset/alice@example.com/Penguins/v1/100% a+b.csv";
    const once = asked[0].url.searchParams.get("filePath")!;
    expect(once).not.toBe(odd);
    expect(decodeURIComponent(once)).toBe(odd);
  });

  test("asks for a model's file where models are", async () => {
    const asked = fileService(
      () => new Response("# Notes\n", { status: 206, headers: { "content-range": "bytes 0-7/8" } }),
      "/api/model/download?token=m0d3l"
    );

    await readFileStart(TOKEN, onsetRisk, "v1", "README.md", 4000);

    expect(asked.map(each => each.url.pathname)).toEqual(["/api/model/presign-download", "/api/model/download"]);
    expect(decodeURIComponent(asked[0].url.searchParams.get("filePath")!)).toBe(
      "/model/alice@example.com/Onset-risk/v1/README.md"
    );
  });

  test("gives a file shorter than the range whole", async () => {
    // The part there is of the range asked for, as the File Service answers it.
    fileService(() => new Response("# Notes\n", { status: 206, headers: { "content-range": "bytes 0-7/8" } }));

    expect(await readFileStart(TOKEN, onsetRisk, "v1", "README.md", 4000)).toEqual({
      text: "# Notes\n",
      size: 8,
      truncated: false,
      binary: false,
    });
  });

  test("reads a file answered without a range as the whole of it", async () => {
    fileService(() => new Response("# Notes\n", { status: 200 }));

    expect(await readFileStart(TOKEN, onsetRisk, "v1", "README.md", 4000)).toEqual({
      text: "# Notes\n",
      size: 8,
      truncated: false,
      binary: false,
    });
  });

  test("reads an empty file as nothing: it has no first byte for a range to name", async () => {
    fileService(
      () =>
        new Response("The file has 0 bytes, and none of those the request asked for.", {
          status: 416,
          headers: { "content-range": "bytes */0" },
        })
    );

    expect(await readFileStart(TOKEN, penguins, "v1", "empty.csv", 100)).toEqual({
      text: "",
      size: 0,
      truncated: false,
      binary: false,
    });
  });

  test("says of a file that is not text only that it is not", async () => {
    fileService(
      () =>
        new Response(new Uint8Array([0x80, 0x04, 0x00, 0x01]), {
          status: 206,
          headers: { "content-range": "bytes 0-3/3505" },
        })
    );

    expect(await readFileStart(TOKEN, onsetRisk, "v1", "model.joblib", 4)).toEqual({
      text: "",
      size: 3505,
      truncated: true,
      binary: true,
    });
  });

  test("fails for a file the user is given no link to, as one of a dataset they may not read, and asks no further", async () => {
    const payroll = { kind: "dataset" as const, name: "Payroll", ownerEmail: "bob@example.com" };
    const fetchSpy = spyOn(globalThis, "fetch").mockResolvedValue(
      new Response('{"code":403,"message":"You do not have access to this dataset."}', { status: 403 })
    );

    const failure = await readFileStart(TOKEN, payroll, "v1", "secret.csv", 100).catch(error => error);

    expect(failure).toBeInstanceOf(ServiceError);
    expect((failure as ServiceError).status).toBe(403);
    // The file is named by the dataset, the version and the file, as whoever asked named it: the agent is told no
    // path, which it could write into a workflow.
    expect((failure as ServiceError).message).toBe(
      'Reading secret.csv of Payroll "v1" failed (403): you may not read it'
    );
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  test("fails for a file the version does not have, in words that name no path, though the service's name one", async () => {
    // As the File Service answers it (ResourceUploadService): by the path it was asked with, the owner's email in it.
    const spy = spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(`{"code":404,"message":"File '${biscoe}' not found"}`, { status: 404 })
    );

    const failure = await readFileStart(TOKEN, penguins, "v2 - by island", "by island/biscoe.csv", 100).catch(
      error => error
    );

    expect((failure as ServiceError).message).toBe(
      'Reading by island/biscoe.csv of Penguins "v2 - by island" failed (404): the version has no such file'
    );
    expect((failure as ServiceError).message).not.toContain(penguins.ownerEmail);
    expect(spy).toHaveBeenCalledTimes(1);
  });

  test("fails when the link no longer reads the file, as when its version was deleted meanwhile", async () => {
    fileService(() => new Response(`{"code":404,"message":"File '${biscoe}' not found"}`, { status: 404 }));

    const failure = await readFileStart(TOKEN, penguins, "v2 - by island", "by island/biscoe.csv", 100).catch(
      error => error
    );

    expect((failure as ServiceError).message).toBe(
      'Reading by island/biscoe.csv of Penguins "v2 - by island" failed (404): the version has no such file'
    );
    expect((failure as ServiceError).message).not.toContain(penguins.ownerEmail);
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
