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
import { createWorkflow } from "./workflow-api";

describe("createWorkflow", () => {
  afterEach(() => {
    mock.restore();
  });

  test("makes a new, empty workflow of the caller's for the conversation, so that it is recorded as made in it", async () => {
    // The Dashboard Service answers a new workflow as a dashboard lists it, with the workflow itself inside.
    const fetchSpy = spyOn(globalThis, "fetch").mockResolvedValue(
      Response.json({ workflow: { wid: 9, name: "Screening", content: "{}" } })
    );

    expect(await createWorkflow("tok-123", "Screening", 41)).toMatchObject({ wid: 9, name: "Screening" });

    const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(url).toMatch(/\/api\/workflow\/create$/);
    expect(init.method).toBe("POST");
    expect(init.headers).toEqual({
      Authorization: "Bearer tok-123",
      "Content-Type": "application/json",
      "Texera-Conversation": "41",
    });
    const { content, ...named } = JSON.parse(init.body as string) as { content: string };
    expect(named).toEqual({ name: "Screening", description: "" });
    expect(JSON.parse(content)).toMatchObject({ operations: [], results: [], reads: [] });
  });

  test("reports the status and the server's message when the workflow is refused", async () => {
    spyOn(globalThis, "fetch").mockResolvedValue(new Response("no", { status: 403, statusText: "Forbidden" }));

    await expect(createWorkflow("tok-123", "Screening", 41)).rejects.toThrow(
      "Failed to create workflow: 403 Forbidden - no"
    );
  });
});
