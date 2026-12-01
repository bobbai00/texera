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

// The users a resource can be shared with: the caller, and one found by their email address.
import "@typespec/http";
import "@typespec/openapi";
import "../common.tsp";
import "./core.tsp";

using Http;
using OpenAPI;

namespace Texera;

namespace Routes {
  @tag("Users")
  @route("/users")
  interface UserRoutes {
    @doc("Read who the caller is.")
    @operationId("getCurrentUser")
    @get
    @route("/me")
    @extension("x-texera-permission", "self")
    me(): UserRef | Error;

    @doc("Find the user who has an email address. Not found when no user has it.")
    @operationId("findUser")
    @get
    @extension("x-texera-permission", "self")
    @extension(
      "x-mcp",
      #{
        tool: "find_user",
        description: "Find a user by their exact email address, to share a resource with them.",
        readOnlyHint: true,
      }
    )
    find(
      @doc("The user's email address, in full.")
      @query
      email: string,
    ): UserRef | Error;
  }
}
