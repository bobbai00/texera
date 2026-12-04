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

// Who a resource is shared with, the same for every kind, and the access check that the
// other services ask.
import "@typespec/http";
import "@typespec/openapi";
import "../common.tsp";
import "./core.tsp";

using Http;
using OpenAPI;

namespace Texera;

@doc("One user a resource is shared with, and what they were given.")
model AccessEntry {
  user: UserRef;
  privilege: Privilege;
}

@doc("Who may reach a resource: its owner, everyone if it is public, and the users it is shared with.")
model AccessList {
  owner: UserRef;

  @doc("Whether every signed-in user may read the resource.")
  isPublic: boolean;

  @doc("The users the resource is shared with.")
  entries: AccessEntry[];

  @doc("For a conversation: the resources it made, which are shared with everyone the conversation is shared with.")
  follows?: ResourceRef[];

  @doc("For a resource made in a conversation: that conversation, whose people reach the resource too.")
  through?: ResourceRef;

  @doc("For a resource in a project: that project, whose people reach the resource too.")
  project?: ResourceRef;
}

@doc("What to give a user on a resource.")
model GrantAccess {
  privilege: Privilege;
}

@doc("A question about the caller's access: do they hold at least this level on this resource?")
model AccessCheck {
  rid: Rid;

  @doc("The level asked about.")
  level: AccessLevel;
}

@doc("The answer to an access check.")
model AccessDecision {
  @doc("Whether the caller holds at least the level asked about.")
  decision: boolean;

  @doc("The level the caller does hold.")
  level: AccessLevel;
}

@doc("The user that a path names.")
model UserPath {
  @doc("The uid of the user. `find_user` finds it from an email address.")
  @path
  uid: Uid;
}

namespace Routes {
  @tag("Access")
  @route("/{kind}/{rid}/access")
  interface AccessRoutes {
    @doc("Read who a resource is shared with.")
    @operationId("listAccess")
    @get
    @extension("x-texera-permission", "read")
    @extension(
      "x-mcp",
      #{
        tool: "list_access",
        description: "List who can reach a resource: its owner, whether it is public, and each user it is shared with and whether they may read or write.",
        readOnlyHint: true,
      }
    )
    list(...ResourcePath): AccessList | Error;

    @doc("Share a resource with a user, or change what they were given.")
    @operationId("grantAccess")
    @put
    @route("/{uid}")
    @extension("x-texera-permission", "write")
    @extension(
      "x-mcp",
      #{
        tool: "share_resource",
        description: "Share a resource with a user: give them READ, to read it, or WRITE, to read and change it. Find the user's uid with find_user.",
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
      }
    )
    grant(...ResourcePath, ...UserPath, @body body: GrantAccess):
      | AccessEntry
      | Error;

    @doc("Stop sharing a resource with a user. Write to take back someone else's access; read is enough to give up your own.")
    @operationId("revokeAccess")
    @delete
    @route("/{uid}")
    @extension("x-texera-permission", "read")
    @extension(
      "x-mcp",
      #{
        tool: "unshare_resource",
        description: "Stop sharing a resource with a user: they lose what they were given on it.",
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
      }
    )
    revoke(...ResourcePath, ...UserPath): void | Error;
  }

  @tag("Access")
  @route("/access/evaluation")
  interface AccessCheckRoutes {
    @doc("Check the caller's access to one resource, for a service that must decide before it serves them.")
    @operationId("evaluateAccess")
    @post
    @extension("x-texera-permission", "self")
    evaluate(@body body: AccessCheck): AccessDecision | Error;
  }
}
