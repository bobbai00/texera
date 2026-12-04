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

// The project: a place for one piece of work that several people share. It is a resource and
// nothing more, with no fields of its own: it is read, renamed, shared and deleted through the
// generic routes, and what is in it is listed with their `project` filter. Its own routes make
// one, and, since its literal path has the shape of the generic `/{kind}`, list them too (see
// ../../main.tsp).
import "@typespec/http";
import "@typespec/openapi";
import "../../common.tsp";
import "../core.tsp";

using Http;
using OpenAPI;

namespace Texera;

@doc("A project to make.")
model CreateProject {
  name: string;
  description?: string;
}

namespace Routes {
  @tag("Projects")
  @route("/projects")
  interface ProjectRoutes {
    @doc("Make a project, which the caller owns. A project is shared with named people only, never made public, and goes into no project.")
    @operationId("createProject")
    @post
    @extension("x-texera-permission", "self")
    create(@body body: CreateProject): Resource | Error;

    @doc("List the projects the caller may read, newest first.")
    @operationId("listProjects")
    @get
    @extension("x-texera-permission", "list")
    list(
      @doc("Words to look for in the names and the descriptions.")
      @query
      q?: string,

      @doc("True for only the projects others shared with the caller.")
      @query
      shared?: boolean,

      ...Paging,
    ): Ok<ResourcePage> | Error;
  }
}
