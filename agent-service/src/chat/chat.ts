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
// datasets and models, changes the workflow, and executes it.
//
// What a chat is, and every message of it, is kept in the chat store (chat-store.ts) and nowhere else. A Chat here is
// a chat that is open in this process: the people who have it open, the answer under way, and the agent, which reads
// the chat's messages from the store and adds to them there. It is made from what the store holds whenever someone
// opens the chat, so a chat goes on after a restart from where it stopped.

import { createOpenAI } from "@ai-sdk/openai";
import type { LanguageModel } from "ai";
import { TexeraAgent } from "../agent/texera-agent";
import type { Conversation } from "../agent/conversation";
import { isErrorResult } from "../agent/tools/tools-utility";
import { extractUserFromToken, validateToken } from "../api/auth-api";
import { getBackendConfig } from "../api/backend-api";
import { retrieveWorkflow } from "../api/workflow-api";
import { createLogger } from "../logger";
import { AgentState, type UserInfo } from "../types/agent";
import type { ChatAuthor, ChatCommand, ChatEvent, ChatInfo, ChatStep, ResourceReference } from "../types/chat";
import { chatStore, InMemoryChatStore, useChatStore, type ChatMessage, type StoredChat } from "./chat-store";

const log = createLogger("Chat");

/** The name the agent goes by in a chat, and in the workflow's room while it works there. */
export const chatAgentName = "Texera Agent";
const untitled = "New chat";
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
export async function readerOf(token: string | undefined, chat: StoredChat | undefined): Promise<UserInfo> {
  const user = userOf(token);
  if (!chat) throw new ChatRefusal(404, "There is no such chat.");
  const { workflowId } = chat;
  if (workflowId !== undefined) return memberOf(token, workflowId);
  if (chat.createdBy.uid !== user.uid) throw new ChatRefusal(404, "There is no such chat.");
  return user;
}

const authorOf = ({ uid, name }: UserInfo): ChatAuthor => ({ uid, name });

/** The words of a message's content, whether it is text or text in parts. */
function wordsOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.map(part => (part?.type === "text" && typeof part.text === "string" ? part.text : "")).join("");
}

/**
 * A step as the people in a chat are told it, from the messages it added to the chat: a person's message as they
 * wrote it, under their name, or what the agent said, the tools it called and what they answered. A message only
 * the model reads adds nothing to it.
 *
 * @param isEnd whether it is the last step of the agent's answer
 */
export function chatStepOf(messages: ChatMessage[], isEnd: boolean): ChatStep {
  const [first] = messages;
  const step = { id: first.step, messageId: first.turn, timestamp: first.sentAt };
  if (first.message.role === "user") {
    return {
      ...step,
      role: "user",
      content: first.shown?.text ?? wordsOf(first.message.content),
      isEnd: true,
      ...(first.sender && { author: first.sender }),
      ...(first.shown?.references && { references: first.shown.references }),
    };
  }
  const said: string[] = [];
  const toolCalls: NonNullable<ChatStep["toolCalls"]> = [];
  const toolResults: NonNullable<ChatStep["toolResults"]> = [];
  for (const { message, shown, modelOnly } of messages) {
    if (modelOnly) continue;
    if (message.role === "assistant") {
      said.push(wordsOf(message.content));
      if (typeof message.content === "string") continue;
      for (const part of message.content) {
        if (part.type === "tool-call") {
          toolCalls.push({ toolName: part.toolName, toolCallId: part.toolCallId, input: part.input });
        }
      }
    } else if (message.role === "tool") {
      for (const part of message.content) {
        if (part.type !== "tool-result") continue;
        // What the model read of the result, unless the tool answered with more than words: then that.
        const read = "value" in part.output ? part.output.value : undefined;
        const { type } = part.output;
        toolResults.push({
          toolCallId: part.toolCallId,
          output: shown?.outputs?.[part.toolCallId] ?? read,
          isError: type === "error-text" || type === "error-json" || type === "execution-denied" || isErrorResult(read),
        });
      }
    }
  }
  return { ...step, role: "agent", content: said.join(""), isEnd, toolCalls, toolResults };
}

/**
 * A chat's steps, first to last, from its messages as they are kept. An answer's last step is the one that no step
 * of the same turn follows, once the turn is over.
 *
 * @param turnInProgress the turn the agent is answering now, if it is answering one
 */
export function chatStepsOf(messages: ChatMessage[], turnInProgress?: string): ChatStep[] {
  const steps: ChatMessage[][] = [];
  for (const message of messages) {
    const last = steps.at(-1);
    if (last && last[0].step === message.step) last.push(message);
    else steps.push([message]);
  }
  return steps.map((step, at) => {
    const { turn } = step[0];
    const next = steps[at + 1];
    return chatStepOf(step, (next === undefined || next[0].turn !== turn) && turn !== turnInProgress);
  });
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

/** A chat as a list of chats shows it, while it is not open here: no answer is under way. */
const infoOf = (stored: StoredChat): ChatInfo => ({
  id: stored.id,
  ...(stored.workflowId !== undefined && { workflowId: stored.workflowId }),
  title: stored.title,
  modelType: stored.modelType,
  createdBy: stored.createdBy,
  createdAt: stored.createdAt,
  state: AgentState.AVAILABLE,
});

/** A chat that is open in this process. */
export class Chat {
  readonly id: string;
  readonly agent: TexeraAgent;
  /** The chat as the store holds it: what it last answered when the chat was made or changed there. */
  private stored: StoredChat;
  private readonly members = new Map<string, ChatMember>();
  /** Whose message the agent is answering, while it is. One message is answered at a time. */
  private turnOf: ChatAuthor | undefined;
  /** The workflow and the computing unit everyone was last told the chat has. */
  private told: { workflowId?: number; computingUnitId?: number } = {};

  constructor(stored: StoredChat, agent: TexeraAgent) {
    this.id = stored.id;
    this.stored = stored;
    this.agent = agent;
  }

  get createdBy(): ChatAuthor {
    return this.stored.createdBy;
  }

  /** The workflow the chat builds: the one it was started in, or the one its agent started. None before that. */
  get workflowId(): number | undefined {
    return this.stored.workflowId;
  }

  /** Takes the chat as the store holds it now, after something of it was changed there. */
  keptAs(stored: StoredChat): void {
    this.stored = stored;
  }

  info(): ChatInfo {
    const { computingUnitId } = this.agent.getDelegateConfig() ?? {};
    return {
      ...infoOf(this.stored),
      state: this.turnOf ? AgentState.GENERATING : this.agent.getState(),
      ...(this.turnOf && { turnOf: this.turnOf }),
      ...(computingUnitId !== undefined && { computingUnitId }),
    };
  }

  /** The chat's steps so far, from its messages as the store keeps them, read in the name of whoever asks. */
  async steps(token: string): Promise<ChatStep[]> {
    const kept = await chatStore(token).load(this.id);
    return chatStepsOf(kept?.messages ?? [], this.agent.getTurnInProgress());
  }

  /** Someone opens the chat: they are told all of it, and then each thing as it happens. */
  async join(key: string, member: ChatMember): Promise<void> {
    // They hear what happens from here on, and are then told the chat as it is kept, which holds all before.
    this.members.set(key, member);
    try {
      this.tell(member, { type: "snapshot", chat: this.info(), steps: await this.steps(member.token) });
    } catch (error) {
      this.members.delete(key);
      throw error;
    }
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
    /** The step everyone was told last, by the messages it added to the chat. */
    let last: ChatMessage[] | undefined;
    try {
      // A chat is called after the first thing said in it.
      if (this.stored.title === untitled) {
        this.stored = await chatStore(member.token).rename(this.id, content.split("\n")[0].slice(0, 60));
      }
      // What the person's page chose as the warehouse of their executions, which each message says anew.
      this.agent.setDelegateWarehouse(typeof warehouseId === "number" ? warehouseId : undefined);
      // A step is told once the messages it adds to the chat are kept: what everyone is told is what the store holds.
      this.agent.setStepCallback((_step, messages) => {
        if (messages.length === 0) return;
        last = messages;
        this.broadcast({ type: "step", step: chatStepOf(messages, false) });
        // A step may have started the workflow, or chosen where the agent executes: everyone's page then follows.
        const { computingUnitId } = this.agent.getDelegateConfig() ?? {};
        if (this.workflowId !== this.told.workflowId || computingUnitId !== this.told.computingUnitId) this.tellChat();
      });
      this.tellChat();
      await this.agent.sendMessage(content, "chat", { token: member.token, author: member.user, references });
    } catch (error) {
      log.error({ chatId: this.id, err: error }, "a turn failed");
      this.broadcast({ type: "error", message: error instanceof Error ? error.message : String(error) });
    } finally {
      this.agent.setStepCallback(null);
      // The last step of the answer is only known to be the last once the answer is over, however it ended.
      if (last) this.broadcast({ type: "step", step: chatStepOf(last, true) });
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

  /** The chat is no longer open here. What the store holds of it stays. */
  destroy(): void {
    this.agent.stop();
    this.agent.destroy();
    this.members.clear();
  }
}

/** The model an agent thinks with, reached in the name of a user. */
type ModelOf = (modelType: string, token: string) => LanguageModel;

/** The gateway takes the token of whoever a turn is for, not a key of ours. */
const gatewayModel: ModelOf = (modelType, token) =>
  createOpenAI({ baseURL: `${getBackendConfig().modelsEndpoint}/api`, apiKey: token }).chat(modelType);

let modelOf = gatewayModel;

/** The chats that are open here, by id. Each is made from what the store holds, and made again once it is gone. */
const open = new Map<string, Chat>();
/** The chats being opened, so that two people who open one at the same moment are given the same. */
const opening = new Map<string, Promise<Chat>>();

/**
 * The chat as it is open here, for someone who may read it: the one that is open already, or one made now from what
 * the store holds, with an agent that goes on from the chat's messages.
 */
async function opened(stored: StoredChat, token: string, user: UserInfo): Promise<Chat> {
  const already = open.get(stored.id) ?? opening.get(stored.id);
  if (already) return already;
  const making = make(stored, token, user).finally(() => opening.delete(stored.id));
  opening.set(stored.id, making);
  return making;
}

async function make(stored: StoredChat, token: string, user: UserInfo): Promise<Chat> {
  const { id, modelType, workflowId } = stored;
  let chat: Chat | undefined;
  // The store is asked in the name of whoever the agent works for now: the person whose message it answers, and
  // before the first of them, whoever opened the chat.
  const store = () => chatStore(agent.getDelegateConfig()?.userToken ?? token);
  // The agent's conversation is the chat's messages in the store: it reads them there, and adds to them there.
  const conversation: Conversation = {
    messages: async () => (await store().load(id))?.messages ?? [],
    append: message => store().append(id, message),
    setWorkflow: async startedId => {
      const kept = await store().setWorkflow(id, startedId);
      chat?.keptAs(kept);
    },
  };
  const agent: TexeraAgent = new TexeraAgent({
    model: modelOf(modelType, token),
    modelType,
    agentId: id,
    agentName: chatAgentName,
    userToken: token,
    // The model is reached in the name of whoever a turn is for.
    modelFor: userToken => modelOf(modelType, userToken),
    conversational: true,
    conversation,
  });
  await agent.initialize();
  agent.setDelegateConfig({ userToken: token, userInfo: user, ...(workflowId !== undefined && { workflowId }) });
  await agent.resume();
  chat = new Chat(stored, agent);
  open.set(id, chat);
  return chat;
}

/**
 * Starts a chat: of a workflow, for someone who may open it, or, with none, one of the person's own, whose agent
 * starts a workflow when asked to build.
 */
export async function createChat(modelType: string, token: string | undefined, workflowId?: number): Promise<Chat> {
  const creator = workflowId === undefined ? userOf(token) : await memberOf(token, workflowId);
  const stored = await chatStore(token!).create({
    title: untitled,
    modelType,
    createdBy: authorOf(creator),
    ...(workflowId !== undefined && { workflowId }),
  });
  log.info({ chatId: stored.id, workflowId, userId: creator.uid }, "created chat");
  return opened(stored, token!, creator);
}

/** Opens a chat for someone who may read it, as their socket does: whether or not it is open here already. */
export async function openChat(id: string, token: string | undefined): Promise<{ chat: Chat; user: UserInfo }> {
  // Who may read it is asked of the chat as it is kept, whether or not it is open here.
  const stored = await storedOf(id, token);
  const user = await readerOf(token, stored);
  return { chat: await opened(stored!, token!, user), user };
}

/** A chat as it is kept, asked in the name of whoever the token is for: no one without a token is told of any. */
async function storedOf(id: string, token: string | undefined): Promise<StoredChat | undefined> {
  userOf(token);
  return (await chatStore(token!).load(id))?.chat;
}

/** A chat that is open here, by its id. */
export function chatOf(id: string): Chat | undefined {
  return open.get(id);
}

/** A chat as a list shows it: as it is open here, with the answer under way, or else as it is kept. */
const listed = (stored: StoredChat): ChatInfo => open.get(stored.id)?.info() ?? infoOf(stored);

/** A workflow's chats, oldest first, for someone who may open the workflow. */
export async function chatsOf(workflowId: number, token: string | undefined): Promise<ChatInfo[]> {
  await memberOf(token, workflowId);
  return (await chatStore(token!).listByWorkflow(workflowId)).map(listed);
}

/** The chats someone started, oldest first, with a workflow or without. */
export async function chatsBy(token: string | undefined): Promise<ChatInfo[]> {
  const { uid } = userOf(token);
  return (await chatStore(token!).listByUser(uid)).map(listed);
}

/** Ends a chat, for whoever started it: it is gone from the store, and no longer open here. */
export async function deleteChat(id: string, token: string | undefined): Promise<void> {
  const stored = await storedOf(id, token);
  const user = await readerOf(token, stored);
  if (stored!.createdBy.uid !== user.uid) throw new ChatRefusal(403, "Only whoever started a chat may end it.");
  await chatStore(token!).delete(id);
  open.get(id)?.destroy();
  open.delete(id);
}

/**
 * Forgets every chat that is open here, and leaves the store as it is: what a restart of the service does. Used by
 * tests, to show that a chat goes on from what the store holds.
 */
export function _closeChatsForTests(): void {
  for (const chat of open.values()) chat.destroy();
  open.clear();
  opening.clear();
}

/** Has the chats' agents think with another model than the gateway's. Used by tests, which script one. */
export function _useChatModelForTests(another?: ModelOf): void {
  modelOf = another ?? gatewayModel;
}

/** Forgets every chat, in the store too. Used by tests to start each case from an empty store. */
export function _resetChatsForTests(): void {
  _closeChatsForTests();
  _useChatModelForTests();
  useChatStore(new InMemoryChatStore());
}
