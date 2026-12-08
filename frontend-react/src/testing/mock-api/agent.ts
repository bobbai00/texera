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

// A fake Agent Service, for the live part of the chats with the agent (agent-service/src/chat). A chat is a
// conversation of the catalog (./catalog), which keeps its name, its owner and who it is shared with; this service
// keeps its socket alone. It lets in whoever the catalog lets read the chat, takes messages from whoever may write in
// it, asking the catalog each time, and tells everyone who has the chat open each message and each step of the answer.
// There is no model behind it: a test says how the agent answers (`db.agent.answer`), step by step, and the fake tells
// the steps as the real service does, the last one again once the answer is over. An agent in a chat without a
// workflow starts one when a test says so (`db.agent.startsWorkflow`), as the real one does with its start_workflow
// tool: the workflow is made in the chat. In manual mode it asks before it answers when a test says what
// (`db.agent.asks`), and waits for the person's pick, as the real one does before it makes or changes something.

import { http, HttpResponse, ws } from "msw";
import type {
  AgentMode,
  Approval,
  ChatAuthor,
  ChatCommand,
  ChatEvent,
  ChatInfo,
  ChatStep,
  Reference,
  ToolCall,
  ToolResult,
} from "@/features/agent/protocol";
import type { TestUser } from "../fixtures";
import { atLeast, type MockLevel, type MockResource, standingOf } from "./access";
import { signedInUser } from "./auth";
import { addConversation, appendMessage } from "./catalog";
import type { MockDb } from "./index";
import { addWorkflow } from "./workflow";

/** One step of the agent's answer, as a test scripts it. */
export interface AnswerStep {
  content?: string;
  toolCalls?: ToolCall[];
  toolResults?: ToolResult[];
}

/** What the service keeps of a chat while it is open: its steps, and where its agent stands. The rest is the catalog's. */
export interface MockChat {
  /** The id of the chat: the rid of its conversation (db.conversations). */
  id: number;
  steps: ChatStep[];
  state: ChatInfo["state"];
  /** Whose message the agent is answering, while it is. */
  turnOf?: ChatAuthor;
  /** The computing unit the agent executes on, once one is chosen. */
  computingUnitId?: number;
  /** The mode of the answer under way, or of the last: its message's, until someone who may write changes it. */
  mode?: AgentMode;
  /** What the agent waits on a person for, and what takes their pick of it. */
  asking?: { approval: Approval; pick: (option: number) => void };
  /** The option that was taken last, by its place among the options. */
  picked?: number;
  /**
   * The chat's name and its workflow as the catalog said them when the service last asked: when someone opened the
   * chat, and at each message. What the catalog was told since, as a new name, the service tells only after that.
   */
  kept?: { title: string; workflowId?: number };
}

export interface MockAgent {
  /** The models the deployment offers an agent, in its order. */
  models: string[];
  /** The chats the service has open or has had open. A test adds a chat with addChat(). */
  chats: MockChat[];
  /** How the agent answers a message: the steps of its answer, first to last. By default it says "Done." */
  answer: (said: { content: string; references: Reference[]; by: TestUser }) => AnswerStep[];
  /** How long each step of an answer takes. 0 tells them all at once. */
  stepMs: number;
  /** The computing unit the agent chooses with its first answer in a chat, if it is to choose one. */
  choosesUnit?: number;
  /** The name of the workflow the agent starts, in a chat that has none, before the first step of its answer. */
  startsWorkflow?: string;
  /** What the agent asks the person before the first step of an answer in manual mode, if it is to ask. */
  asks?: Omit<Approval, "id">;
  /**
   * Whether the service cannot reach the catalog: it opens no chat then, and closes the socket as one that failed,
   * and it takes no message, which it says and no more.
   */
  catalogDown?: boolean;
  /**
   * Why an answer stops without an end, after the steps it is scripted to take, if it is to: everyone is told why,
   * and then the whole chat anew, with the answer shown as cut off.
   */
  stopsWith?: string;
}

export const newAgent = (): MockAgent => ({
  models: ["claude-sonnet-5.5", "claude-haiku-4.5"],
  chats: [],
  answer: () => [{ content: "Done." }],
  stepMs: 0,
});

/** What the service says to someone who may read a chat and asks for what only its writers may (READ_ONLY in chat.ts). */
export const readOnly = "You can read this chat but not write in it.";
const noSuchChat = "There is no such chat.";
const catalogDown = "The catalog could not be reached.";
/** What ends an answer that was cut off (CUT_OFF in conversation.ts). */
export const cutOff = "This answer was cut off before it ended. Send another message to continue.";
/** The service closes a socket it refuses with 1008, and one it could not open for another reason with 1011. */
const refused = 1008;
const failed = 1011;

/**
 * Says why to a socket and then closes it, as the service does. The close waits a moment, so that what was said
 * arrives first, as it does over a real connection: this fake drops whatever is sent to a socket that is closing.
 */
function sayAndClose(
  socket: { send: (data: string) => void; close: (code: number, reason: string) => void },
  message: string,
  code: number
): void {
  socket.send(JSON.stringify({ type: "error", message } satisfies ChatEvent));
  setTimeout(() => socket.close(code, code === refused ? "refused" : "failed"), 0);
}

let ids = 0;

/** What the service keeps of the chat of this id, from the first time it is asked for. */
function liveChat(db: MockDb, id: number): MockChat {
  const known = db.agent.chats.find(chat => chat.id === id);
  if (known) return known;
  const chat: MockChat = { id, steps: [], state: "AVAILABLE" };
  db.agent.chats.push(chat);
  return chat;
}

/**
 * A chat that is there already, as one someone started earlier: about a workflow, or about none. It is its starter's,
 * and shared with whoever the test says.
 */
export function addChat(
  db: MockDb,
  {
    workflowId,
    by,
    title,
    steps = [],
    grants,
    startedAt,
  }: {
    workflowId?: number;
    by: TestUser;
    title?: string;
    steps?: ChatStep[];
    grants?: MockResource["grants"];
    /** When it was started, in epoch milliseconds: now, unless the test says. */
    startedAt?: number;
  }
): MockChat {
  const { cid } = addConversation(db, {
    ownerUid: by.uid,
    name: title,
    modelType: db.agent.models[0],
    workflowId,
    grants,
    creationTime: startedAt,
  });
  const chat = liveChat(db, cid);
  chat.steps = steps;
  return chat;
}

/** Reads the chat from the catalog again, as the service does when a chat is opened and at each message. */
function renew(db: MockDb, chat: MockChat): void {
  const conversation = db.conversations.find(each => each.cid === chat.id);
  if (!conversation) return;
  const workflow = db.resources.find(each => each.type === "workflow" && each.id === conversation.wid);
  chat.kept = { title: conversation.name, ...(workflow && { workflowId: workflow.id }) };
}

/** A chat as the service tells it to one of the people who have it open: what they may do in it is theirs alone. */
export function chatInfo(db: MockDb, chat: MockChat, accessLevel: ChatInfo["accessLevel"]): ChatInfo {
  if (!chat.kept) renew(db, chat);
  const conversation = db.conversations.find(each => each.cid === chat.id)!;
  const resource = db.resources.find(each => each.type === "conversation" && each.id === chat.id)!;
  const owner = db.users.find(user => user.uid === resource.ownerUid);
  const { title, workflowId } = chat.kept!;
  return {
    id: chat.id,
    ...(workflowId !== undefined && { workflowId }),
    title,
    modelType: conversation.modelType,
    createdBy: { uid: resource.ownerUid, name: owner?.name ?? "Former user" },
    createdAt: conversation.creationTime,
    state: chat.state,
    ...(chat.turnOf && { turnOf: chat.turnOf }),
    ...(chat.computingUnitId !== undefined && { computingUnitId: chat.computingUnitId }),
    ...(chat.asking && { asking: chat.asking.approval }),
    accessLevel,
  };
}

/** Someone who has a chat open: who they are, what they were last told they may do, and the way to tell them. */
interface Member {
  user: TestUser;
  accessLevel: ChatInfo["accessLevel"];
  send: (data: string) => void;
  close: (code: number, reason: string) => void;
}

export function agentHandlers(db: MockDb) {
  const socket = ws.link(/\/api\/agents\/chats\/[^/]+\/socket/);
  /** Who has each chat open, by the chat's id. */
  const open = new Map<number, Set<Member>>();
  const say = (member: Pick<Member, "send">, event: ChatEvent) => member.send(JSON.stringify(event));
  const tell = (chat: MockChat, event: ChatEvent) => {
    for (const member of open.get(chat.id) ?? []) say(member, event);
  };
  /** Tells everyone who has the chat open the chat itself again, each with what they may do in it. */
  const tellChat = (chat: MockChat) => {
    for (const member of open.get(chat.id) ?? []) {
      say(member, { type: "chat", chat: chatInfo(db, chat, member.accessLevel) });
    }
  };
  /** What a user may do with the chat of this id now, as the catalog says: "NONE" for a chat there is not. */
  const levelOn = (chatId: number, uid: number): MockLevel => {
    const resource = db.resources.find(each => each.type === "conversation" && each.id === chatId);
    return resource ? standingOf(db, resource, uid).level : "NONE";
  };

  /**
   * Whether someone may write in the chat now, which the catalog is asked each time (mayWrite in chat.ts). Someone
   * who may only read is told so, and stays. Someone for whom there is no such chat any more is told and let go.
   * Someone whose level changed since they were last told is told the chat again, alone.
   */
  function mayWrite(chat: MockChat, member: Member): boolean {
    if (db.agent.catalogDown) {
      say(member, { type: "error", message: catalogDown });
      return false;
    }
    const level = levelOn(chat.id, member.user.uid);
    if (level === "NONE") {
      open.get(chat.id)?.delete(member);
      sayAndClose(member, noSuchChat, refused);
      return false;
    }
    // The chat is read anew for the question: everyone is told it again if it is called something else by now.
    const before = chat.kept?.title;
    renew(db, chat);
    if (chat.kept?.title !== before) tellChat(chat);
    if (level !== member.accessLevel) {
      member.accessLevel = level;
      say(member, { type: "chat", chat: chatInfo(db, chat, level) });
    }
    if (!atLeast(level, "WRITE")) {
      say(member, { type: "error", message: readOnly });
      return false;
    }
    return true;
  }

  async function answer(chat: MockChat, by: TestUser, content: string, references: Reference[]) {
    const messageId = `message-${++ids}`;
    const step = (role: ChatStep["role"], more: Partial<ChatStep>): ChatStep => ({
      id: `step-${++ids}`,
      messageId,
      role,
      content: "",
      timestamp: Date.now(),
      isEnd: false,
      ...more,
    });
    const tellStep = (told: ChatStep) => {
      const at = chat.steps.findIndex(each => each.id === told.id);
      if (at < 0) chat.steps.push(told);
      else chat.steps[at] = told;
      tell(chat, { type: "step", step: told });
    };
    chat.state = "GENERATING";
    chat.turnOf = { uid: by.uid, name: by.name };
    tellChat(chat);
    // The message is the catalog's to keep, which names a chat nobody has named by its first one. Everyone is told
    // the message, and then the chat again, as it is called now.
    const before = db.conversations.find(each => each.cid === chat.id)?.name;
    appendMessage(db, chat.id, content);
    tellStep(
      step("user", {
        content,
        isEnd: true,
        author: { uid: by.uid, name: by.name },
        ...(references.length > 0 && { references }),
      })
    );
    const conversation = db.conversations.find(each => each.cid === chat.id);
    if (conversation && conversation.name !== before) {
      renew(db, chat);
      tellChat(chat);
    }
    if (conversation && conversation.wid === undefined && db.agent.startsWorkflow !== undefined) {
      // The workflow is made in the chat, so whoever the chat is shared with has the workflow too.
      const started = addWorkflow(db, { name: db.agent.startsWorkflow, ownerUid: by.uid, createdIn: chat.id });
      conversation.wid = started.wid;
      renew(db, chat);
      tellChat(chat);
    }
    const asks = db.agent.asks;
    if (asks && chat.mode === "manual") {
      // In manual mode the agent waits for a pick before it goes on. Auto, and a stop, end the wait.
      await new Promise<number>(resolve => {
        chat.asking = { approval: { id: `ask-${++ids}`, ...asks }, pick: resolve };
        tellChat(chat);
      });
      chat.asking = undefined;
      tellChat(chat);
    }
    let last: ChatStep | undefined;
    for (const scripted of db.agent.answer({ content, references, by })) {
      if (db.agent.stepMs > 0) await new Promise(resolve => setTimeout(resolve, db.agent.stepMs));
      // An answer that was stopped goes no further.
      if (chat.state !== "GENERATING") break;
      last = step("agent", scripted);
      tellStep(last);
    }
    chat.turnOf = undefined;
    chat.state = "AVAILABLE";
    if (db.agent.choosesUnit !== undefined) chat.computingUnitId = db.agent.choosesUnit;
    if (db.agent.stopsWith !== undefined) {
      // An answer that stopped without an end: everyone is told why, and then the whole chat anew, as it is kept,
      // which shows the answer as cut off (tellEnd in chat.ts).
      tell(chat, { type: "error", message: db.agent.stopsWith });
      chat.steps.push(step("agent", { id: `${messageId}-cut-off`, content: cutOff, isEnd: true }));
      for (const member of open.get(chat.id) ?? []) {
        say(member, { type: "snapshot", chat: chatInfo(db, chat, member.accessLevel), steps: chat.steps });
      }
    } else if (last) {
      // The last step is told again, as the last, once the answer is over.
      tellStep({ ...last, isEnd: true });
    }
    tellChat(chat);
  }

  return [
    // The models the Access Control Service lists from the deployment's model gateway.
    http.get("/api/models", () => HttpResponse.json({ data: db.agent.models.map(id => ({ id, object: "model" })) })),

    // /agents/chats/{rid}/socket?access-token=: the chat, live, to whoever may read it. Someone who may not, as for
    // a chat there is not, is told so and refused; when the catalog cannot be asked, the socket fails.
    socket.addEventListener("connection", ({ client }) => {
      const [, id] = /chats\/([^/]+)\/socket/.exec(client.url.pathname) ?? [];
      const chatId = /^\d+$/.test(id ?? "") ? Number(id) : NaN;
      const token = client.url.searchParams.get("access-token") ?? "";
      const user = signedInUser(db, new Request(client.url, { headers: { Authorization: `Bearer ${token}` } }));
      const level = user instanceof Response ? "NONE" : levelOn(chatId, user.uid);
      const link = {
        send: (data: string) => client.send(data),
        close: (code: number, reason: string) => client.close(code, reason),
      };
      if (user instanceof Response || level === "NONE") return sayAndClose(link, noSuchChat, refused);
      if (db.agent.catalogDown) return sayAndClose(link, catalogDown, failed);
      const chat = liveChat(db, chatId);
      // Whoever opens a chat is told it as the catalog has it then, and so is everyone else if that is news.
      const before = chat.kept;
      renew(db, chat);
      if (before && (before.title !== chat.kept?.title || before.workflowId !== chat.kept?.workflowId)) tellChat(chat);
      const member: Member = { user, accessLevel: level, ...link };
      const members = open.get(chat.id) ?? new Set();
      open.set(chat.id, members.add(member));
      say(member, { type: "snapshot", chat: chatInfo(db, chat, level), steps: chat.steps });
      client.addEventListener("close", () => members.delete(member));
      client.addEventListener("message", event => {
        const command = JSON.parse(event.data as string) as ChatCommand;
        if (command.type === "stop") {
          // Stopping an answer is for those who may write in the chat, as sending the message it answers is.
          if (mayWrite(chat, member) && chat.turnOf) {
            chat.state = "STOPPING";
            chat.asking?.pick(0);
          }
          return;
        }
        if (command.type === "mode" || command.type === "decide") {
          if (!mayWrite(chat, member)) return;
          const waiting = chat.asking;
          if (command.type === "mode") {
            chat.mode = command.mode;
            // Auto takes what is waited for: its first option.
            if (command.mode === "auto" && waiting) {
              chat.picked = 0;
              waiting.pick(0);
            }
          } else if (waiting?.approval.id === command.id) {
            chat.picked = command.option;
            waiting.pick(command.option);
          } else say(member, { type: "error", message: "The agent is not waiting for that any more." });
          return;
        }
        if (chat.turnOf) {
          say(member, {
            type: "error",
            message: `The agent is answering ${chat.turnOf.name}. Wait until it is done, or stop it.`,
          });
          return;
        }
        if (!mayWrite(chat, member)) return;
        chat.mode = command.mode ?? "auto";
        void answer(chat, member.user, command.content, command.references ?? []);
      });
    }),
  ];
}
