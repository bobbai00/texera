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

// Lineage: what a resource came from and what came of it, version by version. A workflow version
// reads dataset and model versions, and its operators may be made from a repository's code; an
// execution executes a workflow version and keeps results. This is the graph a resource's lineage
// page draws; the workflow canvas is the detail of one version.

import "@typespec/http";
import "@typespec/openapi";
import "../common.tsp";
import "./core.tsp";

using Http;
using OpenAPI;

namespace Texera;

@doc("A version of a resource on a lineage graph.")
model LineageVersion {
  vno: Vno;

  @doc("The version's own id, by which its resource's page shows it: a dataset's, a model's or a kept result's version id, or a workflow's version id.")
  id: int32;

  @doc("The name the version was given, where it has one, as a dataset's or a model's version has.")
  name?: string;

  @doc("When the version was made.")
  creationTime: utcDateTime;

  @doc("Who made it, by name, where the version records it.")
  createdBy?: string;

  @doc("For a workflow version: how many executions of it there are. The graph has the newest of them.")
  executions?: int32;
}

@doc("A resource on a lineage graph, with the versions of it that took part, the newest first.")
model LineageResource {
  rid: Rid;
  kind: ResourceKind;

  @doc("Its name. Absent for a resource the caller may not read, which stands unnamed where a version the caller may read names it.")
  name?: string;

  @doc("Whether the caller may read it.")
  readable: boolean;

  @doc("The versions of it that took part, the newest first. None for a resource without versions, such as a repository, which is pinned at its revision.")
  versions: LineageVersion[];

  @doc("For a repository: the revision it is pinned at.")
  revision?: string;
}

@doc("The computing unit an execution executed on, with its size as the unit was made.")
model LineageUnit {
  cuid: int32;
  name: string;

  @doc("The CPU of its main node, as Kubernetes counts it, such as `2`.")
  cpu?: string;

  @doc("The memory of its main node, as Kubernetes counts it, such as `2Gi`.")
  memory?: string;

  @doc("The GPUs of its main node.")
  gpu?: int32;
}

@doc("How an execution stands.")
enum LineageOutcome {
  running,
  completed,
  failed,
  killed,
}

@doc("An execution of a workflow version on the graph.")
model LineageExecution {
  eid: int32;

  @doc("The workflow it executed.")
  workflow: Rid;

  @doc("The version of the workflow it executed.")
  vno: Vno;

  name: string;
  outcome: LineageOutcome;
  startedAt: utcDateTime;

  @doc("When it ended; absent while it is running.")
  endedAt?: utcDateTime;

  @doc("Who started it, by name: whoever asked for it, or the person the agent asked for it for, in their chat.")
  startedBy?: string;

  @doc("Whether the agent asked for it, in a chat, for whoever started it.")
  askedByAgent: boolean;

  @doc("Who approved it, by name: whoever picked Approve when the agent asked to execute. None for a person's own execution, which needs no approval, nor for one the agent asked for without asking first.")
  approvedBy?: string;

  @doc("How many of the results on the graph it kept.")
  kept: int32;

  @doc("How many of those it reused from an earlier execution instead of computing them.")
  reused: int32;

  @doc("The computing unit it executed on, when the caller may see it.")
  unit?: LineageUnit;
}

@doc("A result an execution kept: what one output port of an operator gave.")
model LineageResult {
  @doc("The execution that kept it.")
  eid: int32;

  operatorId: string;

  @doc("The operator's name, as the version that was executed has it, or its type.")
  operatorName: string;

  @doc("The output port it came out of, counting from 0.")
  port: int32;

  @doc("How many rows it has, once it is complete.")
  rows?: int64;

  @doc("The execution it was reused from, when it was not computed in this one.")
  reusedFrom?: int32;
}

@doc("An operator of a workflow version that an arrow joins: one that reads the source, or was made from it.")
model LineagePart {
  operatorId: string;

  @doc("The operator's name, as the version has it, or its type.")
  operatorName: string;

  @doc("The file of the source it names: a file of a dataset or model version, or a file of a repository. Absent where it names a version as a whole.")
  file?: string;

  @doc("For a repository: the function the operator was made from.")
  symbol?: string;

  @doc("An execution of the version executed this operator, or reused its result.")
  executed: boolean;
}

@doc("What an arrow says of the workflow version it goes into.")
enum LineageRelation {
  @doc("The workflow version reads the source, a dataset or model version.")
  reads,

  @doc("Operators of the workflow version were made from the source's code, a repository.")
  madeFrom,
}

@doc("A version of a resource, by its rid and its number; no number for a resource without versions.")
model LineageEnd {
  rid: Rid;
  vno?: Vno;
}

@doc("An arrow from a source into a workflow version that reads it or was made from it, with the operators it joins.")
model LineageEdge {
  from: LineageEnd;
  to: LineageEnd;
  relation: LineageRelation;

  @doc("An execution of the workflow version executed one of the operators, or reused its result; false while the version only names the source.")
  executed: boolean;

  @doc("The operators it joins, each with what it names of the source, in the order the version has them: an operator made from two functions of a file is here twice, once with each.")
  parts: LineagePart[];
}

@doc("The lineage of a resource: what it came from and what came of it, version by version.")
model Lineage {
  @doc("The resource whose lineage it is.")
  rid: Rid;

  resources: LineageResource[];

  @doc("The newest first, at most three of each workflow version.")
  executions: LineageExecution[];

  results: LineageResult[];
  edges: LineageEdge[];
}

@doc("The resource whose lineage is asked for.")
model LineagePath {
  @doc("The rid of the resource.")
  @path
  rid: Rid;
}

namespace Routes {
  @tag("Lineage")
  @route("/resources/{rid}/lineage")
  interface LineageRoutes {
    @doc("The lineage of a resource. For a workflow: its executed versions and its newest, what each reads and was made from, their executions and results. For a dataset, a model or a repository, only what came of it: the workflow versions that read it or were made from it, their executions, and the results of the operators that use it and of those after them.")
    @operationId("getLineage")
    @get
    @extension("x-texera-permission", "read")
    get(...LineagePath): Lineage | Error;
  }
}
