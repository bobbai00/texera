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

import { request } from "@playwright/test";
import { admin, Backend, type Credentials, gateway, projectMember, projectOwner, reader } from "./backend.ts";

/**
 * Runs once before all tests: checks that the backend answers, registers the people tests share with and the two who
 * work in a project, makes sure there is a computing unit to execute on and a warehouse for the results, and deletes
 * the datasets, models, workflows, agents, environments and projects of a run that stopped early, the admin's and the
 * reader's, who copies a public workflow. The function it returns runs after all tests, and deletes theirs.
 */
export default async function globalSetup(): Promise<() => Promise<void>> {
  await asAdmin(async backend => {
    for (const person of [reader, projectOwner, projectMember]) {
      await backend.registerUser(person);
      await backend.activateUser(person.username);
    }
    await backend.ensureComputingUnit();
    await backend.ensureWarehouse();
    await deleteWhatTestsMade(backend);
  });
  await signedInAs(reader, deleteWhatTestsMade);
  await signedInAs(projectOwner, deleteWhatAProjectTestMade);
  return async () => {
    await asAdmin(deleteWhatTestsMade);
    await signedInAs(reader, deleteWhatTestsMade);
    await signedInAs(projectOwner, deleteWhatAProjectTestMade);
  };
}

async function deleteWhatTestsMade(backend: Backend): Promise<void> {
  await backend.deleteTestAgents();
  await backend.deleteTestDatasets();
  await backend.deleteTestModels();
  await backend.deleteTestWorkflows();
  await backend.deleteTestEnvironments();
}

/** What the owner in e2e/project/projects.spec.ts made, and the project they worked in, which counts as none again. */
async function deleteWhatAProjectTestMade(backend: Backend): Promise<void> {
  await backend.workInNoProject();
  await backend.deleteTestProjects();
  await deleteWhatTestsMade(backend);
}

async function asAdmin(task: (backend: Backend) => Promise<void>): Promise<void> {
  await signedInAs(admin, task);
}

async function signedInAs(user: Credentials, task: (backend: Backend) => Promise<void>): Promise<void> {
  const backend = await Backend.signIn(request, user).catch((error: unknown) => {
    throw new Error(`Cannot sign in to Texera at ${gateway}. Is the test backend running (yarn stack:up)?`, {
      cause: error,
    });
  });
  try {
    await task(backend);
  } finally {
    await backend.dispose();
  }
}
