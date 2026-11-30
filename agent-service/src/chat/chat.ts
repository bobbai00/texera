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

// The chats with the agent. A chat starts on its creator's start page, with no workflow, or in a workflow's editor,
// as that workflow's. Without a workflow it is its creator's alone; the agent starts one when asked to build, and from
// then on the chat is the workflow's, as a chat started in the editor is: everyone who may open the workflow may read
// it and write in it. Everyone who has a chat open sees each message and each step of the agent's answer as it comes.
// The agent answers one message at a time, in the name of the person who wrote it: with their token it reads their
// datasets and models, changes the workflow, and executes it. Chats are kept in memory, as this service's other
// agents are, until the catalog keeps conversations.

import { createOpenAI } from "@ai-sdk/openai";
import { TexeraAgent } from "../agent/texera-agent";
import { extractUserFromToken, validateToken } from "../api/auth-api";
import { getBackendConfig } from "../api/backend-api";
import { retrieveWorkflow } from "../api/workflow-api";
import { createLogger } from "../logger";
import { AgentState, DEFAULT_AGENT_SETTINGS, type ReActStep, type UserInfo } from "../types/agent";
import type { ChatAuthor, ChatCommand, ChatEvent, ChatInfo, ChatStep, ResourceReference } from "../types/chat";

const log = createLogger("Chat");

/** The name the agent goes by in a chat, and in the workflow's room while it works there. */
export const chatAgentName = "Texera Agent";
const untitled = "New chat";
/** What a chat's agent may add besides what every agent may: the operators that bring a model into a dataflow. */
const chatOperatorTypes = [...DEFAULT_AGENT_SETTINGS.allowedOperatorTypes, "FileScan", "DualInputPortsPythonUDFV2"];
const mostReferences = 10;

/** A request to a chat that is refused, with the HTTP status that says why. */
export class ChatRefusal extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** Someone who has a chat open: who they are, the token they came with, and the way to tell them something. */
export interface ChatMember {
  user: UserInfo;
  token: string;
  send: (data: string) => void;
}

/** Who a token is for, if it is one. */
export function userOf(token: string | undefined): UserInfo {
  if (!token || !validateToken(token)) throw new ChatRefusal(401, "A valid token is needed.");
  return extractUserFromToken(token);
}

/**
 * Who a token is for, once the backend has let them open the workflow with it. Every request about a workflow's
 * chats is checked so: the Dashboard service verifies the token, and refuses someone who may not open the workflow.
 */
export async function memberOf(token: string | undefined, workflowId: number): Promise<UserInfo> {
  const user = userOf(token);
  if (!Number.isInteger(workflowId)) throw new ChatRefusal(404, "There is no such workflow.");
  try {
    await retrieveWorkflow(token!, workflowId);
  } catch {
    throw new ChatRefusal(403, "This user may not open the workflow.");
  }
  return user;
}

/**
 * Who a token is for, once they may read the chat: its creator, for a chat without a workflow, and anyone the backend
 * lets open the workflow, for a chat of one. Someone else is told there is no such chat, as there is none for them.
 */
export async function readerOf(token: string | undefined, chat: Chat | undefined): Promise<UserInfo> {
  const user = userOf(token);
  if (!chat) throw new ChatRefusal(404, "There is no such chat.");
  const { workflowId } = chat;
  if (workflowId !== undefined) return memberOf(token, workflowId);
  if (chat.createdBy.uid !== user.uid) throw new ChatRefusal(404, "There is no such chat.");
  return user;
}

const authorOf = ({ uid, name }: UserInfo): ChatAuthor => ({ uid, name });

/** A step as the people in a chat are told it: without what only the agent keeps, such as the workflow before it. */
export function chatStepOf(step: ReActStep): ChatStep {
  return {
    id: step.id,
    messageId: step.messageId,
    role: step.role,
    content: step.content,
    timestamp: step.timestamp,
    isEnd: step.isEnd,
    ...(step.author && { author: authorOf(step.author) }),
    ...(step.references && { references: step.references }),
    ...(step.toolCalls && { toolCalls: step.toolCalls }),
    ...(step.toolResults && { toolResults: step.toolResults }),
  };
}

/** The references a message came with, as far as they are what they should be. */
function referencesOf(sent: unknown): ResourceReference[] {
  if (!Array.isArray(sent)) return [];
  const text = (value: unknown) => (typeof value === "string" && value.length <= 2000 ? value : undefined);
  return sent.slice(0, mostReferences).flatMap((each): ResourceReference[] => {
    const { kind, id, name, ownerEmail, description, framework, format, version, path } = (each ?? {}) as Record<
      string,
      unknown
    >;
    if ((kind !== "dataset" && kind !== "model") || typeof id !== "number" || !text(name) || !text(ownerEmail)) {
      return [];
    }
    return [
      {
        kind,
        id,
        name: name as string,
        ownerEmail: ownerEmail as string,
        ...(text(description) && { description: text(description) }),
        ...(text(framework) && { framework: text(framework) }),
        ...(text(format) && { format: text(format) }),
        ...(text(version) && { version: text(version) }),
        ...(text(path) && { path: text(path) }),
      },
    ];
  });
}

export class Chat {
  readonly id: string;
  readonly modelType: string;
  readonly createdBy: ChatAuthor;
  readonly createdAt = Date.now();
  readonly agent: TexeraAgent;
  private title = untitled;
  private readonly members = new Map<string, ChatMember>();
  /** Whose message the agent is answering, while it is. One message is answered at a time. */
  private turnOf: ChatAuthor | undefined;
  /** The workflow and the computing unit everyone was last told the chat has. */
  private told: { workflowId?: number; computingUnitId?: number } = {};

  constructor(id: string, modelType: string, creator: UserInfo, agent: TexeraAgent) {
    this.id = id;
    this.modelType = modelType;
    this.createdBy = authorOf(creator);
    this.agent = agent;
  }

  /** The workflow the chat builds: the one it was started in, or the one its agent started. None before that. */
  get workflowId(): number | undefined {
    return this.agent.getDelegateConfig()?.workflowId;
  }

  info(): ChatInfo {
    const { workflowId, computingUnitId } = this.agent.getDelegateConfig() ?? {};
    return {
      id: this.id,
      ...(workflowId !== undefined && { workflowId }),
      title: this.title,
      modelType: this.modelType,
      createdBy: this.createdBy,
      createdAt: this.createdAt,
      state: this.turnOf ? AgentState.GENERATING : this.agent.getState(),
      ...(this.turnOf && { turnOf: this.turnOf }),
      ...(computingUnitId !== undefined && { computingUnitId }),
    };
  }

  steps(): ChatStep[] {
    return this.agent.getReActSteps().map(chatStepOf);
  }

  /** Someone opens the chat: they are told all of it, and then each thing as it happens. */
  join(key: string, member: ChatMember): void {
    this.members.set(key, member);
    this.tell(member, { type: "snapshot", chat: this.info(), steps: this.steps() });
  }

  leave(key: string): void {
    this.members.delete(key);
  }

  /** What someone who has the chat open asks of it. */
  async receive(key: string, command: ChatCommand): Promise<void> {
    const member = this.members.get(key);
    if (!member) return;
    if (command.type === "stop") {
      this.agent.stop();
      return;
    }
    if (command.type !== "prompt") {
      this.tell(member, {
        type: "error",
        message: `"${String((command as { type?: unknown }).type)}" is not asked here.`,
      });
      return;
    }
    const content = typeof command.content === "string" ? command.content.trim() : "";
    if (!content) {
      this.tell(member, { type: "error", message: "A message needs words." });
      return;
    }
    if (this.turnOf) {
      this.tell(member, {
        type: "error",
        message: `The agent is answering ${this.turnOf.name}. Wait until it is done, or stop it.`,
      });
      return;
    }
    await this.answer(member, content, referencesOf(command.references), command.warehouseId);
  }

  /** The agent answers one person's message, and everyone who has the chat open follows the answer. */
  private async answer(
    member: ChatMember,
    content: string,
    references: ResourceReference[],
    warehouseId: unknown
  ): Promise<void> {
    this.turnOf = authorOf(member.user);
    if (this.title === untitled) this.title = content.split("\n")[0].slice(0, 60);
    // What the person's page chose as the warehouse of their executions, which each message says anew.
    this.agent.setDelegateWarehouse(typeof warehouseId === "number" ? warehouseId : undefined);
    this.agent.setStepCallback(step => {
      this.broadcast({ type: "step", step: chatStepOf(step) });
      // A step may have started the workflow, or chosen where the agent executes: everyone's page then follows.
      const { workflowId, computingUnitId } = this.agent.getDelegateConfig() ?? {};
      if (workflowId !== this.told.workflowId || computingUnitId !== this.told.computingUnitId) this.tellChat();
    });
    this.tellChat();
    try {
      await this.agent.sendMessage(content, "chat", { token: member.token, author: member.user, references });
      // The last step of the answer is only known to be the last once the answer is over.
      const last = this.agent.getReActSteps().at(-1);
      if (last) this.broadcast({ type: "step", step: chatStepOf(last) });
    } catch (error) {
      log.error({ chatId: this.id, err: error }, "a turn failed");
      this.broadcast({ type: "error", message: error instanceof Error ? error.message : String(error) });
    } finally {
      this.agent.setStepCallback(null);
      this.turnOf = undefined;
      this.tellChat();
    }
  }

  private tellChat(): void {
    const chat = this.info();
    this.told = { workflowId: chat.workflowId, computingUnitId: chat.computingUnitId };
    this.broadcast({ type: "chat", chat });
  }

  private tell(member: ChatMember, event: ChatEvent): void {
    member.send(JSON.stringify(event));
  }

  private broadcast(event: ChatEvent): void {
    const data = JSON.stringify(event);
    for (const [key, member] of this.members) {
      try {
        member.send(data);
      } catch {
        // Someone whose socket is gone is told nothing more.
        this.members.delete(key);
      }
    }
  }

  destroy(): void {
    this.agent.stop();
    this.agent.destroy();
    this.members.clear();
  }
}

const chats = new Map<string, Chat>();
let chatCounter = 0;

/**
 * Starts a chat: of a workflow, for someone who may open it, or, with none, one of the person's own, whose agent
 * starts a workflow when asked to build.
 */
export async function createChat(modelType: string, token: string | undefined, workflowId?: number): Promise<Chat> {
  const creator = workflowId === undefined ? userOf(token) : await memberOf(token, workflowId);
  const { modelsEndpoint } = getBackendConfig();
  // The model is reached in the name of whoever a turn is for: the gateway takes their token, not a key of ours.
  const modelFor = (userToken: string) =>
    createOpenAI({ baseURL: `${modelsEndpoint}/api`, apiKey: userToken }).chat(modelType);
  const id = `chat-${++chatCounter}-${crypto.randomUUID().slice(0, 8)}`;
  const agent = new TexeraAgent({
    model: modelFor(token!),
    modelType,
    agentId: id,
    agentName: chatAgentName,
    userToken: token,
    modelFor,
    conversational: true,
  });
  await agent.initialize();
  agent.setDelegateConfig({ userToken: token!, userInfo: creator, ...(workflowId !== undefined && { workflowId }) });
  agent.updateSettings({ allowedOperatorTypes: chatOperatorTypes });
  const chat = new Chat(id, modelType, creator, agent);
  chats.set(id, chat);
  log.info({ chatId: id, workflowId, userId: creator.uid }, "created chat");
  return chat;
}

/** A chat, by its id, whoever may read it. */
export function chatOf(id: string): Chat | undefined {
  return chats.get(id);
}

/** A workflow's chats, oldest first. */
export function chatsOf(workflowId: number): Chat[] {
  return [...chats.values()].filter(chat => chat.workflowId === workflowId);
}

/** The chats someone started, oldest first, with a workflow or without. */
export function chatsBy(uid: number): Chat[] {
  return [...chats.values()].filter(chat => chat.createdBy.uid === uid);
}

export function deleteChat(chat: Chat): void {
  chat.destroy();
  chats.delete(chat.id);
}

/** Forgets every chat. Used by tests to start each case from an empty store. */
export function _resetChatsForTests(): void {
  for (const chat of chats.values()) chat.destroy();
  chats.clear();
  chatCounter = 0;
}
