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

// The generic routes: a resource of any kind, by its rid alone or under its kind's plural,
// and the versions of one. No kind repeats them.
import "@typespec/http";
import "@typespec/openapi";
import "../common.tsp";
import "./core.tsp";

using Http;
using OpenAPI;

namespace Texera;

namespace Routes {
  @tag("Resources")
  @route("/resources")
  interface ResourceRoutes {
    @doc("Search the resources the caller may read, across kinds.")
    @operationId("searchResources")
    @get
    @extension("x-texera-permission", "list")
    @extension(
      "x-mcp",
      #{
        tool: "search_resources",
        description: "Search the resources the caller can read, across kinds: workflows, datasets, models, computing units, conversations.",
        readOnlyHint: true,
      }
    )
    search(
      @doc("Only resources of one kind.")
      @query
      kind?: ResourceKind,

      ...ResourceFilter,
      ...ConversationContext,
    ): Ok<ResourcePage> | Error;

    @doc("Read one resource of any kind, by its rid alone.")
    @operationId("getResource")
    @get
    @route("/{rid}")
    @extension("x-texera-permission", "read")
    @extension(
      "x-mcp",
      #{
        tool: "get_resource",
        description: "Get one resource by its rid: its kind, name, description and owner, whether it is public, the conversation that made it, and what the caller may do with it.",
        readOnlyHint: true,
      }
    )
    get(
      @doc("The rid of the resource.")
      @path
      rid: Rid,

      ...ConversationContext,
    ): Resource | Error;
  }

  @tag("Resources")
  @route("/{kind}")
  interface AnyKindRoutes {
    @doc("List the resources of one kind that the caller may read.")
    @operationId("listResources")
    @get
    @extension("x-texera-permission", "list")
    list(...KindPath, ...ResourceFilter, ...ConversationContext):
      | Ok<ResourcePage>
      | Error;

    @doc("Read one resource under its kind. Not found when the rid is of another kind.")
    @operationId("getResourceOfKind")
    @get
    @route("/{rid}")
    @extension("x-texera-permission", "read")
    get(...ResourcePath, ...ConversationContext): Resource | Error;

    @doc("Change what every kind has in common: the name, the description, whether it is public.")
    @operationId("updateResource")
    @patch
    @route("/{rid}")
    @extension("x-texera-permission", "write")
    update(...ResourcePath, @body body: UpdateResource): Resource | Error;

    @doc("Delete a resource.")
    @operationId("deleteResource")
    @delete
    @route("/{rid}")
    @extension("x-texera-permission", "own")
    delete(...ResourcePath): void | Error;

    @doc("Put a resource into a project, out of the one it was in. Its owner's to do, who must be able to write in the project. A project goes into no project.")
    @operationId("moveToProject")
    @put
    @route("/{rid}/project")
    @extension("x-texera-permission", "own")
    moveToProject(...ResourcePath, @body body: MoveToProject): Resource | Error;

    @doc("Take a resource out of the project it is in, so it is in none. Its owner's to do.")
    @operationId("removeFromProject")
    @delete
    @route("/{rid}/project")
    @extension("x-texera-permission", "own")
    removeFromProject(...ResourcePath): Resource | Error;

    @doc("List the versions of a resource, newest first. A resource of a kind that keeps no versions has none.")
    @operationId("listVersions")
    @get
    @route("/{rid}/versions")
    @extension("x-texera-permission", "read")
    @extension(
      "x-mcp",
      #{
        tool: "list_versions",
        description: "List the versions of a workflow, a dataset or a model, newest first, each with its number, when it was made and its name.",
        readOnlyHint: true,
      }
    )
    listVersions(...ResourcePath, ...ConversationContext):
      | Ok<VersionPage>
      | Error;

    @doc("Read one version of a resource.")
    @operationId("getVersion")
    @get
    @route("/{rid}/versions/{vno}")
    @extension("x-texera-permission", "read")
    getVersion(
      ...ResourcePath,

      @doc("The number of the version.")
      @path
      vno: Vno,

      ...ConversationContext,
    ): Version | Error;
  }
}
