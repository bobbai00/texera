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

// The kinds, and the shapes every kind shares.
import "@typespec/http";
import "@typespec/openapi";
import "../common.tsp";

using Http;
using OpenAPI;

namespace Texera;

@doc("The kinds of resource. A resource says its kind in the singular; a path names it in the plural (KindPlural).")
@extension(
  "x-texera-kind",
  #[
    #{ kind: "workflow", plural: "workflows", versioned: true },
    #{ kind: "dataset", plural: "datasets", versioned: true },
    #{ kind: "model", plural: "models", versioned: true },
    #{ kind: "computing-unit", plural: "computing-units", versioned: false },
    #{ kind: "warehouse", plural: "warehouses", versioned: false },
    #{ kind: "environment", plural: "environments", versioned: true },
    #{ kind: "execution", plural: "executions", versioned: false },
    #{ kind: "conversation", plural: "conversations", versioned: false },
    #{
      kind: "external-resource",
      plural: "external-resources",
      versioned: false,
    },
    #{ kind: "project", plural: "projects", versioned: false },
    #{ kind: "result", plural: "results", versioned: true }
  ]
)
enum ResourceKind {
  workflow,
  dataset,
  `model`,
  computingUnit: "computing-unit",
  warehouse,
  environment,
  execution,
  conversation,
  externalResource: "external-resource",
  project,
  result,
}

@doc("A kind as a path names it: its plural.")
enum KindPlural {
  workflows,
  datasets,
  models,
  computingUnits: "computing-units",
  warehouses,
  environments,
  executions,
  conversations,
  externalResources: "external-resources",
  projects,
  results,
}

@doc("What a resource's access list gives a user: to read it, or to read and change it.")
enum Privilege {
  READ,
  WRITE,
}

@doc("What a user may do with a resource. Each level includes the ones before it: with READ they read it, with WRITE they also change it and who it is shared with, and with OWN they also delete it.")
enum AccessLevel {
  NONE,
  READ,
  WRITE,
  OWN,
}

@doc("A user, as much as another user may see of them.")
model UserRef {
  uid: Uid;

  @doc("The name the user goes by.")
  name: string;

  email?: string;
}

@doc("A resource by its rid, with its kind and its name: enough to show it and to link to it.")
model ResourceRef {
  rid: Rid;
  kind: ResourceKind;
  name: string;
}

@doc("A resource of any kind, with what every kind has in common, as the caller sees it.")
model Resource {
  rid: Rid;
  kind: ResourceKind;
  name: string;
  description?: string;

  @doc("When the resource was made.")
  creationTime: utcDateTime;

  @doc("The user who made the resource, where that is recorded.")
  createdBy?: UserRef;

  @doc("The user who owns the resource.")
  owner: UserRef;

  @doc("Whether every signed-in user may read the resource.")
  isPublic: boolean;

  @doc("The conversation that made the resource, for a resource made in one.")
  createdIn?: ResourceRef;

  @doc("The project the resource is in, for a resource in one.")
  project?: ResourceRef;

  @doc("The caller's own level on the resource.")
  accessLevel: AccessLevel;

  @doc("The conversation or the project that gives the caller their level, when it comes through one: the resource was made in that conversation, or is in that project, which is shared with the caller.")
  sharedThrough?: ResourceRef;
}

@doc("One page of a list.")
model Page<T> {
  items: T[];

  @doc("Where the next page starts, to send back as `cursor`. Absent on the last page.")
  nextCursor?: string;
}

model ResourcePage is Page<Resource>;

@doc("What of a resource to change. A field that is left out stays as it is.")
model UpdateResource {
  name?: string;
  description?: string;

  @doc("Whether every signed-in user may read the resource.")
  isPublic?: boolean;
}

@doc("The project to put a resource into.")
model MoveToProject {
  @doc("The rid of the project.")
  project: Rid;
}

@doc("A version of a resource: a state of it that was kept, read again by its number.")
model Version {
  rid: Rid;
  vno: Vno;

  @doc("When the version was made.")
  creationTime: utcDateTime;

  @doc("The name the version was given, where it has one.")
  name?: string;
}

@doc("The versions of a resource, newest first.")
model VersionPage {
  items: Version[];
}

@doc("The kind that a path names.")
model KindPath {
  @doc("The kind of resource, in the plural, as paths name it: `workflows` for a workflow, `computing-units` for a computing unit.")
  @path
  kind: KindPlural;
}

@doc("The resource that a path names, by its kind and its rid.")
model ResourcePath {
  ...KindPath;

  @doc("The rid of the resource.")
  @path
  rid: Rid;
}

@doc("How a list is paged.")
model Paging {
  @doc("The most items to answer with.")
  @query
  limit?: int32;

  @doc("Where the page starts: the `nextCursor` of the page before it. Left out for the first page.")
  @query
  cursor?: string;
}

@doc("How a list of resources is narrowed and paged.")
model ResourceFilter {
  @doc("Words to look for in the names and the descriptions.")
  @query
  q?: string;

  @doc("True for only what others shared with the caller: what the caller may read and does not own.")
  @query
  shared?: boolean;

  @doc("Only what one conversation made: the rid of that conversation.")
  @query
  createdIn?: Rid;

  @doc("Only what is in one project: the rid of that project.")
  @query
  project?: Rid;

  ...Paging;
}

@doc("The project a request makes a resource in.")
model ProjectContext {
  @doc("The rid of the project a resource the request creates goes into, which the caller must be able to write in. Left out, it goes into the project of the conversation the request is made for, if that is in one, and otherwise into none.")
  @header("Texera-Project")
  project?: Rid;
}

@doc("The conversation a request is made for.")
model ConversationContext {
  @doc("The rid of the conversation the request is made for, when it is made for one: a resource the request creates is recorded as made in that conversation, and one it reads as read by it.")
  @header("Texera-Conversation")
  conversation?: Rid;
}

@doc("Whether an agent works on its own. In auto mode it executes a workflow without asking; in manual mode a person approves each execution it asks for before it starts.")
enum AgentMode {
  auto,
  manual,
}

@doc("The agent a request is made by, for the person whose token the request presents. A request that names none is the person's own.")
model AgentContext {
  @doc("The name of the agent, as people see it among those at work on a workflow and beside what it did.")
  @header("Texera-Agent")
  agent?: string;

  @doc("The mode the agent works in. Left out, manual.")
  @header("Texera-Agent-Mode")
  agentMode?: AgentMode;

  @doc("The message of the conversation that the agent answers, by its place in the conversation, starting at 1.")
  @header("Texera-Message")
  message?: int32;
}
