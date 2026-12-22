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

// The chats with the agent, as they are live. A chat is a conversation of the Resource Catalog Service: the app
// starts, lists, names, shares and ends chats there, and the catalog says who may read a chat and who may write in
// it. What this service adds is the chat while people have it open: everyone who has it open sees each message and
// each step of the agent's answer as it comes, and the agent answers one message at a time, in the name of the
// person who wrote it. With their token it reads their datasets and models, changes the workflow, executes it, and
// keeps the chat's messages.
//
// What a chat is, and every message of it, is kept in the chat store (chat-store.ts) and nowhere else. A Chat here
// is a chat that someone has open in this process: the people who have it open, the answer under way, and the agent,
// which reads the chat's messages from the store and adds to them there. It is made from what the store holds when
// someone opens the chat, and dropped when the last of them has left. So a chat goes on from where it stopped, after
// a restart of the service as after everyone closed it.

import { createOpenAI } from "@ai-sdk/openai";
import type { LanguageModel } from "ai";
import { TexeraAgent } from "../agent/texera-agent";
import { ConversationMovedOn, CUT_OFF, cutOffStep, turnCutOffIn, type Conversation } from "../agent/conversation";
import { isErrorResult } from "../agent/tools/tools-utility";
import { extractUserFromToken, validateToken } from "../api/auth-api";
import { getBackendConfig } from "../api/backend-api";
import { createLogger } from "../logger";
import { AgentState, type UserInfo } from "../types/agent";
import type {
  AgentMode,
  ChatAccess,
  ChatAuthor,
  ChatCommand,
  ChatEvent,
  ChatInfo,
  ChatStep,
  Reference,
} from "../types/chat";
import { catalogChatStore } from "./catalog-chat-store";
import { ChatMovedOn, ChatStoreError, type ChatMessage, type ChatStoreFor, type StoredChat } from "./chat-store";

const log = createLogger("Chat");

/** The chat store, asked in the name of a user: the Resource Catalog Service. */
const chatStore: ChatStoreFor = catalogChatStore;

/** The name the agent goes by in a chat, and in the workflow's room while it works there. */
export const chatAgentName = "Texera Agent";
const mostReferences = 10;

/** What someone is told who may read a chat and asks for what only its writers may. */
const READ_ONLY = "You can read this chat but not write in it.";
const NO_SUCH_CHAT = "There is no such chat.";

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
  /** What they may do with the chat, as the catalog last said when it was asked in their name. */
  accessLevel: ChatAccess;
  send: (data: string) => void;
  /** Ends their connection, with a socket's close code and its reason. */
  close: (code: number, reason: string) => void;
}

/** Who a token is for, if it is one. */
export function userOf(token: string | undefined): UserInfo {
  if (!token || !validateToken(token)) throw new ChatRefusal(401, "A valid token is needed.");
  return extractUserFromToken(token);
}

const authorOf = ({ uid, name }: UserInfo): ChatAuthor => ({ uid, name });

const saidBy = (error: unknown): string => (error instanceof Error ? error.message : String(error));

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
      content: wordsOf(first.message.content),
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
 * An answer that was cut off, as when the service stopped under it, is shown as ended so, by a step that is not in
 * the chat yet: opening a chat adds nothing to it, so that someone who may only read it can open it. The next
 * message in the chat is what writes that step into it, under the same id (the agent's endCutOffAnswer). An answer
 * that is under way is not one that was cut off.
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
  const stopsIn = turnCutOffIn(messages);
  const cutOff = stopsIn === turnInProgress ? undefined : stopsIn;
  const told = steps.map((step, at) => {
    const { turn } = step[0];
    const next = steps[at + 1];
    const over = turn !== turnInProgress && turn !== cutOff;
    return chatStepOf(step, (next === undefined || next[0].turn !== turn) && over);
  });
  if (cutOff !== undefined) {
    told.push({
      id: cutOffStep(cutOff),
      messageId: cutOff,
      role: "agent",
      content: CUT_OFF,
      timestamp: messages.at(-1)!.sentAt,
      isEnd: true,
      toolCalls: [],
      toolResults: [],
    });
  }
  return told;
}

/**
 * The references a message came with, as far as they are what they should be: datasets and models, and operators of
 * the chat's workflow. An operator of another workflow, or one sent to a chat that has no workflow, is none.
 *
 * @param workflowId the workflow the chat builds, where it has one
 */
function referencesOf(sent: unknown, workflowId: number | undefined): Reference[] {
  if (!Array.isArray(sent)) return [];
  const text = (value: unknown) => (typeof value === "string" && value.length <= 2000 ? value : undefined);
  return sent.slice(0, mostReferences).flatMap((each): Reference[] => {
    const fields = (each ?? {}) as Record<string, unknown>;
    const { kind, id, name, ownerEmail, description, framework, format, version, vno } = fields;
    if (kind === "operator") {
      const { workflowId: of, operatorId, operatorType } = fields;
      if (workflowId === undefined || of !== workflowId || !text(operatorId) || !text(name) || !text(operatorType)) {
        return [];
      }
      return [
        {
          kind: "operator",
          workflowId,
          operatorId: operatorId as string,
          name: name as string,
          operatorType: operatorType as string,
        },
      ];
    }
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
        ...(Number.isInteger(vno) && { vno: vno as number }),
      },
    ];
  });
}

/**
 * A chat's messages as this process has read them from the store: a copy, and nothing but one. It is brought up to
 * date by reading what the chat holds after the copy's last message, and it grows by adding to the chat in the
 * store, after that same last message. So the copy holds what the store holds up to its last message, in the
 * store's order, and a chat that was opened is read once and then only as far as it grew.
 *
 * One thing is asked of the store at a time, so that what it answers is taken in the order it happened.
 */
class ChatMessages {
  private readonly copy: ChatMessage[] = [];
  /** The place in the chat of the copy's last message: 0 while the chat is known to hold none. */
  private last = 0;
  private asked: Promise<unknown> = Promise.resolve();

  constructor(private readonly id: number) {}

  /** The messages as they were last read, without asking the store. */
  get known(): ChatMessage[] {
    return [...this.copy];
  }

  /** Whether the chat held no message when it was last read. */
  get none(): boolean {
    return this.last === 0;
  }

  /** All the chat's messages, in the name of a user: what the chat holds beyond the copy is read now. */
  read(token: string): Promise<ChatMessage[]> {
    return this.inOrder(async () => {
      this.take(await chatStore(token).messages(this.id, this.last));
      return this.known;
    });
  }

  /**
   * Adds messages to the chat in the name of a user, after the last one the copy holds: all of them or none. It
   * fails with ChatMovedOn, and adds nothing, when the chat holds more than the copy by then.
   *
   * @returns the messages as they are kept
   */
  add(token: string, messages: ChatMessage[]): Promise<ChatMessage[]> {
    return this.inOrder(async () => {
      if (messages.length === 0) return [];
      const added = await chatStore(token).append(this.id, messages, this.last);
      this.take(added);
      return added.messages;
    });
  }

  private take({ messages, last }: { messages: ChatMessage[]; last: number }): void {
    this.copy.push(...messages);
    this.last = last;
  }

  private inOrder<T>(ask: () => Promise<T>): Promise<T> {
    const answered = this.asked.then(ask);
    this.asked = answered.catch(() => undefined);
    return answered;
  }
}

/** A chat that someone has open in this process. */
export class Chat {
  readonly id: number;
  readonly agent: TexeraAgent;
  /** The chat as the store last said it, apart from what the person it was asked for may do with it. */
  private kept: Omit<StoredChat, "accessLevel">;
  private readonly messages: ChatMessages;
  private readonly members = new Map<string, ChatMember>();
  /**
   * Whose message is being answered, from the moment it arrives: one message is answered at a time, and a second
   * one is refused meanwhile.
   */
  private taken: ChatAuthor | undefined;
  /** Whose message the agent is answering, as everyone is told: once the catalog said that they may write here. */
  private turnOf: ChatAuthor | undefined;
  /** What everyone was last told the chat is called, builds and executes on. */
  private told: { title: string; workflowId?: number; computingUnitId?: number };
  private destroyed = false;

  constructor(stored: StoredChat, agent: TexeraAgent, messages: ChatMessages) {
    const { accessLevel: _accessLevel, ...kept } = stored;
    this.id = stored.id;
    this.kept = kept;
    this.agent = agent;
    this.messages = messages;
    this.told = {
      title: kept.title,
      workflowId: kept.workflowId,
      computingUnitId: agent.getDelegateConfig()?.computingUnitId,
    };
  }

  /** Whether the chat is of any use here still: someone has it open, or a message of it is being answered. */
  get inUse(): boolean {
    return this.members.size > 0 || this.taken !== undefined;
  }

  /**
   * Takes the chat as the store says it now, and tells everyone the chat again when what they were told of it has
   * changed: its name, as after the catalog named it, or the workflow it builds.
   */
  keptAs(stored: StoredChat): void {
    const { accessLevel: _accessLevel, ...kept } = stored;
    this.kept = kept;
    if (kept.title !== this.told.title || kept.workflowId !== this.told.workflowId) this.tellChat();
  }

  /** The chat as one person who has it open is told it: with what they may do with it. */
  info({ accessLevel }: Pick<ChatMember, "accessLevel">): ChatInfo {
    const { id, workflowId, title, modelType, createdBy, createdAt } = this.kept;
    const { computingUnitId } = this.agent.getDelegateConfig() ?? {};
    const asking = this.agent.getAsking();
    return {
      id,
      ...(workflowId !== undefined && { workflowId }),
      title,
      modelType,
      createdBy,
      createdAt,
      state: this.turnOf ? AgentState.GENERATING : this.agent.getState(),
      ...(this.turnOf && { turnOf: this.turnOf }),
      ...(computingUnitId !== undefined && { computingUnitId }),
      ...(asking && { asking }),
      accessLevel,
    };
  }

  /**
   * Someone opens the chat: they are told all of it, and then each thing as it happens.
   *
   * @param stored the chat as the store just said it to them
   */
  async join(key: string, member: ChatMember, stored: StoredChat): Promise<void> {
    this.keptAs(stored);
    // They hear what happens from here on, and are then told the chat as it is kept, which holds all before.
    this.members.set(key, member);
    try {
      const messages = await this.messages.read(member.token);
      this.tell(key, {
        type: "snapshot",
        chat: this.info(member),
        steps: chatStepsOf(messages, this.agent.getTurnInProgress()),
      });
    } catch (error) {
      this.leave(key);
      throw error;
    }
  }

  /** Someone no longer has the chat open. A chat nobody has open, and that answers nothing, is dropped here. */
  leave(key: string): void {
    if (this.members.delete(key) && !this.inUse) drop(this);
  }

  /** What someone who has the chat open asks of it. */
  async receive(key: string, command: ChatCommand): Promise<void> {
    const member = this.members.get(key);
    if (!member) return;
    if (command.type === "stop") {
      // Stopping an answer is for those who may write in the chat, as sending the message it answers is.
      if ((await this.mayWrite(key, member)) && this.turnOf) this.agent.stop();
      return;
    }
    if (command.type === "mode" || command.type === "decide") {
      if (!(await this.mayWrite(key, member))) return;
      if (command.type === "mode") {
        if (command.mode === "manual" || command.mode === "auto") this.agent.setMode(command.mode);
      } else if (!this.agent.decide(String(command.id), Number(command.option), member.user.uid)) {
        this.tell(key, { type: "error", message: "The agent is not waiting for that any more." });
      }
      return;
    }
    if (command.type !== "prompt") {
      this.tell(key, {
        type: "error",
        message: `"${String((command as { type?: unknown }).type)}" is not asked here.`,
      });
      return;
    }
    const content = typeof command.content === "string" ? command.content.trim() : "";
    if (!content) {
      this.tell(key, { type: "error", message: "A message needs words." });
      return;
    }
    if (this.taken) {
      this.tell(key, {
        type: "error",
        message: `The agent is answering ${this.taken.name}. Wait until it is done, or stop it.`,
      });
      return;
    }
    const references = referencesOf(command.references, this.kept.workflowId);
    const mode = command.mode === "manual" ? "manual" : "auto";
    await this.answer(key, member, content, references, command.warehouseId, mode);
  }

  /**
   * Whether someone may write in the chat now: the catalog is asked each time, in their name, since what they may do
   * is its to say and may have changed since they opened the chat. Someone who may only read is told so. Someone
   * for whom there is no such chat any more, or whose token the catalog no longer takes, is told and let go.
   */
  private async mayWrite(key: string, member: ChatMember): Promise<boolean> {
    let stored: StoredChat | undefined;
    try {
      userOf(member.token);
      stored = await chatStore(member.token).load(this.id);
      if (!stored) throw new ChatRefusal(404, NO_SUCH_CHAT);
    } catch (error) {
      this.tell(key, { type: "error", message: saidBy(error) });
      // What failed, as a catalog that cannot be reached, may work the next time: only a refusal ends it.
      const refused = error instanceof ChatRefusal || (error instanceof ChatStoreError && error.status < 500);
      if (refused) {
        this.leave(key);
        member.close(1008, "refused");
      }
      return false;
    }
    this.keptAs(stored);
    if (stored.accessLevel !== member.accessLevel) {
      member.accessLevel = stored.accessLevel;
      this.tell(key, { type: "chat", chat: this.info(member) });
    }
    if (stored.accessLevel === "READ") {
      this.tell(key, { type: "error", message: READ_ONLY });
      return false;
    }
    return true;
  }

  /** The agent answers one person's message, and everyone who has the chat open follows the answer. */
  private async answer(
    key: string,
    member: ChatMember,
    content: string,
    references: Reference[],
    warehouseId: unknown,
    mode: AgentMode
  ): Promise<void> {
    this.taken = authorOf(member.user);
    /** The step everyone was told last, by the messages it added to the chat. */
    let last: ChatMessage[] | undefined;
    /** The chat being read again for its name, which the end of the answer waits for. */
    let naming: Promise<void> | undefined;
    /** Whether the chat holds what no page has shown: what someone else added to it while the agent was answering. */
    let movedOn = false;
    try {
      if (!(await this.mayWrite(key, member))) return;
      this.turnOf = this.taken;
      // The catalog calls a chat nobody has named after the first thing a person says in it.
      const first = this.messages.none;
      // What the person's page chose as the warehouse of their executions, which each message says anew.
      this.agent.setDelegateWarehouse(typeof warehouseId === "number" ? warehouseId : undefined);
      // A step is told once the messages it adds to the chat are kept: what everyone is told is what the store holds.
      this.agent.setStepCallback((_step, messages) => {
        if (messages.length === 0) return;
        // The first message is in the chat: everyone is told the chat again, as it is called now.
        if (first && last === undefined) naming = this.renew(member.token);
        last = messages;
        this.broadcast({ type: "step", step: chatStepOf(messages, false) });
        // A step may have chosen where the agent executes: everyone's page then follows.
        if (this.agent.getDelegateConfig()?.computingUnitId !== this.told.computingUnitId) this.tellChat();
      });
      // What the agent waits on the person for is part of the chat as everyone is told it.
      this.agent.setAskingCallback(() => this.tellChat());
      this.tellChat();
      await this.agent.sendMessage(content, "chat", { token: member.token, author: member.user, references, mode });
    } catch (error) {
      log.error({ chatId: this.id, err: error }, "a turn failed");
      movedOn = error instanceof ConversationMovedOn;
      this.broadcast({ type: "error", message: saidBy(error) });
    } finally {
      this.agent.setStepCallback(null);
      this.agent.setAskingCallback(null);
      await naming;
      const answered = this.turnOf !== undefined;
      this.turnOf = this.taken = undefined;
      if (answered) {
        this.tellEnd(last, movedOn);
        this.tellChat();
      }
      if (!this.inUse) drop(this);
    }
  }

  /**
   * Tells everyone how an answer ended, once it is over. The last step the answer added is only then known to be its
   * last. An answer that stopped without an end, as one whose end could not be kept, and one that stopped because
   * someone else added to the chat, leave the chat other than the pages show it: everyone is then told the chat
   * anew, as it is kept, which shows what was added and that the answer was cut off.
   *
   * @param last the step everyone was told last, by the messages it added to the chat
   */
  private tellEnd(last: ChatMessage[] | undefined, movedOn: boolean): void {
    const known = this.messages.known;
    if (movedOn || turnCutOffIn(known) !== undefined) {
      const steps = chatStepsOf(known, this.agent.getTurnInProgress());
      for (const [key, member] of [...this.members]) {
        this.tell(key, { type: "snapshot", chat: this.info(member), steps });
      }
    } else if (last) {
      this.broadcast({ type: "step", step: chatStepOf(last, true) });
    }
  }

  /** Reads the chat from the store again, in the name of a user, for what may have changed of it there. */
  private async renew(token: string): Promise<void> {
    try {
      const stored = await chatStore(token).load(this.id);
      if (stored) this.keptAs(stored);
    } catch (error) {
      log.warn({ chatId: this.id, err: error }, "could not read the chat again");
    }
  }

  private tellChat(): void {
    this.told = {
      title: this.kept.title,
      workflowId: this.kept.workflowId,
      computingUnitId: this.agent.getDelegateConfig()?.computingUnitId,
    };
    for (const [key, member] of [...this.members]) this.tell(key, { type: "chat", chat: this.info(member) });
  }

  /** Tells one person something. Someone whose socket is gone is told nothing more. */
  private tell(key: string, event: ChatEvent | string): void {
    const member = this.members.get(key);
    if (!member) return;
    try {
      member.send(typeof event === "string" ? event : JSON.stringify(event));
    } catch {
      this.leave(key);
    }
  }

  private broadcast(event: ChatEvent): void {
    const data = JSON.stringify(event);
    for (const key of [...this.members.keys()]) this.tell(key, data);
  }

  /** The chat is no longer open here. What the store holds of it stays. */
  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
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

// What this service assumes: that one replica of it serves a chat. The process that has a chat open holds three
// things of it that no other process would know:
//
//   - The answer under way. One message is answered at a time because this process answers none while it answers
//     one (Chat.taken). A second replica could answer a second message of the same chat at the same time. Their
//     messages would still not interleave, since each adds after the last message it knows of and the store refuses
//     the later of the two (ChatMovedOn), but one of the two answers would stop there.
//   - Who is told. A step is told to the sockets that are open here. A socket open at another replica would not
//     see it before it reads the chat again.
//   - Whether an answer was cut off. A chat that stops in the middle of an answer while nothing is answered here is
//     taken as cut off (turnCutOffIn), and its next message ends that answer. An answer under way at another
//     replica looks the same from here.
//
// Besides these, a process holds only what it can read or make again: its copy of the chat's messages
// (ChatMessages), and the results of the executions the agent made, which the agent keeps to read again without
// executing (the agent's WorkflowResultState). A chat that is opened anew has none of those results, and
// `get_operator_result` says so. Everything else is the store's, and is read from it whenever a chat is opened.

/** The chats that are open here, by id. Each is made from what the store holds, and made again once it is gone. */
const open = new Map<number, Chat>();
/** The chats being opened, so that two people who open one at the same moment are given the same. */
const opening = new Map<number, Promise<Chat>>();

/**
 * Opens a chat here that is not open yet, for someone who may read it: made from what the store holds, with an agent
 * that goes on from the chat's messages. It is made once for however many people open it at the same moment.
 */
function opened(stored: StoredChat, token: string, user: UserInfo): Promise<Chat> {
  let making = opening.get(stored.id);
  if (!making) {
    making = make(stored, token, user).finally(() => opening.delete(stored.id));
    opening.set(stored.id, making);
  }
  return making;
}

async function make(stored: StoredChat, token: string, user: UserInfo): Promise<Chat> {
  const { id, modelType, workflowId, workflowName } = stored;
  const messages = new ChatMessages(id);
  let chat: Chat | undefined;
  // The store is asked in the name of whoever the agent works for now: the person whose message it answers, and
  // before the first of them, whoever opened the chat.
  const asking = () => agent.getDelegateConfig()?.userToken ?? token;
  // The agent's conversation is the chat's messages in the store: it reads them there, and adds to them there.
  const conversation: Conversation = {
    rid: id,
    messages: () => messages.read(asking()),
    append: async added => {
      try {
        return await messages.add(asking(), added);
      } catch (error) {
        if (!(error instanceof ChatMovedOn)) throw error;
        // Someone else added to the chat since it was last read here. What they added is read, so that everyone who
        // has the chat open can be shown it, and the answer under way stops: nothing of it is added after theirs.
        await messages.read(asking()).catch(() => undefined);
        throw new ConversationMovedOn();
      }
    },
    setWorkflow: async startedId => {
      const kept = await chatStore(asking()).setWorkflow(id, startedId);
      chat?.keptAs(kept);
    },
    recordRead: resourceId => chatStore(asking()).recordRead(id, resourceId),
  };
  const agent: TexeraAgent = new TexeraAgent({
    model: modelOf(modelType, token),
    modelType,
    agentId: String(id),
    agentName: chatAgentName,
    userToken: token,
    // The model is reached in the name of whoever a turn is for.
    modelFor: userToken => modelOf(modelType, userToken),
    conversational: true,
    conversation,
  });
  try {
    await agent.initialize();
    agent.setDelegateConfig({
      userToken: token,
      userInfo: user,
      ...(workflowId !== undefined && { workflowId, ...(workflowName && { workflowName }) }),
    });
    await agent.resume();
  } catch (error) {
    agent.destroy();
    throw error;
  }
  chat = new Chat(stored, agent, messages);
  open.set(id, chat);
  return chat;
}

/** Drops a chat that is of no use here any more. What the store holds of it is all there is to keep. */
function drop(chat: Chat): void {
  if (open.get(chat.id) === chat) open.delete(chat.id);
  chat.destroy();
}

/**
 * Opens a chat for someone, as their socket does. The store is asked, in their name, whether there is such a chat
 * for them and what they may do with it: someone who may not read it is told there is none, as there is none for
 * them. They then join the chat as it is open here, or as it is made now from what the store holds.
 *
 * @param key  what names their connection among those of the chat
 * @param link how to tell them something, and how to end their connection
 */
export async function joinChat(
  id: number,
  token: string | undefined,
  key: string,
  link: Pick<ChatMember, "send" | "close">
): Promise<Chat> {
  const user = userOf(token);
  const stored = Number.isInteger(id) ? await chatStore(token!).load(id) : undefined;
  if (!stored) throw new ChatRefusal(404, NO_SUCH_CHAT);
  // A chat that is open is joined in the same breath as it is found, and one that is made now as soon as it is
  // made: so it is not dropped in between as a chat nobody has open.
  const chat = open.get(stored.id) ?? (await opened(stored, token!, user));
  await chat.join(key, { user, token: token!, accessLevel: stored.accessLevel, ...link }, stored);
  return chat;
}

/** A chat that is open here, by its id. */
export function chatOf(id: number): Chat | undefined {
  return open.get(id);
}

/**
 * Forgets every chat that is open here, and leaves the store as it is: what a restart of the service does. Used by
 * tests, to show that a chat goes on from what the store holds.
 */
export function _closeChatsForTests(): void {
  for (const chat of [...open.values()]) drop(chat);
  opening.clear();
}

/** Has the chats' agents think with another model than the gateway's. Used by tests, which script one. */
export function _useChatModelForTests(another?: ModelOf): void {
  modelOf = another ?? gatewayModel;
}
