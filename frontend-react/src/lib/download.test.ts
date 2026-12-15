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

import { http, HttpResponse } from "msw/http";
import { beforeEach, describe, expect, it } from "vitest";
import { recordDownloads, type SavedFile } from "@/testing/download";
import { admin } from "@/testing/fixtures";
import { server } from "@/testing/server";
import { signInAs } from "@/testing/session";
import { downloadFile } from "./download";

// A link as the File Service gives one: to itself, by a path, with the grant in its query.
const download = "/api/dataset/download";
const link = `${download}?token=eyJ2IjoxfQ.c2lnbmVk`;

describe("downloadFile", () => {
  let saved: SavedFile[];

  beforeEach(() => {
    saved = recordDownloads();
  });

  it("saves the file under its name", async () => {
    server.use(http.get(download, () => HttpResponse.text("sepal_length,species\n5.1,setosa\n")));

    await downloadFile(link, "data.csv");

    expect(saved.map(file => file.fileName)).toEqual(["data.csv"]);
    expect(await saved[0].blob.text()).toBe("sepal_length,species\n5.1,setosa\n");
  });

  it("asks for the file by the link's own token, and sends no Texera token with it", async () => {
    signInAs(admin);
    let asked: { token: string | null; authorization: string | null } | undefined;
    server.use(
      http.get(download, ({ request }) => {
        asked = {
          token: new URL(request.url).searchParams.get("token"),
          authorization: request.headers.get("Authorization"),
        };
        return HttpResponse.text("5.1");
      })
    );

    await downloadFile(link, "data.csv");

    expect(asked).toEqual({ token: "eyJ2IjoxfQ.c2lnbmVk", authorization: null });
  });

  it("fails with a message when the link has run out", async () => {
    server.use(
      http.get(download, () =>
        HttpResponse.json({ code: 403, message: "The download link is not valid, or has run out." }, { status: 403 })
      )
    );

    await expect(downloadFile(link, "data.csv")).rejects.toThrow("Could not download data.csv.");
    expect(saved).toEqual([]);
  });

  it("fails with a message when the File Service cannot be reached", async () => {
    server.use(http.get(download, () => HttpResponse.error()));

    await expect(downloadFile(link, "data.csv")).rejects.toThrow("Could not download data.csv.");
    expect(saved).toEqual([]);
  });
});
