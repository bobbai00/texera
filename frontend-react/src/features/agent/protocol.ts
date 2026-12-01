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

// What the app and the Agent Service say to each other about the chats with the agent, as the service defines it
// (agent-service/src/types/chat.ts). A chat started on the start page has no workflow and is its creator's alone,
// until the agent starts a workflow for it. A chat of a workflow is for everyone who may open the workflow. The agent
// answers each message in the name of the person who wrote it.

/** A dataset or a model, as the agent and the people in a chat name one to each other. */
export interface ResourceReference {
  kind: "dataset" | "model";
  id: number;
  name: string;
  /** The email of its owner, which is part of every path into it. */
  ownerEmail: string;
  description?: string;
  /** A model's framework and format, where its owner said them. */
  framework?: string;
  format?: string;
  /** Its newest version, by name, and that version's path: /dataset/<owner>/<name>/<version>, or /model/… */
  version?: string;
  path?: string;
}

/** Whether two references name the same dataset or model. */
export const sameResource = (a: ResourceReference, b: ResourceReference) => a.kind === b.kind && a.id === b.id;

/** Who wrote a message. */
export interface ChatAuthor {
  uid: number;
  name: string;
}

export interface ToolCall {
  toolName: string;
  toolCallId: string;
  input: unknown;
}

export interface ToolResult {
  toolCallId: string;
  /** What the tool said: text, or text with what the app draws from, such as the datasets a search found. */
  output: unknown;
  isError?: boolean;
}

/** One step of a chat: a person's message, or one step of the agent's answer to it. */
export interface ChatStep {
  id: string;
  /** The message a step belongs to: a person's message and every step of the answer to it share one. */
  messageId: string;
  role: "user" | "agent";
  content: string;
  timestamp: number;
  /** Whether this is the last step of the agent's answer. */
  isEnd: boolean;
  author?: ChatAuthor;
  /** The datasets and models a person picked to go with their message. */
  references?: ResourceReference[];
  toolCalls?: ToolCall[];
  toolResults?: ToolResult[];
}

/** A chat, as a list of chats shows it. */
export interface ChatInfo {
  id: string;
  /** The workflow the chat builds: none for a chat started on the start page, until its agent starts one. */
  workflowId?: number;
  title: string;
  modelType: string;
  createdBy: ChatAuthor;
  createdAt: number;
  /** "GENERATING" while the agent answers; "AVAILABLE" when it takes a message. */
  state: "UNAVAILABLE" | "AVAILABLE" | "GENERATING" | "STOPPING";
  /** Whose message the agent is answering, while it is. */
  turnOf?: ChatAuthor;
  /** The computing unit the agent executes on, once one is chosen. */
  computingUnitId?: number;
}

/** What the service tells everyone who has a chat open. */
export type ChatEvent =
  | { type: "snapshot"; chat: ChatInfo; steps: ChatStep[] }
  | { type: "step"; step: ChatStep }
  | { type: "chat"; chat: ChatInfo }
  | { type: "error"; message: string };

/** What someone who has a chat open asks of it. */
export type ChatCommand =
  { type: "prompt"; content: string; references?: ResourceReference[]; warehouseId?: number } | { type: "stop" };

/** The name the agent goes by, in a chat as among the people in the workflow's room while it works there. */
export const agentName = "Texera Agent";

/** The tools of the agent whose calls the chat shows as more than a line, by the names the service gives them. */
export const askTool = "ask_user";
export const listTool = "list_resources";
export const keepTool = "keep_as_dataset";
