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

import { Elysia } from "elysia";
import { chatSocket, chatsPath } from "./chat/chat-routes";
import { env } from "./config/env";
import { createLogger } from "./logger";

const log = createLogger("Server");

export function buildApp() {
  return new Elysia()
    .get(`${env.API_PREFIX}/healthcheck`, () => ({ status: "ok", timestamp: new Date().toISOString() }))
    .ws(`${env.API_PREFIX}${chatsPath}/:id/socket`, chatSocket);
}

export function start() {
  const app = buildApp().listen(env.PORT);
  log.info(
    { port: env.PORT, routes: app.routes.map(({ method, path }) => `${method} ${path}`) },
    "the Texera Agent Service listens"
  );
  return app;
}

// Run the server only when this file is the entry point, not when it is imported by tests.
if (import.meta.main) start();
