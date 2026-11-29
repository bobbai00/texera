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
import { describe, expect, it } from "vitest";
import { admin } from "@/testing/fixtures";
import { db } from "@/testing/mock-api";
import { errorResponse } from "@/testing/mock-api/access";
import { server } from "@/testing/server";
import { signInAs } from "@/testing/session";
import { createDatasetOfFile, datasetNameOf } from "./file-dataset";

describe("datasetNameOf", () => {
  it("names a dataset after a file, in the characters a dataset's name may have", () => {
    expect(datasetNameOf("screening_cohort.csv", 0)).toBe("screening_cohort-0");
    expect(datasetNameOf("My data (final) v2.tar.gz", 0)).toBe("My-data-final-v2-tar-0");
    expect(datasetNameOf(".env", 0)).toBe("file-0");
  });

  it("keeps two files of one name apart, by when each was brought", () => {
    expect(datasetNameOf("cohort.csv", 1_700_000_000_000)).not.toBe(datasetNameOf("cohort.csv", 1_700_000_000_001));
    expect(datasetNameOf("x".repeat(300), 0).length).toBeLessThanOrEqual(128);
  });
});

describe("createDatasetOfFile", () => {
  it("makes a private dataset of the user's, with the file as its first version", async () => {
    signInAs(admin);

    const { dataset, version } = await createDatasetOfFile(
      new File(["a,b\n1,2\n"], "cohort.csv"),
      "Attached to a chat with the agent: cohort.csv"
    );

    expect(dataset).toMatchObject({ owner: admin.email, description: "Attached to a chat with the agent: cohort.csv" });
    expect(dataset.name).toMatch(/^cohort-[a-z0-9]+$/);
    expect(version.name).toBe("v1 - Attached");
    const kept = db.datasets.find(each => each.did === dataset.id)!;
    expect(new TextDecoder().decode(kept.versions[0].files["cohort.csv"])).toBe("a,b\n1,2\n");
    expect(db.resources.find(each => each.type === "dataset" && each.id === dataset.id)?.isPublic).toBe(false);
  });

  it("removes a dataset whose file could not be uploaded", async () => {
    signInAs(admin);
    server.use(http.post("/api/dataset/multipart-upload/part", () => errorResponse(500, "The storage is away.")));

    await expect(createDatasetOfFile(new File(["a"], "cohort.csv"), "Attached")).rejects.toThrow();

    expect(db.datasets).toEqual([]);
  });
});
