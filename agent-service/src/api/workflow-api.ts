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

import type { WorkflowContent } from "./v1/gen";
import { createAuthHeaders } from "./auth-api";
import { getBackendConfig } from "./backend-api";

export interface Workflow {
  wid: number;
  name: string;
}

/** A workflow with nothing on it, with the settings a new workflow has, as the app makes one. */
const emptyWorkflow: WorkflowContent = {
  versions: [],
  externalResources: [],
  results: [],
  resultVersions: [],
  operations: [],
  reads: [],
  notes: [],
  settings: { dataTransferBatchSize: 400 },
};

/**
 * Makes a new, empty workflow of the user's, named so, as the app does: through the Dashboard Service.
 *
 * @param conversation the rid of the conversation the workflow is made for: it is recorded as made in it, which is what
 *                     shares it with whoever the conversation is shared with
 */
export async function createWorkflow(token: string, name: string, conversation: number): Promise<Workflow> {
  const response = await fetch(`${getBackendConfig().apiEndpoint}/api/workflow/create`, {
    method: "POST",
    headers: { ...createAuthHeaders(token), "Texera-Conversation": String(conversation) },
    body: JSON.stringify({ name, description: "", content: JSON.stringify(emptyWorkflow) }),
  });
  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`Failed to create workflow: ${response.status} ${response.statusText} - ${errorText}`);
  }
  // The answer is the workflow as a dashboard lists it, with the workflow itself inside.
  const { workflow } = (await response.json()) as { workflow: Workflow };
  return workflow;
}
