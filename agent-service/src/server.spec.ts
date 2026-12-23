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

import { expect, test } from "bun:test";
import { env } from "./config/env";
import { buildApp, start } from "./server";

const app = buildApp();
const get = (path: string) => app.handle(new Request(`http://localhost${path}`));

test("GET /healthcheck answers that the service is well", async () => {
  const response = await get(`${env.API_PREFIX}/healthcheck`);

  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ status: "ok", timestamp: expect.any(String) });
});

test("a route the service does not have is not found", async () => {
  expect((await get("/definitely/not/a/route")).status).toBe(404);
});

test("start listens where the deployment says", async () => {
  const settings = env as { PORT: number };
  const port = settings.PORT;
  // Any port that is free, as a test beside a service that is up needs.
  settings.PORT = 0;
  const started = start();
  try {
    expect((await fetch(`${started.server!.url.origin}${env.API_PREFIX}/healthcheck`)).status).toBe(200);
  } finally {
    settings.PORT = port;
    await started.stop(true);
  }
});
