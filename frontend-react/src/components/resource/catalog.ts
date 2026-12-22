/**
 * Licensed to the Apache Software Foundation (ASF) under one
 * or more contributor license agreements.  See the NOTICE file
 * distributed with this work for additional information
 * regarding copyright ownership.  The ASF licenses this file
 * to you under the Apache License, Version 2.0 (the
 * "License"); you may not use this file except in compliance
 * with the License.  You may obtain a copy of the License at
 *
 *   http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing,
 * software distributed under the License is distributed on an
 * "AS IS" BASIS, WITHOUT WARRANTIES OR CONDITIONS OF ANY
 * KIND, either express or implied.  See the License for the
 * specific language governing permissions and limitations
 * under the License.
 */

// The Texera API (api/), which the Resource Catalog Service serves under /api/v1: what every kind of resource shares,
// who each is shared with, the chats with the agent, the external resources with their files, the Python
// environments with their versions and builds, and what executions recorded of each operation of a workflow. Its
// client is generated from the contract into gen/, which is never edited; this file sets that client up, once, and
// hands on the calls the app makes. Whatever calls the API imports from here, never from gen/, so that no call is made
// before the client is set up. A call sends the sign-in's token, and one that fails throws an ApiError, as api() does
// for every other service.

import { ApiError } from "@/lib/api-client";
import type { ResourceKind } from "@/lib/resource";
import { getSignedInUser, signOut } from "@/lib/sign-in";
import { client } from "@/lib/contract/gen/client.gen";
import { kindOf } from "@/lib/contract/gen/kinds.gen";
import type { KindPlural } from "@/lib/contract/gen/types.gen";

client.setConfig({
  // The address in full: the client makes a Request of it before it sends it, which a bare path is not enough for
  // everywhere the app's code runs.
  baseUrl: `${window.location.origin}/api`,
  auth: () => getSignedInUser()?.token,
  // Every answer of the API is JSON, whatever the server or a gateway before it calls it: one that is not fails.
  parseAs: "json",
  throwOnError: true,
});

// What the client throws is the body of the service's refusal, {code, message}, or whatever kept the answer from
// being read. The app shows an Error's message, and tries again only what an ApiError's status says may pass.
client.interceptors.error.use((error, response, request) => {
  // A call that whoever asked gave up, as a query whose page has gone, has not failed.
  if (request?.signal.aborted) return error;
  if (!response) return new ApiError(0, "Could not reach the server. Check your connection and try again.");
  if (response.ok) return new ApiError(response.status, "The server sent a response that could not be read.");
  // A 401 to a call that carried a token means the server no longer accepts it, so the sign-in ends.
  if (response.status === 401 && request?.headers.has("Authorization")) signOut();
  const message = (error as { message?: unknown } | null)?.message;
  return new ApiError(
    response.status,
    typeof message === "string" && message ? message : `The server returned an error (${response.status}).`,
    error
  );
});

/** A kind as the API's paths name it, in the plural: "computing-units" for a computing unit. */
export function kindPath(kind: ResourceKind): KindPlural {
  return kindOf(kind).plural;
}

export {
  createConversation,
  createEnvironment,
  createEnvironmentVersion,
  createProject,
  deleteConversation,
  deleteEnvironment,
  deleteExternalResource,
  deleteResource,
  findUser,
  getEnvironment,
  getEnvironmentVersion,
  getExternalResource,
  getLineage,
  getOperatorExecutionHistory,
  getResource,
  getResourceOfKind,
  getVersion,
  grantAccess,
  listAccess,
  listConversations,
  listEnvironments,
  listEnvironmentVersions,
  listExternalResourceFiles,
  listExternalResources,
  listOperatorExecutions,
  listProjects,
  listResources,
  moveToProject,
  readExternalResourceFile,
  removeFromProject,
  revokeAccess,
  searchResources as searchCatalog,
  updateResource,
} from "@/lib/contract/gen/sdk.gen";
export type {
  AccessLevel as CatalogAccessLevel,
  AccessList,
  Conversation,
  CreateEnvironment as CatalogCreateEnvironment,
  CreateEnvironmentVersion as CatalogCreateEnvironmentVersion,
  Environment as CatalogEnvironment,
  EnvironmentBuild as CatalogEnvironmentBuild,
  EnvironmentVersion as CatalogEnvironmentVersion,
  EnvironmentVersionRef as CatalogEnvironmentVersionRef,
  ExecutionEnvironment as CatalogExecutionEnvironment,
  ExecutionMessage,
  ExternalFileContent,
  ExternalFileList,
  ExternalResource as CatalogExternalResource,
  Lineage,
  LineageExecution,
  LineagePart,
  LineageResource,
  LineageResult,
  LineageUnit,
  LineageVersion,
  OperatorExecution,
  OperatorExecutionRef,
  OperatorOutput,
  OperatorRead,
  Resource as CatalogResource,
  ResourceRef as CatalogResourceRef,
} from "@/lib/contract/gen/types.gen";
