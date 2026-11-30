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

// A fake Agent Service, for the chats with the agent (agent-service/src/chat): it keeps chats in memory, lets into a
// workflow's chat whoever may open the workflow and into a chat without one only its creator, and tells everyone who
// has a chat open each message and each step of the answer. There is no model behind it: a test says how the agent
// answers (`db.agent.answer`), step by step, and the fake tells the steps as the real service does, the last one again
// once the answer is over. An agent in a chat without a workflow starts one when a test says so
// (`db.agent.startsWorkflow`), as the real one does with its start_workflow tool.

import { http, HttpResponse, ws } from "msw";
import type {
  ChatCommand,
  ChatEvent,
  ChatInfo,
  ChatStep,
  ResourceReference,
  ToolCall,
  ToolResult,
} from "@/features/agent/protocol";
import type { TestUser } from "../fixtures";
import { privilegeOf } from "./access";
import { signedInUser } from "./auth";
import type { MockDb } from "./index";
import { addWorkflow } from "./workflow";

/** One step of the agent's answer, as a test scripts it. */
export interface AnswerStep {
  content?: string;
  toolCalls?: ToolCall[];
  toolResults?: ToolResult[];
}

export interface MockChat {
  info: ChatInfo;
  steps: ChatStep[];
}

export interface MockAgent {
  /** The models the deployment offers an agent, in its order. */
  models: string[];
  chats: MockChat[];
  /** How the agent answers a message: the steps of its answer, first to last. By default it says "Done." */
  answer: (said: { content: string; references: ResourceReference[]; by: TestUser }) => AnswerStep[];
  /** How long each step of an answer takes. 0 tells them all at once. */
  stepMs: number;
  /** The computing unit the agent chooses with its first answer in a chat, if it is to choose one. */
  choosesUnit?: number;
  /** The name of the workflow the agent starts, in a chat that has none, before the first step of its answer. */
  startsWorkflow?: string;
}

export const newAgent = (): MockAgent => ({
  models: ["claude-sonnet-5.5", "claude-haiku-4.5"],
  chats: [],
  answer: () => [{ content: "Done." }],
  stepMs: 0,
});

let ids = 0;

/** A chat that is there already, as one a teammate started: of a workflow, or with none, of its creator's own. */
export function addChat(
  db: MockDb,
  {
    workflowId,
    by,
    title = "New chat",
    steps = [],
  }: { workflowId?: number; by: TestUser; title?: string; steps?: ChatStep[] }
): MockChat {
  const chat: MockChat = {
    info: {
      id: `chat-${++ids}`,
      ...(workflowId !== undefined && { workflowId }),
      title,
      modelType: db.agent.models[0],
      createdBy: { uid: by.uid, name: by.name },
      createdAt: Date.now(),
      state: "AVAILABLE",
    },
    steps,
  };
  db.agent.chats.push(chat);
  return chat;
}

export function agentHandlers(db: MockDb) {
  const socket = ws.link(/\/api\/agents\/chats\/[^/]+\/socket/);
  /** Who has each chat open. */
  const open = new Map<string, Set<{ send: (data: string) => void }>>();
  const tell = (chat: MockChat, event: ChatEvent) => {
    for (const client of open.get(chat.info.id) ?? []) client.send(JSON.stringify(event));
  };
  /** Whether a user may open a workflow, which is whether they may read its chats (memberOf in chat.ts). */
  const mayOpen = (workflowId: number, uid: number) => {
    const workflow = db.resources.find(resource => resource.type === "workflow" && resource.id === workflowId);
    return workflow !== undefined && (workflow.isPublic || privilegeOf(workflow, uid) !== "NONE");
  };
  /** The user of a request about a workflow's chats, or the refusal they get. */
  const member = (request: Request, workflowId: number): TestUser | Response => {
    const user = signedInUser(db, request);
    if (user instanceof Response) return HttpResponse.json({ error: "A valid token is needed." }, { status: 401 });
    if (!mayOpen(workflowId, user.uid)) {
      return HttpResponse.json({ error: "This user may not open the workflow." }, { status: 403 });
    }
    return user;
  };
  /** The user of a request about a chat, if they may read it (readerOf in chat.ts), or the refusal they get. */
  const reader = (request: Request, chat: MockChat | undefined): TestUser | Response => {
    const user = signedInUser(db, request);
    if (user instanceof Response) return HttpResponse.json({ error: "A valid token is needed." }, { status: 401 });
    const { workflowId } = chat?.info ?? {};
    if (!chat || (workflowId === undefined && chat.info.createdBy.uid !== user.uid)) {
      return HttpResponse.json({ error: "There is no such chat." }, { status: 404 });
    }
    return workflowId === undefined ? user : member(request, workflowId);
  };

  async function answer(chat: MockChat, by: TestUser, content: string, references: ResourceReference[]) {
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
    if (chat.info.title === "New chat") chat.info.title = content.slice(0, 60);
    chat.info = { ...chat.info, state: "GENERATING", turnOf: { uid: by.uid, name: by.name } };
    tell(chat, { type: "chat", chat: chat.info });
    if (chat.info.workflowId === undefined && db.agent.startsWorkflow !== undefined) {
      const started = addWorkflow(db, { name: db.agent.startsWorkflow, ownerUid: by.uid });
      chat.info = { ...chat.info, workflowId: started.wid };
      tell(chat, { type: "chat", chat: chat.info });
    }
    tellStep(
      step("user", {
        content,
        isEnd: true,
        author: { uid: by.uid, name: by.name },
        ...(references.length > 0 && { references }),
      })
    );
    let last: ChatStep | undefined;
    for (const scripted of db.agent.answer({ content, references, by })) {
      if (db.agent.stepMs > 0) await new Promise(resolve => setTimeout(resolve, db.agent.stepMs));
      // An answer that was stopped goes no further.
      if (chat.info.state !== "GENERATING") break;
      last = step("agent", scripted);
      tellStep(last);
    }
    // The last step is told again, as the last, once the answer is over.
    if (last) tellStep({ ...last, isEnd: true });
    chat.info = {
      ...chat.info,
      turnOf: undefined,
      state: "AVAILABLE",
      ...(db.agent.choosesUnit !== undefined && { computingUnitId: db.agent.choosesUnit }),
    };
    tell(chat, { type: "chat", chat: chat.info });
  }

  return [
    // The models the Access Control Service lists from the deployment's model gateway.
    http.get("/api/models", () => HttpResponse.json({ data: db.agent.models.map(id => ({ id, object: "model" })) })),

    // ?workflowId=<id>: a workflow's chats, for whoever may open it; without it, the chats the user started.
    http.get("/api/agents/chats", ({ request }) => {
      const asked = new URL(request.url).searchParams.get("workflowId");
      if (asked !== null) {
        const workflowId = Number(asked);
        const user = member(request, workflowId);
        if (user instanceof Response) return user;
        return HttpResponse.json({
          chats: db.agent.chats.filter(chat => chat.info.workflowId === workflowId).map(chat => chat.info),
        });
      }
      const user = signedInUser(db, request);
      if (user instanceof Response) return HttpResponse.json({ error: "A valid token is needed." }, { status: 401 });
      return HttpResponse.json({
        chats: db.agent.chats.filter(chat => chat.info.createdBy.uid === user.uid).map(chat => chat.info),
      });
    }),

    http.post("/api/agents/chats", async ({ request }) => {
      const { modelType, workflowId } = (await request.clone().json()) as { modelType: string; workflowId?: number };
      const user = workflowId === undefined ? signedInUser(db, request) : member(request, workflowId);
      if (user instanceof Response) return user;
      const chat = addChat(db, { workflowId, by: user });
      chat.info.modelType = modelType;
      return HttpResponse.json(chat.info);
    }),

    http.delete("/api/agents/chats/:id", ({ request, params }) => {
      const chat = db.agent.chats.find(each => each.info.id === params.id);
      const user = reader(request, chat);
      if (user instanceof Response) return user;
      if (chat!.info.createdBy.uid !== user.uid) {
        return HttpResponse.json({ error: "Only whoever started a chat may end it." }, { status: 403 });
      }
      db.agent.chats = db.agent.chats.filter(each => each !== chat);
      return HttpResponse.json({ deleted: true });
    }),

    socket.addEventListener("connection", ({ client }) => {
      const [, chatId] = /chats\/([^/]+)\/socket/.exec(client.url.pathname) ?? [];
      const token = client.url.searchParams.get("access-token") ?? "";
      const chat = db.agent.chats.find(each => each.info.id === chatId);
      const user = reader(new Request(client.url, { headers: { Authorization: `Bearer ${token}` } }), chat);
      if (user instanceof Response || !chat) {
        client.send(JSON.stringify({ type: "error", message: "There is no such chat." } satisfies ChatEvent));
        client.close(1008, "refused");
        return;
      }
      const clients = open.get(chat.info.id) ?? new Set();
      open.set(chat.info.id, clients.add(client));
      client.send(JSON.stringify({ type: "snapshot", chat: chat.info, steps: chat.steps } satisfies ChatEvent));
      client.addEventListener("close", () => clients.delete(client));
      client.addEventListener("message", event => {
        const command = JSON.parse(event.data as string) as ChatCommand;
        if (command.type === "stop") {
          chat.info = { ...chat.info, state: "STOPPING" };
          return;
        }
        if (chat.info.state !== "AVAILABLE") {
          const message = `The agent is answering ${chat.info.turnOf?.name ?? "someone"}. Wait until it is done, or stop it.`;
          client.send(JSON.stringify({ type: "error", message } satisfies ChatEvent));
          return;
        }
        void answer(chat, user, command.content, command.references ?? []);
      });
    }),
  ];
}
