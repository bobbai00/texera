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
import { describe, expect, it } from "vitest";
import { server } from "@/testing/server";
import { createComputingUnit, engineMemoryOf } from "./api";

describe("engineMemoryOf", () => {
  it.each([
    ["1Gi", "1G"],
    ["512Mi", "1G"],
    ["2Gi", "2G"],
    ["4096Mi", "2G"],
    ["16Gi", "2G"],
  ])("gives the engine of a unit of %s %s", (limit, expected) => {
    expect(engineMemoryOf(limit)).toBe(expected);
  });
});

describe("createComputingUnit", () => {
  it("gives a unit of the cluster its engine's memory and its shared memory, which the service needs", async () => {
    let sent: unknown;
    server.use(
      http.post("/api/computing-unit/create", async ({ request }) => {
        sent = await request.json();
        return HttpResponse.json({ computingUnit: { cuid: 7 } });
      })
    );

    await expect(
      createComputingUnit({ type: "kubernetes", name: "mine", cpu: "2", memory: "2Gi", gpu: "0" })
    ).resolves.toBe(7);

    expect(sent).toMatchObject({
      unitType: "kubernetes",
      cpuLimit: "2",
      memoryLimit: "2Gi",
      gpuLimit: "0",
      jvmMemorySize: "2G",
      shmSize: "64Mi",
    });
  });
});
