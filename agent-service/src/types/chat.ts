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

// The chats with the agent: what the agent service and the app say to each other about them. A chat without a
// workflow is its creator's alone; a chat of a workflow is for everyone who may open the workflow. The agent answers
// each message in the name of the person who wrote it. The app's copy of these shapes is
// frontend-react/src/features/agent/protocol.ts.

import type { AgentState } from "./agent";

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

/** Who wrote a message. */
export interface ChatAuthor {
  uid: number;
  name: string;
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
  toolCalls?: { toolName: string; toolCallId: string; input: unknown }[];
  toolResults?: { toolCallId: string; output: unknown; isError?: boolean }[];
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
  state: AgentState;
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
  | {
      type: "prompt";
      content: string;
      references?: ResourceReference[];
      /**
       * The warehouse the person's page has chosen for their executions, where the deployment has them. Where to
       * execute is the agent's to find and the person's to pick in the chat, so no unit is sent.
       */
      warehouseId?: number;
    }
  | { type: "stop" };
