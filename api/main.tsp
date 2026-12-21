// Licensed to the Apache Software Foundation (ASF) under one
// or more contributor license agreements.  See the NOTICE file
// distributed with this work for additional information
// regarding copyright ownership.  The ASF licenses this file
// to you under the Apache License, Version 2.0 (the
// "License"); you may not use this file except in compliance
// with the License.  You may obtain a copy of the License at
//
//   http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing,
// software distributed under the License is distributed on an
// "AS IS" BASIS, WITHOUT WARRANTIES OR CONDITIONS OF ANY
// KIND, either express or implied.  See the License for the
// specific language governing permissions and limitations
// under the License.

// The Texera API: the one hand-written description of what Texera's services answer. Everything
// else (the OpenAPI document, the server's interfaces and models, the TypeScript clients, the
// MCP tools, the tables of kinds and permissions) is generated from it by `bun run generate`.
//
// Every route is under /v1, and every service mounts the API at /api, so the public path of
// a route is /api/v1/... A resource of any kind is read through the generic routes
// (`/v1/resources/{rid}`, `/v1/{kind}/{rid}`); a kind that has more to say has routes of its
// own under its plural (`/v1/conversations/{rid}/messages`). Where a literal path and a
// generic one have the same shape, the literal one declares every method the generic one
// has: a server picks the literal path first and does not fall back for another method.
//
// Extensions the generators read (scripts/generate-tables.ts):
//   x-texera-kind        on the ResourceKind enum: one entry per kind (kind, plural, versioned)
//   x-texera-permission  on every operation: what it asks of the caller (list, read, write, own, self)
//   x-mcp                on an operation: the MCP tool it is served as
import "@typespec/http";
import "@typespec/openapi";
import "./common.tsp";
import "./catalog/main.tsp";
import "./workflow.tsp";

using Http;
using OpenAPI;

@service(#{ title: "Texera API" })
@info(#{ version: "1.0.0" })
@server("/api", "Where every Texera service mounts the API.")
@useAuth(BearerAuth)
namespace Texera;

@route("/v1")
namespace Routes {

}
