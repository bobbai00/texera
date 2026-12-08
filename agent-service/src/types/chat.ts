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

// The chats with the agent: what the agent service and the app say to each other about them, over a chat's socket.
// A chat is a conversation of the Resource Catalog Service: the app starts, lists, names, shares and ends chats there,
// and who may read a chat or write in it is the catalog's to say. The agent answers each message in the name of the
// person who wrote it. The app's copy of these shapes is frontend-react/src/features/agent/protocol.ts.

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

/** The kinds of resource the agent links to in an answer, which the chat draws as cards. */
export type LinkedKind = ResourceReference["kind"] | "external-resource";

/**
 * A resource's link, as the agent writes it in an answer: the path of the resource's page in the app, such as
 * /datasets/12. The agent's tools give it with each resource they return, and the chat draws a card where an answer
 * has one on a line of its own (frontend-react/src/features/agent/protocol.ts).
 */
export const resourceLink = (kind: LinkedKind, id: number) => `/${kind}s/${id}`;

/** An operator of the chat's workflow, which a person picks to say that their message is about it. */
export interface OperatorReference {
  kind: "operator";
  /** The workflow it is in: the one the chat builds. */
  workflowId: number;
  operatorId: string;
  /** Its name on the canvas. */
  name: string;
  operatorType: string;
}

/** What a person picks to go with a message: a dataset or a model, or an operator of the chat's workflow. */
export type Reference = ResourceReference | OperatorReference;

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
  /** The datasets and models a person picked to go with their message, and the operators it is about. */
  references?: Reference[];
  toolCalls?: { toolName: string; toolCallId: string; input: unknown }[];
  toolResults?: { toolCallId: string; output: unknown; isError?: boolean }[];
}

/** What a person may do with a chat: read it, also write in it, or, as its owner, also end it. */
export type ChatAccess = "READ" | "WRITE" | "OWN";

/**
 * How the agent goes about what makes or changes something of the person's, a workflow, its operators, a computing
 * unit, a dataset: in "manual" it asks them first and waits, and in "auto" it goes on by itself. Looking things up
 * and executing the workflow are never asked.
 */
export type AgentMode = "manual" | "auto";

/**
 * What the agent waits on the person for, in manual mode, before it makes or changes something. The first option is
 * what the agent would do by itself: it is what switching to auto picks.
 */
export interface Approval {
  /** What names it, for the answer to name back. */
  id: string;
  /** What is asked, in one sentence, such as `Start a new workflow named "Readmission by age"?` */
  question: string;
  /** What would be made or changed, a line each, where the question does not say it all. */
  details?: string[];
  options: { label: string; description?: string }[];
}

/** A chat, as whoever has it open is told it. */
export interface ChatInfo {
  /** The chat's id: the rid of its conversation in the catalog. */
  id: number;
  /** The workflow the chat builds: none for a chat started on the start page, until its agent starts one. */
  workflowId?: number;
  /** The conversation's name. */
  title: string;
  modelType: string;
  /** The conversation's owner. */
  createdBy: ChatAuthor;
  createdAt: number;
  state: AgentState;
  /** Whose message the agent is answering, while it is. */
  turnOf?: ChatAuthor;
  /** The computing unit the agent executes on, once one is chosen. */
  computingUnitId?: number;
  /** What the agent waits on the person for now, while it does: whoever may write in the chat answers it. */
  asking?: Approval;
  /** What the person who is told this may do with the chat. With READ they watch; they may not send a message. */
  accessLevel: ChatAccess;
}

/**
 * What the service tells someone who has a chat open.
 *
 *   snapshot  the whole chat: when the socket opens, and again whenever the chat holds what the page was not told
 *             step by step, as after someone else wrote in it while the agent was answering. Its steps replace what
 *             the page has. Where the chat stops in the middle of an answer that is not under way, the steps end
 *             with one that says the answer was cut off.
 *   step      one step, as it is kept: a step that was told before is told again, by its id, once it is known to be
 *             the answer's last.
 *   chat      the chat again, when something of it changed: the answer under way, its name, its workflow, the unit
 *             it executes on, what the agent waits on the person for, or what the person told may do with it.
 *   error     what was refused or failed, in words. One that ends the socket is followed by its close: with code
 *             1008 when the person was refused, as one who may not read the chat, and with 1011 when the chat could
 *             not be opened for another reason, as while the catalog cannot be reached.
 */
export type ChatEvent =
  | { type: "snapshot"; chat: ChatInfo; steps: ChatStep[] }
  | { type: "step"; step: ChatStep }
  | { type: "chat"; chat: ChatInfo }
  | { type: "error"; message: string };

/**
 * What someone who has a chat open asks of it: to answer a message of theirs, to stop the answer under way, to go
 * on with it in another mode, or to take their answer to what the agent waits on them for. All are for those who
 * may write in the chat, which the catalog is asked each time, in their name: someone who may only read is told so
 * in an `error`, and stays.
 */
export type ChatCommand =
  | {
      type: "prompt";
      content: string;
      /** What the person picked: datasets and models, and operators of the chat's workflow the message is about. */
      references?: Reference[];
      /**
       * The warehouse the person's page has chosen for their executions, where the deployment has them. Where to
       * execute is the agent's to find and the person's to pick in the chat, so no unit is sent.
       */
      warehouseId?: number;
      /** How the agent goes about answering it. Without one, by itself. */
      mode?: AgentMode;
    }
  | { type: "stop" }
  /** The mode from here on: of the answer under way, where there is one. Auto takes what the agent waits for. */
  | { type: "mode"; mode: AgentMode }
  /** The option picked of what the agent waits on the person for, by its place among the options. */
  | { type: "decide"; id: string; option: number };
