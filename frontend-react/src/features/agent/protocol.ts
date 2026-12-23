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

// What the app and the Agent Service say to each other over a chat's socket, as the service defines it
// (agent-service/src/types/chat.ts). A chat is a conversation of the catalog, a resource like any other
// (components/resource/): the catalog keeps its name, its owner and who it is shared with, and is where chats are
// started, listed, renamed, shared and deleted (api.ts). The service keeps the live part: whoever may read a chat
// watches it, whoever may write in it sends messages and stops the agent, and the agent answers each message in the
// name of the person who wrote it.

/** A dataset or a model, as the agent and the people in a chat name one to each other. */
export interface ResourceReference {
  kind: "dataset" | "model";
  id: number;
  name: string;
  /** The email of its owner. */
  ownerEmail: string;
  description?: string;
  /** A model's framework and format, where its owner said them. */
  framework?: string;
  format?: string;
  /** Its newest version, by its name and by its number, the vno a workflow reads it by with the resource's id. */
  version?: string;
  vno?: number;
}

/** Whether two references name the same dataset or model. */
export const sameResource = (a: ResourceReference, b: ResourceReference) => a.kind === b.kind && a.id === b.id;

/**
 * An operator of a workflow, as a person points the agent to one: what their message is about, as when they ask the
 * agent about an operator from the canvas's menu. It is named by its workflow and its id there, and by what the canvas
 * calls it and its type, for the agent to find it in the workflow it reads.
 */
export interface OperatorReference {
  kind: "operator";
  workflowId: number;
  operatorId: string;
  /** What the canvas calls it: the name it was given, or its type's. */
  name: string;
  operatorType: string;
}

/** What goes with a message: a dataset or a model the person picked, or an operator of the workflow it is about. */
export type Reference = ResourceReference | OperatorReference;

/** Whether two references name the same thing: the same dataset or model, or the same operator of one workflow. */
export function sameReference(a: Reference, b: Reference): boolean {
  if (a.kind === "operator")
    return b.kind === "operator" && a.workflowId === b.workflowId && a.operatorId === b.operatorId;
  return b.kind !== "operator" && sameResource(a, b);
}

/** A reference as a key among others, such as "dataset/7" or "operator/8/op6". */
export const referenceKey = (reference: Reference) =>
  reference.kind === "operator"
    ? `operator/${reference.workflowId}/${reference.operatorId}`
    : `${reference.kind}/${reference.id}`;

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
  /** The datasets and models a person picked to go with their message, and the operator it is about. */
  references?: Reference[];
  toolCalls?: ToolCall[];
  toolResults?: ToolResult[];
}

/**
 * How the agent goes about what the person may want a say in. In manual mode it asks them before it starts a workflow,
 * chooses or makes a computing unit, keeps a dataset or shares something, and what it asks to execute waits until a
 * person approves it. In auto mode it goes ahead. What it changes on the workflow is never asked: it is a draft that
 * everyone who has the workflow open sees at once. The mode goes with each message, and can be changed while the
 * message is answered.
 */
export type AgentMode = "manual" | "auto";

/**
 * What the agent waits on the person for, in manual mode, before it makes or shares something: what it is about to
 * do, and the choices. The first choice is what the agent would do itself. An execution that waits is not among these:
 * the page finds it among the workflow's executions, by the chat it was asked for in.
 */
export interface Approval {
  /** What names it, for the answer to name back. */
  id: string;
  question: string;
  /** What is about to be made or changed, a line each, where the question does not say it all. */
  details?: string[];
  options: { label: string; description?: string }[];
}

/** What a person may do with a chat: read it, also write in it, or, as its owner, also end it. */
export type ChatAccess = "READ" | "WRITE" | "OWN";

/**
 * A chat, as its socket tells it to one of the people who have it open. Its name, its owner and what the person may
 * do with it are the catalog's to say: the service tells them as the catalog had them when it last asked.
 */
export interface ChatInfo {
  /** The rid of the chat's conversation in the catalog. */
  id: number;
  /** The workflow the chat builds: none for a chat started on the start page, until its agent starts one. */
  workflowId?: number;
  /** The conversation's name: "New chat" until the first message, then its first words, until someone renames it. */
  title: string;
  modelType: string;
  /** The conversation's owner. */
  createdBy: ChatAuthor;
  createdAt: number;
  /** "GENERATING" while the agent answers; "AVAILABLE" when it takes a message. */
  state: "UNAVAILABLE" | "AVAILABLE" | "GENERATING" | "STOPPING";
  /** Whose message the agent is answering, while it is. */
  turnOf?: ChatAuthor;
  /** What the agent waits on a person for before it goes on, while it does. */
  asking?: Approval;
  /**
   * What the person who is told this may do with the chat, as the catalog said when the service last asked in their
   * name: with READ they watch; they may not send a message, nor stop the agent. It comes with every telling of the
   * chat, and may change from one to the next.
   */
  accessLevel: ChatAccess;
}

/**
 * What the service tells someone who has a chat open.
 *
 *   snapshot  the whole chat: when the socket opens, and again whenever the chat holds what the page was not told
 *             step by step, as after an answer that stopped without an end. Its steps take the place of what the page
 *             has. Where the chat stops in the middle of an answer that is not under way, the steps end with one
 *             whose id ends in "-cut-off", which says that the answer was cut off, as the answer's end.
 *   step      one step, as it is kept: a step that was told before is told again, by its id, once it is known to be
 *             the answer's last.
 *   chat      the chat again, when something of it changed: the answer under way, its name (after the first step of
 *             the first answer), its workflow, what the agent waits on a person for, or what the person told may do
 *             with it, which they are told alone.
 *   error     what was refused or failed, in words. One that ends the socket is followed by its close: with code
 *             1008 when the person was refused, as one who may not read the chat or whose token is no longer taken,
 *             and with 1011 when the chat could not be opened for another reason, as while the service cannot reach
 *             the catalog. After 1008 the same token is refused again; after 1011 asking again later is right.
 */
export type ChatEvent =
  | { type: "snapshot"; chat: ChatInfo; steps: ChatStep[] }
  | { type: "step"; step: ChatStep }
  | { type: "chat"; chat: ChatInfo }
  | { type: "error"; message: string };

/**
 * What someone who has a chat open asks of it: to answer a message of theirs, to stop the answer under way, to change
 * the mode of the answer under way, or to take their pick of what the agent waits on them for, by its place among the
 * options. All are for those who may write in the chat, which the service asks the catalog each time, in their name:
 * someone who may only read is told so in an `error`, and stays. A dataset or a model that goes with a message is
 * named by its id, a number, and an operator it is about by its workflow's id and its own. A message with no mode is
 * answered in auto mode.
 */
export type ChatCommand =
  | { type: "prompt"; content: string; references?: Reference[]; mode?: AgentMode }
  | { type: "stop" }
  | { type: "mode"; mode: AgentMode }
  | { type: "decide"; id: string; option: number };

/** The name the agent goes by, in a chat as among the people in the workflow's room while it works there. */
export const agentName = "Texera Agent";

/** The tools of the agent whose calls the chat shows as more than a line, by the names the service gives them. */
export const askTool = "ask_user";
/** The tool that writes a batch of operations into the chat's workflow, and the one that executes it. */
export const editTool = "edit_workflow";
export const executeTool = "execute_workflow";
/** The tool of the Texera MCP Server that adds a repository on GitHub as an external resource. */
export const addExternalTool = "add_external_resource";

/** The kinds of resource the agent links to in an answer, which the chat draws as cards. */
export type LinkedKind = ResourceReference["kind"] | "external-resource";

/**
 * A resource's link, as the agent writes it in an answer and its tools give it with each resource they return: the
 * path of the resource's page, such as /datasets/12 (agent-service/src/types/chat.ts).
 */
export const resourceLink = (kind: LinkedKind, id: number) => `/${kind}s/${id}`;

const linked = /^\/(dataset|model|external-resource)s\/(\d+)$/;

/** The resource a link is to, if it is written as a resource's link is. */
export function linkedResource(link: string): { kind: LinkedKind; id: number } | undefined {
  const [, kind, id] = linked.exec(link) ?? [];
  return kind === undefined ? undefined : { kind: kind as LinkedKind, id: Number(id) };
}
