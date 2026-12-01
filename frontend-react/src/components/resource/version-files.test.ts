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
import { http, HttpResponse } from "msw/http";
import { beforeEach, describe, expect, it } from "vitest";
import { admin, reader } from "@/testing/fixtures";
import { db } from "@/testing/mock-api";
import { addDataset } from "@/testing/mock-api/dataset";
import { addModel } from "@/testing/mock-api/model";
import type { MockVersionedRecord } from "@/testing/mock-api/versioned";
import { server } from "@/testing/server";
import { signInAs } from "@/testing/session";
import { type VersionedKind, versionedResourceQuery, versionListQuery } from "./api";
import {
  createVersion,
  fileTreeQuery,
  loadVersionedPage,
  maxFileSize,
  uploadFile,
  versionedSearch,
} from "./version-files";

const mebibyte = 1024 * 1024;

beforeEach(() => {
  signInAs(admin);
});

/** A dataset or a model of the admin's, as a test describes it, with the id the app knows it by. */
function add(
  kind: VersionedKind,
  seed: { name: string; versions?: { name: string; files: Record<string, string> }[] }
) {
  if (kind === "dataset") {
    const dataset = addDataset(db, seed);
    return { id: dataset.did, record: dataset as MockVersionedRecord, versionIds: dataset.versions.map(v => v.dvid) };
  }
  const model = addModel(db, seed);
  return { id: model.mid, record: model as MockVersionedRecord, versionIds: model.versions.map(v => v.mvid) };
}

/** The resource as a page loads it: what uploadFile is given. */
function load(kind: VersionedKind, id: number) {
  return new QueryClient().fetchQuery(versionedResourceQuery({ kind, id }));
}

/** Records the calls of uploads, such as "init" or "part 1", and lets the fake backend answer them. */
function recordUploadCalls(kind: VersionedKind): string[] {
  const calls: string[] = [];
  server.use(
    http.post(`/api/${kind}/multipart-upload*`, ({ request }) => {
      const query = new URL(request.url).searchParams;
      calls.push(query.get("type") ?? `part ${query.get("partNumber")}`);
    })
  );
  return calls;
}

describe.each<VersionedKind>(["dataset", "model"])("the files of a %s's versions", kind => {
  it("are read as a tree of the version's folders and files, under the version's own folder", async () => {
    const { id, versionIds } = add(kind, {
      name: "iris",
      versions: [
        { name: "v1", files: { "iris.csv": "5.1,setosa\n" } },
        { name: "v2 - add notes", files: { "iris.csv": "5.1,setosa\n", "notes/README.md": "# Iris\n" } },
      ],
    });

    const tree = await new QueryClient().fetchQuery(fileTreeQuery({ kind, id }, versionIds[1]));

    expect(tree).toEqual([
      {
        type: "directory",
        name: "notes",
        parentDir: `/${kind}/texera/iris/v2 - add notes`,
        children: [
          { type: "file", name: "README.md", parentDir: `/${kind}/texera/iris/v2 - add notes/notes`, size: 7 },
        ],
      },
      { type: "file", name: "iris.csv", parentDir: `/${kind}/texera/iris/v2 - add notes`, size: 11 },
    ]);
  });

  it("are uploaded by a multipart upload: started, sent and finished", async () => {
    const { id, record } = add(kind, { name: "iris" });
    const calls = recordUploadCalls(kind);

    await uploadFile(await load(kind, id), new File(["5.1,setosa\n"], "iris.csv"));

    expect(calls).toEqual(["init", "part 1", "finish"]);
    expect(new TextDecoder().decode(record.staged["iris.csv"])).toBe("5.1,setosa\n");
  });

  it("are sent in parts of 50 MiB when they are larger", async () => {
    // An admin may allow files of this size: by default the server takes at most 20 MiB of a dataset's.
    db.settings[`${kind}_single_file_upload_max_size_mib`] = "100";
    const { id, record } = add(kind, { name: "scans" });
    const calls = recordUploadCalls(kind);
    const size = 50 * mebibyte + 3;

    await uploadFile(await load(kind, id), new File([new Uint8Array(size)], "scan.bin"));

    expect(calls).toEqual(["init", "part 1", "part 2", "finish"]);
    expect(record.staged["scan.bin"].byteLength).toBe(size);
  });

  it("make a version of the staged files, named after its description, with the files before them", async () => {
    const { id, record, versionIds } = add(kind, {
      name: "iris",
      versions: [{ name: "v1", files: { "iris.csv": "5.1" } }],
    });
    record.staged["notes.md"] = new TextEncoder().encode("# Iris");

    const version = await createVersion({ kind, id }, "add notes");

    expect(version).toMatchObject({ name: "v2 - add notes" });
    expect(version.id).not.toBe(versionIds[0]);
    expect(Object.keys(record.versions[1].files)).toEqual(["iris.csv", "notes.md"]);
  });

  it("make no version when no file was added since the last, and say so in the server's words", async () => {
    const { id } = add(kind, { name: "iris" });

    await expect(createVersion({ kind, id }, "nothing new")).rejects.toThrow(
      `No changes detected in ${kind}. Version creation aborted.`
    );
  });

  it("are loaded for the page at the version the address names, or else at the newest", async () => {
    const { id, versionIds } = add(kind, {
      name: "iris",
      versions: [
        { name: "v1", files: { "iris.csv": "5.1" } },
        { name: "v2", files: { "iris.csv": "5.1\n4.9" } },
      ],
    });
    const queryClient = new QueryClient();

    expect(await loadVersionedPage(queryClient, { kind, id }, versionIds[0])).toEqual({ versionId: versionIds[0] });
    expect(await loadVersionedPage(queryClient, { kind, id }, undefined)).toEqual({ versionId: versionIds[1] });
    // A version of another resource, or none there is, names none of this one's.
    expect(await loadVersionedPage(queryClient, { kind, id }, 999)).toEqual({ versionId: versionIds[1] });
    expect(queryClient.getQueryData(fileTreeQuery({ kind, id }, versionIds[1]).queryKey)).toHaveLength(1);
    expect(queryClient.getQueryData(versionListQuery({ kind, id }).queryKey)).toHaveLength(2);
  });
});

describe("uploadFile", () => {
  it("starts an earlier unfinished upload of the same name and size over, so the file keeps its own bytes", async () => {
    const iris = addDataset(db, { name: "iris" });
    // The server would resume this upload, and finish it with the part it holds, unless told to start over.
    const earlier = new TextEncoder().encode("OLD-DATA");
    iris.uploads["report.csv"] = { fileSize: earlier.byteLength, partSize: 50 * mebibyte, parts: { 1: earlier } };
    const calls = recordUploadCalls("dataset");

    await uploadFile(await load("dataset", iris.did), new File(["NEW-DATA"], "report.csv"));

    expect(calls).toEqual(["init", "part 1", "finish"]);
    expect(new TextDecoder().decode(iris.staged["report.csv"])).toBe("NEW-DATA");
  });

  it.each(["iris data.csv", "sepal+petal.csv", "100%.csv", "Blütenblätter.csv"])(
    "keeps the file name %j as it is, though the server decodes it twice",
    async name => {
      const iris = addDataset(db, { name: "iris" });

      await uploadFile(await load("dataset", iris.did), new File(["5.1"], name));

      expect(Object.keys(iris.staged)).toEqual([name]);
    }
  );

  it("names a model by its name, as the server finds a model's uploads", async () => {
    const resnet = addModel(db, { name: "resnet" });
    const asked: (string | null)[] = [];
    server.use(
      http.post("/api/model/multipart-upload", ({ request }) => {
        const query = new URL(request.url).searchParams;
        asked.push(query.get("modelName"), query.get("datasetName"));
      })
    );

    await uploadFile(await load("model", resnet.mid), new File(["weights"], "weights.pt"));

    expect(asked.slice(0, 2)).toEqual(["resnet", null]);
    expect(Object.keys(resnet.staged)).toEqual(["weights.pt"]);
  });

  it("cancels the upload when a part fails, and fails with the server's message", async () => {
    const iris = addDataset(db, { name: "iris" });
    server.use(
      http.post("/api/dataset/multipart-upload/part", () =>
        HttpResponse.json({ code: 500, message: "Failed to upload part 1 to S3" }, { status: 500 })
      )
    );
    const calls = recordUploadCalls("dataset");

    await expect(uploadFile(await load("dataset", iris.did), new File(["5.1"], "iris.csv"))).rejects.toThrow(
      "Failed to upload part 1 to S3"
    );

    expect(calls).toEqual(["init", "part 1", "abort"]);
    expect(iris.uploads).toEqual({});
    expect(iris.staged).toEqual({});
  });

  it("leaves alone an upload it could not start, which may be someone else's", async () => {
    const iris = addDataset(db, { name: "iris" });
    server.use(
      http.post("/api/dataset/multipart-upload", () =>
        HttpResponse.json({ code: 409, message: "Another client is uploading this file" }, { status: 409 })
      )
    );
    const calls = recordUploadCalls("dataset");

    await expect(uploadFile(await load("dataset", iris.did), new File(["5.1"], "iris.csv"))).rejects.toThrow(
      "Another client is uploading this file"
    );

    expect(calls).toEqual(["init"]);
  });
});

describe("createVersion", () => {
  it("names a version without a description by its number", async () => {
    const iris = addDataset(db, { name: "iris" });
    iris.staged["iris.csv"] = new TextEncoder().encode("5.1");

    await expect(createVersion({ kind: "dataset", id: iris.did }, "")).resolves.toMatchObject({ name: "v1" });
  });

  it("fails with the server's message when the user may not change the model", async () => {
    const resnet = addModel(db, {
      name: "resnet",
      ownerUid: reader.uid,
      grants: [{ uid: admin.uid, privilege: "READ" }],
    });
    resnet.staged["weights.pt"] = new TextEncoder().encode("w");

    await expect(createVersion({ kind: "model", id: resnet.mid }, "")).rejects.toThrow(
      "User has no access to this model"
    );
  });
});

describe("the largest file a kind takes", () => {
  it("is each kind's own setting, in MiB", () => {
    const settings = { dataset_single_file_upload_max_size_mib: "20", model_single_file_upload_max_size_mib: "2048" };

    expect(maxFileSize("dataset", settings)).toBe(20 * mebibyte);
    expect(maxFileSize("model", settings)).toBe(2048 * mebibyte);
  });
});

describe("what the address of a dataset's or a model's page says", () => {
  it.each([
    [
      { version: 3, file: "notes/README.md" },
      { version: 3, file: "notes/README.md" },
    ],
    [{}, { version: undefined, file: undefined }],
    [
      { version: "3", file: "" },
      { version: undefined, file: undefined },
    ],
    [
      { version: null, file: 7 },
      { version: undefined, file: undefined },
    ],
  ])("reads %j as %j", (search, read) => {
    expect(versionedSearch(search)).toEqual(read);
  });
});
