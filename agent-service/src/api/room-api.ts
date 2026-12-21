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

// A workflow's room on the shared editing service, as the agent works in it: it reads what the room holds, saved or
// not, makes its changes there, where the people who have the workflow open see them at once and the service saves
// them, and shows itself among those people while it works. Each request is made as the user the agent works for.
// The service's side is frontend-react/shared-editing-service/room-api.ts.

import { env } from "../config/env";
import { createLogger } from "../logger";
import type { WorkflowContent } from "../types/workflow";

const log = createLogger("RoomApi");

/** What the agent shows the people in a room while it works: as a person does, its selection and its pointer. */
export interface RoomPresence {
  name: string;
  selection?: string[];
  pointer?: { x: number; y: number };
}

/** Whether this deployment edits workflows in rooms, so that the agent should too. */
export function roomsInUse(): boolean {
  return env.SHARED_EDITING_ENDPOINT !== undefined;
}

/**
 * A change the room refused because the workflow it would make breaks a rule of the workflow's graph, such as a cycle
 * or two reads into a port that takes one: its message is the room's, which says which rule and where.
 */
export class ChangeRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ChangeRefused";
  }
}

async function call(token: string, path: string, method: string, body?: unknown): Promise<Response> {
  const response = await fetch(new URL(path, env.SHARED_EDITING_ENDPOINT), {
    method,
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!response.ok) {
    const { error } = (await response.json().catch(() => ({}))) as { error?: string };
    if (response.status === 409) throw new ChangeRefused(error ?? "The change breaks a rule of the workflow.");
    throw new Error(`The shared editing service answered ${response.status}${error ? `: ${error}` : ""}`);
  }
  return response;
}

/** The workflow as its room holds it, saved or not, and whether the user may only look at it. */
export async function readRoom(
  token: string,
  workflowId: number
): Promise<{ content: WorkflowContent; readonly: boolean }> {
  return (await (await call(token, `/rooms/${workflowId}`, "GET")).json()) as {
    content: WorkflowContent;
    readonly: boolean;
  };
}

/**
 * Makes in the room the changes that turn `base`, what the agent read, into `content`, and only those: what someone
 * changed in the room meanwhile stays. The service saves them before it answers.
 *
 * @returns the workflow as the room holds it now, with the others' changes
 * @throws ChangeRefused when the workflow the change would make breaks a rule of the workflow's graph
 */
export async function changeRoom(
  token: string,
  workflowId: number,
  base: WorkflowContent,
  content: WorkflowContent
): Promise<WorkflowContent> {
  const answer = (await (await call(token, `/rooms/${workflowId}/changes`, "POST", { base, content })).json()) as {
    content: WorkflowContent;
  };
  return answer.content;
}

/**
 * Shows the agent among the people in the room, or no longer, once its work is done. Showing it is a courtesy: it
 * never fails the agent's work.
 */
export async function tellPresence(token: string, workflowId: number, presence: RoomPresence | null): Promise<void> {
  try {
    await call(token, `/rooms/${workflowId}/presence`, "PUT", presence);
  } catch (error) {
    log.debug({ workflowId, err: error }, "could not show the agent in the room");
  }
}
