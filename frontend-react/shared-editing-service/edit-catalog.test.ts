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

import { http } from "msw";
import { beforeEach, describe, expect, it } from "vitest";
import type { OperationRead } from "@/lib/contract/gen/types.gen";
import { admin, reader, type TestUser } from "@/testing/fixtures";
import { db } from "@/testing/mock-api";
import { errorResponse } from "@/testing/mock-api/access";
import { addDataset } from "@/testing/mock-api/dataset";
import { addExternalResource } from "@/testing/mock-api/external-resource";
import { server } from "@/testing/server";
import { signedInUserFor } from "@/testing/sign-in";
import { texeraBackend } from "./backend";
import { lookUp } from "./edit-catalog";

// What a batch names in the catalog is looked up as the person it is made for, in the fake backend.

/** Looks up what an operation with these reads into its ports names. */
const lookUpAs = (user: TestUser, ...reads: OperationRead[][]) =>
  lookUp(
    { operations: reads.map((read, index) => ({ id: `new${index}`, reads: { port: read } })) },
    texeraBackend(window.location.origin),
    signedInUserFor(user).token
  );

let sales: number;

beforeEach(() => {
  sales = addDataset(db, {
    name: "sales",
    versions: [
      { name: "v1", files: { "2023.csv": "" } },
      { name: "v2", files: { "2024/q1.csv": "", "2024/q2.csv": "", "read me.txt": "" } },
    ],
    grants: [{ uid: reader.uid, privilege: "READ" }],
  }).did;
});

describe("what a batch names in the catalog", () => {
  it("is found as the person may read it: a version's files by their paths in it, and an external resource", async () => {
    const utils = addExternalResource(db, { name: "brainglobe-utils" });

    const found = await lookUpAs(
      reader,
      [{ rid: sales, vno: 2, file: "any" }, { result: "scan" }],
      [{ rid: sales, vno: 1 }]
    );

    expect(found.files(sales, 2)).toEqual({ found: ["2024/q1.csv", "2024/q2.csv", "read me.txt"] });
    expect(found.files(sales, 1)).toEqual({ found: ["2023.csv"] });
    const owned = await lookUpAs(admin, [{ rid: utils.rid, file: "a.py" }]);
    expect(owned.externalResource(utils.rid)).toEqual({
      found: expect.objectContaining({ name: "brainglobe-utils", revision: utils.revision }) as unknown,
    });
  });

  it("is refused in the backend's words where the person may not read it, or it is not there", async () => {
    const unshared = addDataset(db, { name: "salaries", versions: [{ name: "v1", files: { "2023.csv": "" } }] }).did;

    const found = await lookUpAs(reader, [
      { rid: unshared, vno: 1 },
      { rid: sales, vno: 7 },
      { rid: 4000, file: "a.py" },
      { rid: sales, file: "a.py" },
    ]);

    expect(found.files(unshared, 1)).toEqual({ refused: `No resource ${unshared}.` });
    expect(found.files(sales, 7)).toEqual({ refused: "Its versions are 1, 2." });
    expect(found.externalResource(4000)).toEqual({ refused: "No resource 4000." });
    expect(found.externalResource(sales)).toHaveProperty("refused");
  });

  it("is asked for once, however many operations read it", async () => {
    let asked = 0;
    server.use(
      http.get("/api/v1/resources/:rid", () => {
        asked += 1;
      })
    );

    await lookUpAs(admin, [{ rid: sales, vno: 2, file: "a" }], [{ rid: sales, vno: 2, file: "b" }]);

    expect(asked).toBe(1);
  });

  it("is no mistake of the batch where the backend fails: the request fails with it", async () => {
    server.use(http.get("/api/v1/resources/:rid", () => errorResponse(503, "The database is away.")));

    await expect(lookUpAs(admin, [{ rid: sales, vno: 2 }])).rejects.toMatchObject({ status: 503 });
  });
});
