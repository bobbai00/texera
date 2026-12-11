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
  if (typeof data.content === "string") {
    data.content = JSON.parse(data.content as unknown as string);
  }
  return data;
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
  if (typeof workflow.content === "string") {
    workflow.content = JSON.parse(workflow.content as unknown as string);
  }
  return workflow;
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
  if (typeof data.content === "string") {
    data.content = JSON.parse(data.content as unknown as string);
  }
  return data;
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
