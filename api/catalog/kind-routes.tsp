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

// The routes every kind answers under its plural, written once: a kind's interface extends
// KindRoutes, and VersionRoutes as well when it keeps versions, with its own models, and adds
// the verbs only it has (POST /{plural}/{rid}/{verb}). Its file names each operation it takes
// from here (@@operationId), since a template cannot know the kind's name:
//
//   interface EnvironmentRoutes
//     extends KindRoutes<Environment, EnvironmentPage, CreateEnvironment>,
//       VersionRoutes<EnvironmentVersion, EnvironmentVersionPage, CreateEnvironmentVersion> {}
//
// Each route's path has the shape of a generic one (/{kind}/{rid}), and declares every method
// the generic one has, so a server that picks it first answers each of them.
import "@typespec/http";
import "@typespec/openapi";
import "../common.tsp";
import "./core.tsp";

using Http;
using OpenAPI;

namespace Texera;

@doc("The resource that a kind's own path names, by its rid.")
model RidPath {
  @doc("The rid of the resource.")
  @path
  rid: Rid;
}

@doc("The version that a path names, by its number within its resource.")
model VnoPath {
  @doc("The number of the version.")
  @path
  vno: Vno;
}

namespace Routes {
  @doc("What every kind answers, the same for each: its list, making one, reading one, changing what every kind has in common, deleting one, and moving one into or out of a project. T is the kind's model, TPage one page of it, TCreate what making one takes.")
  interface KindRoutes<T extends {}, TPage extends {}, TCreate extends {}> {
    @doc("List the resources of this kind that the caller may read, newest first.")
    @get
    @extension("x-texera-permission", "list")
    list(...ResourceFilter, ...ConversationContext): Ok<TPage> | Error;

    @doc("Make a resource of this kind, which the caller owns.")
    @post
    @extension("x-texera-permission", "self")
    create(
      @body body: TCreate,
      ...ProjectContext,
      ...ConversationContext,
    ): T | Error;

    @doc("Read one resource of this kind. Not found when the rid is of another kind.")
    @get
    @route("/{rid}")
    @extension("x-texera-permission", "read")
    get(...RidPath, ...ConversationContext): T | Error;

    @doc("Change what every kind has in common: the name, the description, whether it is public.")
    @patch
    @route("/{rid}")
    @extension("x-texera-permission", "write")
    update(...RidPath, @body body: UpdateResource): T | Error;

    @doc("Delete a resource of this kind.")
    @delete
    @route("/{rid}")
    @extension("x-texera-permission", "own")
    delete(...RidPath): void | Error;

    @doc("Put a resource into a project, out of the one it was in. Its owner's to do, who must be able to write in the project.")
    @put
    @route("/{rid}/project")
    @extension("x-texera-permission", "own")
    moveToProject(...RidPath, @body body: MoveToProject): T | Error;

    @doc("Take a resource out of the project it is in, so it is in none. Its owner's to do.")
    @delete
    @route("/{rid}/project")
    @extension("x-texera-permission", "own")
    removeFromProject(...RidPath): T | Error;
  }

  @doc("What every kind that keeps versions answers about them: their list, making one, reading one. A version never changes once it is made. V is the kind's version, VPage the list of them, VCreate what making one takes.")
  interface VersionRoutes<V extends {}, VPage extends {}, VCreate extends {}> {
    @doc("List the versions of a resource, newest first.")
    @get
    @route("/{rid}/versions")
    @extension("x-texera-permission", "read")
    listVersions(...RidPath, ...ConversationContext): Ok<VPage> | Error;

    @doc("Make a new version of a resource, numbered one more than its newest.")
    @post
    @route("/{rid}/versions")
    @extension("x-texera-permission", "write")
    createVersion(...RidPath, @body body: VCreate): V | Error;

    @doc("Read one version of a resource.")
    @get
    @route("/{rid}/versions/{vno}")
    @extension("x-texera-permission", "read")
    getVersion(...RidPath, ...VnoPath, ...ConversationContext): V | Error;
  }
}
