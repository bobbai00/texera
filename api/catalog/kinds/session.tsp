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

// The session: a shared piece of the resource graph, where people and agents work together
// (design/session.md). It points at resources and owns none of them. Its draft is kept, for now,
// as the workflow document with its own rid, which the Dashboard Service opens, saves and
// executes as it does a workflow's; so a session is deleted as a workflow is, through that
// service, which drops what its executions keep. It is read, renamed, shared and moved through
// the generic routes. Its own routes make one, and, since its literal path has the shape of the
// generic `/{kind}`, list them too (see ../../main.tsp).
import "@typespec/http";
import "@typespec/openapi";
import "../../common.tsp";
import "../core.tsp";

using Http;
using OpenAPI;

namespace Texera;

@doc("A session to make.")
model CreateSession {
  name: string;
  description?: string;
}

namespace Routes {
  @tag("Sessions")
  @route("/sessions")
  interface SessionRoutes {
    @doc("Make a session, which the caller owns, with an empty draft. It is private to the caller until they share it.")
    @operationId("createSession")
    @post
    @extension("x-texera-permission", "self")
    create(@body body: CreateSession, ...ProjectContext): Resource | Error;

    @doc("List the sessions the caller may read, newest first.")
    @operationId("listSessions")
    @get
    @extension("x-texera-permission", "list")
    list(
      @doc("Words to look for in the names and the descriptions.")
      @query
      q?: string,

      @doc("True for only the sessions others shared with the caller.")
      @query
      shared?: boolean,

      @doc("Only the sessions in one project: the rid of that project.")
      @query
      project?: Rid,

      ...Paging,
    ): Ok<ResourcePage> | Error;
  }
}
