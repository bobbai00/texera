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

// environment: the Python an operator runs in, and the packages it runs with. Every environment
// is based on another, down to the built-in Default, which brings Python and the packages
// Texera's own Python code needs; the other built-in environments bring what the built-in
// operators need. A version never changes: a change is a new version, which is built once for
// each Python runtime, hardware and processor, and a computing unit fetches the build.
//
// Its routes are the ones every kind has (../kind-routes.tsp), with its own models.
import "@typespec/http";
import "@typespec/openapi";
import "../../common.tsp";
import "../core.tsp";
import "../kind-routes.tsp";

using Http;
using OpenAPI;

namespace Texera;

@doc("An environment version by its environment and its number: enough to show it and to link to it.")
model EnvironmentVersionRef {
  @doc("The rid of the environment.")
  rid: Rid;

  @doc("The name of the environment.")
  name: string;

  vno: Vno;

  @doc("The key of the environment, when it comes with Texera: `default`, `plotting`.")
  builtinKey?: string;
}

@doc("How far a build has come.")
enum EnvironmentBuildStatus {
  @doc("Waiting for a builder, or for the build it stacks on.")
  PENDING,

  @doc("A builder is building it.")
  BUILDING,

  @doc("Built: a computing unit can fetch it.")
  READY,

  @doc("It could not be built: `error` says why.")
  FAILED,
}

@doc("What a build runs on: CPUs only, or GPUs with CUDA.")
enum EnvironmentHardware {
  CPU,
  GPU,
}

@doc("A version built for one Python runtime, hardware and processor: what a computing unit fetches, once for each machine, and runs read-only.")
model EnvironmentBuild {
  @doc("The id of the build.")
  bid: int32;

  status: EnvironmentBuildStatus;
  hardware: EnvironmentHardware;

  @doc("The processor it is built for: `x86_64` or `aarch64`.")
  arch: string;

  @doc("Whether it is built for the Python runtime this Texera runs. A build for an earlier one is kept for the executions that ran in it.")
  current: boolean;

  @doc("Why it failed, in the builder's words, for a build that failed.")
  error?: string;

  @doc("The exact Python it runs, for a build that is ready: `3.12.11`.")
  pythonFull?: string;

  @doc("Every package it runs with, exactly, those of the versions under it included, for a build that is ready: `nltk==3.9.1`.")
  packages?: string[];

  @doc("The size of its archive, in bytes, for a build that is ready.")
  archiveBytes?: int64;

  @doc("When it was asked for.")
  createdAt: utcDateTime;

  @doc("When it was ready or failed.")
  finishedAt?: utcDateTime;
}

@doc("A version of an environment: what it adds to the version it is based on. It never changes: a change is a new version.")
model EnvironmentVersion {
  @doc("The rid of the environment.")
  rid: Rid;

  vno: Vno;

  @doc("When the version was made.")
  creationTime: utcDateTime;

  @doc("Who made the version, where that is recorded.")
  createdBy?: UserRef;

  @doc("The version this one is based on, whose packages come with it, and an operator that needs it runs in this one too. Absent for a version of Default, which is based on none.")
  base?: EnvironmentVersionRef;

  @doc("The Python it runs, as uv names it: the one a version of Default brings, which every version based on it runs.")
  python: string;

  @doc("What the version adds, one requirement each, as pip reads them: `nltk==3.9.1`.")
  requirements: string[];

  @doc("Whether it is built for GPUs as well as for CPUs.")
  gpu: boolean;

  @doc("Its builds, for each Python runtime, hardware and processor it was built for, the current runtime's first.")
  builds: EnvironmentBuild[];
}

@doc("The versions of an environment, newest first.")
model EnvironmentVersionPage {
  items: EnvironmentVersion[];
}

@doc("A Python environment: a resource with its newest version.")
model Environment extends Resource {
  @doc("The key of an environment that comes with Texera: `default`, `plotting`, `scikit-learn`, `hugging-face`, `reddit`. Absent for one a user made. Every signed-in user may read a built-in environment, and only an administrator adds a version to it.")
  builtinKey?: string;

  @doc("Its newest version.")
  latest: EnvironmentVersion;
}

model EnvironmentPage is Page<Environment>;

@doc("The version a new environment or version is based on.")
model EnvironmentBase {
  @doc("The rid of the environment it is based on, which the caller must be able to read.")
  rid: Rid;

  @doc("The number of that environment's version. Left out, its newest.")
  vno?: Vno;
}

@doc("An environment to make, with its first version.")
model CreateEnvironment {
  @doc("Its name, which no other environment of the caller's has.")
  name: string;

  description?: string;

  @doc("What it is based on. Left out, the newest version of Default.")
  base?: EnvironmentBase;

  @doc("What it adds, one requirement each, as pip reads them: `nltk==3.9.1`. At most 200.")
  requirements: string[];

  @doc("Whether to build it for GPUs as well as for CPUs. Left out, CPUs only.")
  gpu?: boolean;
}

@doc("A new version of an environment. What is left out is what its newest version has, except the base, which moves to the newest version of the same environment.")
model CreateEnvironmentVersion {
  @doc("What it is based on. Left out, the newest version of the environment the newest version is based on.")
  base?: EnvironmentBase;

  @doc("What it adds, one requirement each, as pip reads them. Left out or null, what the newest version adds; empty, nothing.")
  requirements?: string[] | null;

  @doc("Whether to build it for GPUs as well as for CPUs. Left out, as the newest version is.")
  gpu?: boolean;

  @doc("For a version of Default only: the Python it brings, as uv names it (`3.12`). Left out, the newest version's.")
  python?: string;
}

namespace Routes {
  @tag("Environments")
  @route("/environments")
  interface EnvironmentRoutes
    extends KindRoutes<Environment, EnvironmentPage, CreateEnvironment>,
      VersionRoutes<
        EnvironmentVersion,
        EnvironmentVersionPage,
        CreateEnvironmentVersion
      > {}
}

@@operationId(Routes.EnvironmentRoutes.list, "listEnvironments");
@@operationId(Routes.EnvironmentRoutes.create, "createEnvironment");
@@operationId(Routes.EnvironmentRoutes.get, "getEnvironment");
@@operationId(Routes.EnvironmentRoutes.update, "updateEnvironment");
@@operationId(Routes.EnvironmentRoutes.delete, "deleteEnvironment");
@@operationId(Routes.EnvironmentRoutes.moveToProject, "moveEnvironmentToProject");
@@operationId(Routes.EnvironmentRoutes.removeFromProject, "removeEnvironmentFromProject");
@@operationId(Routes.EnvironmentRoutes.listVersions, "listEnvironmentVersions");
@@operationId(Routes.EnvironmentRoutes.createVersion, "createEnvironmentVersion");
@@operationId(Routes.EnvironmentRoutes.getVersion, "getEnvironmentVersion");

@@extension(Routes.EnvironmentRoutes.list,
  "x-mcp",
  #{
    tool: "list_environments",
    description: "List the Python environments the caller can use: the built-in ones (Default, Plotting, Scikit-learn, Hugging Face, Reddit), their own, and the ones shared with them, each with its newest version: the Python, what it adds and whether its build is ready.",
    readOnlyHint: true,
  }
);
@@extension(Routes.EnvironmentRoutes.create,
  "x-mcp",
  #{
    tool: "create_environment",
    description: "Make a Python environment for operators to run in: a name, the packages it adds as pip requirements (`nltk==3.9.1`), and what it is based on (Default unless said). Texera builds it; it can be used once its build is ready.",
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: false,
  }
);
@@extension(Routes.EnvironmentRoutes.getVersion,
  "x-mcp",
  #{
    tool: "get_environment_version",
    description: "Read one version of a Python environment: what it is based on, its Python, the packages it adds, and its builds, with every package each build runs with or why it failed.",
    readOnlyHint: true,
  }
);
