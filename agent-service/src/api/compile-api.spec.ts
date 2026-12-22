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
import { CompileRefused, compileWorkflowAsync } from "./compile-api";
import { WorkflowFatalErrorType, type WorkflowFatalError } from "../types/execution";
import { operation, workflowOf } from "../testing/workflow.fixture";

/** An operation that makes two results, opX:output-0 and opX:output-1, and reads nothing. */
const workflow = workflowOf({ operations: [operation("opX", "TestSplit", { inputs: 0 })] });
const columns = [{ attributeName: "a", attributeType: "string" as const }];
const answered = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });

describe("compileWorkflowAsync", () => {
  afterEach(() => {
    mock.restore();
  });

  test("POSTs the workflow to the compile endpoint, and gives the columns of each result by the result's id", async () => {
    const fetchSpy = spyOn(globalThis, "fetch").mockResolvedValue(
      answered({ resultSchemas: { "opX:output-1": columns, "opX:output-0": null }, operatorErrors: {} })
    );

    const result = await compileWorkflowAsync(workflow);

    // A result whose columns are not known is null.
    expect(result).toEqual({
      resultSchemas: { "opX:output-1": columns, "opX:output-0": null },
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
      resultSchemas: { "opX:output-0": columns },
      operatorErrors: {},
    });
  });

  test("gives the errors of the operations that have one, and nothing where the answer leaves a part out", async () => {
    const error: WorkflowFatalError = {
      type: { name: WorkflowFatalErrorType.COMPILATION_ERROR },
      timestamp: { seconds: 0, nanos: 0 },
      message: "No column age",
      details: "",
      operatorId: "opX",
      workerId: "",
    };
    spyOn(globalThis, "fetch").mockResolvedValue(answered({ operatorErrors: { opX: error } }));

    expect(await compileWorkflowAsync(workflow)).toEqual({ resultSchemas: {}, operatorErrors: { opX: error } });
  });

  test("refuses a workflow the service refused, with what it said, as one that holds a path in a setting", async () => {
    const said =
      "Operation opX holds a value for its setting fileName: a version is read into setting:fileName instead.";
    spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ code: 400, message: said }), { status: 400 })
    );

    const refusal = await compileWorkflowAsync(workflow).catch(failure => failure);

    expect(refusal).toBeInstanceOf(CompileRefused);
    expect((refusal as CompileRefused).message).toBe(said);
  });

  test("refuses with the service's words where they are not its {code, message}, and says so where it said nothing", async () => {
    const fetchSpy = spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response("The workflow reads a cycle.", { status: 400 })
    );
    await expect(compileWorkflowAsync(workflow)).rejects.toThrow("The workflow reads a cycle.");

    fetchSpy.mockResolvedValueOnce(new Response("", { status: 400 }));
    await expect(compileWorkflowAsync(workflow)).rejects.toThrow("The workflow was refused.");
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
