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
import { compileWorkflowAsync } from "./compile-api";
import type { WorkflowContent as SentWorkflow } from "./v1/gen";

const workflow: SentWorkflow = {
  versions: [],
  externalResources: [],
  results: [
    { id: "opX:output-0", operation: "opX", port: "output-0", kept: false, position: { x: 0, y: 0 } },
    { id: "opX:output-1", operation: "opX", port: "output-1", kept: false, position: { x: 0, y: 0 } },
  ],
  operations: [
    {
      id: "opX",
      operatorType: "Split",
      operatorVersion: "1",
      settings: {},
      inputPorts: [],
      outputPorts: [{ portID: "output-0" }, { portID: "output-1" }],
      position: { x: 0, y: 0 },
    },
  ],
  reads: [],
  notes: [],
  settings: { dataTransferBatchSize: 400 },
};
const columns = [{ attributeName: "a", attributeType: "string" as const }];
const answered = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });

describe("compileWorkflowAsync", () => {
  afterEach(() => {
    mock.restore();
  });

  test("POSTs the workflow to the compile endpoint, and reads the columns of each result onto its port", async () => {
    const fetchSpy = spyOn(globalThis, "fetch").mockResolvedValue(
      answered({ resultSchemas: { "opX:output-1": columns, "opX:output-0": null }, operatorErrors: {} })
    );

    const result = await compileWorkflowAsync(workflow);

    expect(result).toEqual({
      operatorOutputSchemas: { opX: { "0_false": undefined, "1_false": columns } },
      operatorErrors: {},
    });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(url).toMatch(/\/api\/compile$/);
    expect(init.method).toBe("POST");
    expect(init.headers).toEqual({ "Content-Type": "application/json" });
    expect(JSON.parse(init.body as string)).toEqual(workflow);
  });

  test("sends the user's token as a Bearer Authorization header when given", async () => {
    const fetchSpy = spyOn(globalThis, "fetch").mockResolvedValue(answered({ resultSchemas: {}, operatorErrors: {} }));

    await compileWorkflowAsync(workflow, "user-jwt");

    const [, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(init.headers).toEqual({ Authorization: "Bearer user-jwt", "Content-Type": "application/json" });
  });

  test("omits the Authorization header when the token is empty", async () => {
    const fetchSpy = spyOn(globalThis, "fetch").mockResolvedValue(answered({ resultSchemas: {}, operatorErrors: {} }));

    await compileWorkflowAsync(workflow, "");

    const [, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(init.headers).toEqual({ "Content-Type": "application/json" });
  });

  test("against a JWT-protected endpoint, returns schemas only when the token is passed", async () => {
    // Mirrors JwtAuthFilter: 401 unless a Bearer token is present.
    spyOn(globalThis, "fetch").mockImplementation((async (_url: string, init?: RequestInit) => {
      const auth = (init?.headers as Record<string, string> | undefined)?.Authorization ?? "";
      return /^Bearer \S+$/.test(auth)
        ? answered({ resultSchemas: { "opX:output-0": columns }, operatorErrors: {} })
        : new Response("", { status: 401, headers: { "WWW-Authenticate": 'Bearer realm="texera"' } });
    }) as unknown as typeof fetch);

    expect(await compileWorkflowAsync(workflow)).toBeNull();
    expect(await compileWorkflowAsync(workflow, "user-jwt")).toEqual({
      operatorOutputSchemas: { opX: { "0_false": columns } },
      operatorErrors: {},
    });
  });

  test("returns null on a non-ok response", async () => {
    spyOn(globalThis, "fetch").mockResolvedValue(new Response("boom", { status: 500 }));
    expect(await compileWorkflowAsync(workflow)).toBeNull();
  });

  test("returns null when fetch rejects", async () => {
    spyOn(globalThis, "fetch").mockRejectedValue(new Error("network down"));
    expect(await compileWorkflowAsync(workflow)).toBeNull();
  });
});
