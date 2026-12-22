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

import { getBackendConfig } from "./backend-api";
import { createAuthHeaders } from "./auth-api";
import { listVersions } from "./v1/gen";
import { env } from "../config/env";
import type { WorkflowContent } from "../types/workflow";

export interface Workflow {
  wid: number;
  name: string;
  description?: string;
  content: WorkflowContent;
  creationTime?: number;
  lastModifiedTime?: number;
  isPublished?: boolean;
}

interface WorkflowPersistRequest {
  wid?: number;
  name: string;
  description?: string;
  content: string;
  isPublic?: boolean;
}

const WORKFLOW_BASE_URL = "workflow";

/** A workflow with nothing on it, with the settings a new workflow has, as the app makes one. */
export function emptyWorkflow(): WorkflowContent {
  return {
    versions: [],
    externalResources: [],
    results: [],
    resultVersions: [],
    operations: [],
    reads: [],
    notes: [],
    settings: { dataTransferBatchSize: 400 },
  };
}

/**
 * Saved content as the agent reads it, as the app's parseContent does: a workflow that was never saved, or saved
 * empty, is the empty workflow, and the parts a hand-made workflow may leave out are filled in.
 */
function parseContent(saved: unknown): WorkflowContent {
  const parsed = (
    typeof saved === "string" ? (saved ? JSON.parse(saved) : {}) : (saved ?? {})
  ) as Partial<WorkflowContent>;
  const empty = emptyWorkflow();
  return { ...empty, ...parsed, settings: { ...empty.settings, ...parsed.settings } };
}

export async function persistWorkflow(
  token: string,
  wid: number,
  name: string,
  content: WorkflowContent,
  description?: string
): Promise<Workflow> {
  const config = getBackendConfig();
  const url = `${config.apiEndpoint}/api/${WORKFLOW_BASE_URL}/persist`;

  const response = await fetch(url, {
    method: "POST",
    headers: createAuthHeaders(token),
    body: JSON.stringify({
      wid,
      name,
      description: description || "",
      content: JSON.stringify(content),
      isPublic: false,
    } as WorkflowPersistRequest),
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`Failed to persist workflow: ${response.status} ${response.statusText} - ${errorText}`);
  }

  const data = (await response.json()) as Workflow;
  return { ...data, content: parseContent(data.content) };
}

/**
 * Makes a new workflow of the user's, with this name and content, as the apps do: through the Dashboard Service.
 *
 * @param conversation the rid of the conversation the workflow is made for, when it is made for one: the request
 *                     then says so, and the workflow is recorded as made in that conversation
 */
export async function createWorkflow(
  token: string,
  name: string,
  content: WorkflowContent,
  conversation?: number
): Promise<Workflow> {
  const config = getBackendConfig();
  const url = `${config.apiEndpoint}/api/${WORKFLOW_BASE_URL}/create`;

  const response = await fetch(url, {
    method: "POST",
    headers: {
      ...createAuthHeaders(token),
      ...(conversation !== undefined && { "Texera-Conversation": String(conversation) }),
    },
    body: JSON.stringify({ name, description: "", content: JSON.stringify(content) }),
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`Failed to create workflow: ${response.status} ${response.statusText} - ${errorText}`);
  }

  // The answer is the workflow as a dashboard lists it, with the workflow itself inside.
  const { workflow } = (await response.json()) as { workflow: Workflow };
  return { ...workflow, content: parseContent(workflow.content) };
}

export async function retrieveWorkflow(token: string, wid: number, signal?: AbortSignal): Promise<Workflow> {
  const config = getBackendConfig();
  const url = `${config.apiEndpoint}/api/${WORKFLOW_BASE_URL}/${wid}`;

  const response = await fetch(url, {
    method: "GET",
    headers: createAuthHeaders(token),
    signal,
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`Failed to retrieve workflow: ${response.status} ${response.statusText} - ${errorText}`);
  }

  const data = (await response.json()) as Workflow;
  return { ...data, content: parseContent(data.content) };
}

/**
 * The number of the workflow's newest version, as the catalog numbers a workflow's versions from 1: what the
 * workflow as it was last saved is kept as. The catalog is asked through the gateway, as the user whose token it is.
 *
 * @returns none when the workflow has no version, or when the catalog does not say
 */
export async function newestVersion(token: string, wid: number): Promise<number | undefined> {
  const { data } = await listVersions({
    baseUrl: `${env.TEXERA_GATEWAY_ENDPOINT}/api`,
    auth: token,
    path: { kind: "workflows", rid: wid },
  });
  return data?.items.at(0)?.vno;
}
