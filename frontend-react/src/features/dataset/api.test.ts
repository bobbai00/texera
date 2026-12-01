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

import { http } from "msw/http";
import { beforeEach, describe, expect, it } from "vitest";
import { admin, reader } from "@/testing/fixtures";
import { db } from "@/testing/mock-api";
import { addDataset } from "@/testing/mock-api/dataset";
import { server } from "@/testing/server";
import { signInAs } from "@/testing/session";
import { createDataset, datasetDeletion } from "./api";

beforeEach(() => {
  signInAs(admin);
});

describe("createDataset", () => {
  it("asks for a dataset that people may download, with the name, description and visibility given", async () => {
    const requests: Request[] = [];
    server.use(http.post("/api/dataset/create", ({ request }) => void requests.push(request.clone())));

    const created = await createDataset({ name: "iris", description: "Iris flowers", isPublic: true });

    expect(await requests[0].json()).toEqual({
      datasetName: "iris",
      datasetDescription: "Iris flowers",
      isDatasetPublic: true,
      isDatasetDownloadable: true,
    });
    expect(created).toMatchObject({ kind: "dataset", name: "iris", isPublic: true, access: "owner" });
  });

  it("fails with the server's message when the user has a dataset of that name", async () => {
    addDataset(db, { name: "iris" });

    await expect(createDataset({ name: "iris", description: "", isPublic: false })).rejects.toThrow(
      "Dataset with the same name already exists"
    );
  });
});

describe("datasetDeletion", () => {
  it("deletes the dataset", async () => {
    const { did } = addDataset(db, { name: "iris" });

    await datasetDeletion.run(did);

    expect(db.datasets).toEqual([]);
  });

  it("fails with the server's message when the user does not own the dataset", async () => {
    const { did } = addDataset(db, {
      name: "iris",
      ownerUid: reader.uid,
      grants: [{ uid: admin.uid, privilege: "WRITE" }],
    });

    await expect(datasetDeletion.run(did)).rejects.toThrow("User has no access to this dataset");
    expect(db.datasets).toHaveLength(1);
  });
});
