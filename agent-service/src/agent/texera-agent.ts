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

// The agent of a chat. It answers one message at a time, each a turn: the model reads the conversation, calls tools,
// reads what they answered, and so on until it has its answer. Whatever it does, it does in the name of whoever wrote
// the message, with their token.
//
// The agent holds nothing of what it works on. The conversation is kept in the chat store. A workflow is where everyone
// sees it, and the agent reads, changes and executes it with the tools of the Texera MCP Server, as any agent does that
// joins one. Which computing unit it executes on is what the conversation says was chosen.

import { ToolLoopAgent, type LanguageModel, type StepResult, type ToolSet } from "ai";
import type { Logger } from "pino";
import { createWorkflow } from "../api/workflow-api";
import type { ChatMessage } from "../chat/chat-store";
import { env } from "../config/env";
import { createLogger } from "../logger";
import { outsideTools, type OutsideTools } from "../mcp/mcp-tools";
import { loadTexeraTools, TEXERA_MCP_TOOLS, texeraMcpServer } from "../mcp/texera-mcp";
import { AgentState, CHAT_MAX_STEPS, type UserInfo } from "../types/agent";
import type { AgentMode, Approval, Reference } from "../types/chat";
import { Approvals } from "./approvals";
import {
  asRead,
  callsWithoutResult,
  ConversationMovedOn,
  CUT_OFF,
  cutOffStep,
  turnCutOffIn,
  type Conversation,
} from "./conversation";
import { buildSystemPrompt } from "./prompts";
import { skillsFor, type Skill } from "./skills";
import { arranged, OWN_LOOKUPS } from "./tools/agent-tools";
import { CallOrder } from "./tools/call-order";
import { createConversationTools } from "./tools/conversation-tools";
import { createAskUserTool, createLoadSkillTool, TOOL_NAME_ASK_USER, TOOL_NAME_LOAD_SKILL } from "./tools/loop-tools";
import { createResourceTools } from "./tools/resource-tools";
import { endedWith, unexecutedToolCallsMessage } from "./util/context-utils";

/** Who the agent works for, and the workflow its chat builds, which a chat may not have yet. */
export interface DelegateConfig {
  userToken: string;
  workflowId?: number;
  workflowName?: string;
}

export interface TexeraAgentConfig {
  agentId: string;
  /** What the agent goes by, in the chat and wherever it works for the people in it. */
  agentName: string;
  /** Makes the model in the name of a user: each turn thinks with the one of whoever sent its message. */
  modelFor: (token: string) => LanguageModel;
  /** Where the agent's conversation is kept: an agent made anew for it goes on from where the last one stopped. */
  conversation: Conversation;
  delegate: DelegateConfig;
  /** The most model calls the answer to one message makes: a chat's limit, where none is given. */
  maxSteps?: number;
}

/** Who a turn is for: the person whose message it answers. */
export interface TurnOptions {
  /** Their token: everything the turn does, it does in their name. */
  token: string;
  author: UserInfo;
  /** The datasets and models they picked to go with their message, and the operators of the workflow it is about. */
  references?: Reference[];
  /** How the agent goes about what they may want a say in while it answers them. Without one, by itself. */
  mode?: AgentMode;
}

/** A message a step adds to the conversation, before it is given the step it is part of. */
type StepMessage = Pick<ChatMessage, "message" | "sender" | "shown" | "modelOnly">;

/** Told each step once it is kept, by the messages it added to the conversation. */
type StepCallback = (messages: ChatMessage[]) => void;

/**
 * What the agent says when the step limit ends a turn. Such a turn stops on a tool call, with no closing answer from
 * the model, so without this the chat would only go quiet.
 */
function stepLimitNotice(maxSteps: number): string {
  const limit = maxSteps === 1 ? "1 step" : `${maxSteps} steps`;
  return (
    `I stopped because I reached the limit of ${limit} for one message, so the task may be unfinished. ` +
    "Send another message to continue."
  );
}

/** What a step's response adds to the conversation: what the model wrote, and what its calls were answered with. */
function messagesOf({ toolCalls, content, response, finishReason }: StepResult<ToolSet>): StepMessage[] {
  const answered = new Set<string>();
  // What a tool answered besides its words, such as the datasets a search found, is what the chat draws from. The
  // model reads the words alone, so the rest is kept beside the message of the results.
  const outputs: Record<string, unknown> = {};
  for (const part of content) {
    if (part.type !== "tool-result" && part.type !== "tool-error") continue;
    answered.add(part.toolCallId);
    if (part.type === "tool-result" && typeof part.output === "object" && part.output !== null) {
      outputs[part.toolCallId] = part.output;
    }
  }
  const messages: StepMessage[] = response.messages.map(message => ({
    message,
    ...(message.role === "tool" && Object.keys(outputs).length > 0 && { shown: { outputs } }),
  }));
  const unexecuted = unexecutedToolCallsMessage(toolCalls, answered, endedWith(finishReason));
  return unexecuted ? [...messages, { message: unexecuted, modelOnly: true }] : messages;
}

export class TexeraAgent {
  private readonly agentId: string;
  private readonly agentName: string;
  private readonly modelFor: (token: string) => LanguageModel;
  private readonly conversation: Conversation;
  private readonly maxSteps: number;
  private delegateConfig: DelegateConfig;

  private state = AgentState.AVAILABLE;
  /** What the agent asks the person before it makes or shares something, in manual mode. */
  private readonly approvals = new Approvals();
  /** The order in which a step's tool calls are executed, when the model writes several in one step. */
  private readonly callOrder = new CallOrder();

  /** The tools and the system prompt that goes with them, there from the first answer on. */
  private equipment: { tools: ToolSet; instructions: string } | undefined;
  /** The tools of the Texera MCP Server, each called as whoever the agent works for then. */
  private texera: OutsideTools | undefined;
  /** The skills the agent has: those of use with the tools it has. */
  private skills: Skill[] = [];

  /** The turn under way, by its id: the one every step of its answer names. */
  private turnInProgress: string | undefined;
  /** The place in the conversation of the message being answered: what a request made for it names. */
  private answering: number | undefined;
  private abortController: AbortController | undefined;
  private turnCounter = 0;
  private stepCounter = 0;
  private stepCallback: StepCallback | null = null;
  private readonly log: Logger;

  constructor({ agentId, agentName, modelFor, conversation, delegate, maxSteps }: TexeraAgentConfig) {
    this.agentId = agentId;
    this.agentName = agentName;
    this.modelFor = modelFor;
    this.conversation = conversation;
    this.delegateConfig = delegate;
    this.maxSteps = maxSteps ?? CHAT_MAX_STEPS;
    this.log = createLogger("TexeraAgent", { agentId });
  }

  getState(): AgentState {
    return this.state;
  }

  getDelegateConfig(): DelegateConfig {
    return this.delegateConfig;
  }

  /** The turn the agent is answering, by its id: the one every step of the answer names. None while it answers none. */
  getTurnInProgress(): string | undefined {
    return this.turnInProgress;
  }

  setStepCallback(callback: StepCallback | null): void {
    this.stepCallback = callback;
  }

  /** How the agent goes about what a person may want a say in, from here on. Auto takes what it waits for. */
  setMode(mode: AgentMode): void {
    this.approvals.setMode(mode);
  }

  /** What the agent waits on the person for now, while it does. */
  getAsking(): Approval | undefined {
    return this.approvals.asking;
  }

  /** Takes a person's pick of what the agent waits for. Whether it was taken. */
  decide(id: string, option: number): boolean {
    return this.approvals.decide(id, option);
  }

  /** Who is told whenever what the agent waits on the person for changes. */
  setAskingCallback(callback: (() => void) | null): void {
    this.approvals.onChange = callback ?? undefined;
  }

  /**
   * Answers a message: adds it to the conversation, then each step of the answer as the step ends, and says at the end
   * how the answer ended where the model does not. It fails when the conversation cannot be added to.
   */
  async sendMessage(content: string, turn: TurnOptions): Promise<void> {
    // The state changes before anything is waited for: a second message that arrives meanwhile finds the agent busy,
    // and is refused instead of interleaving with this one.
    if (this.state !== AgentState.AVAILABLE) throw new Error("Agent is busy processing another message");
    this.state = AgentState.GENERATING;
    const turnId = `msg-${this.agentId}-${++this.turnCounter}-${Date.now()}`;
    this.turnInProgress = turnId;
    this.abortController = new AbortController();
    const { signal } = this.abortController;
    this.approvals.setMode(turn.mode ?? "auto");
    this.delegateConfig = { ...this.delegateConfig, userToken: turn.token };
    try {
      await this.endCutOffAnswer();
      await this.addMessage(turnId, content, turn);
      try {
        await this.answer(turnId, turn.token, signal);
      } catch (error) {
        // Someone else added to the conversation meanwhile: nothing more is added after what they added, not even how
        // this turn ended.
        if (error instanceof ConversationMovedOn) throw error;
        const stopped = signal.aborted || (error instanceof Error && error.name === "AbortError");
        if (!stopped) this.log.warn({ err: error }, "an answer failed");
        const why = error instanceof Error ? error.message : String(error);
        await this.addClosing(turnId, stopped ? "Generation stopped by user." : `Error: ${why}`);
      }
    } finally {
      this.abortController = undefined;
      this.callOrder.clear();
      this.turnInProgress = undefined;
      this.answering = undefined;
      this.state = AgentState.AVAILABLE;
    }
  }

  /** Stops the answer under way. An agent that answers nothing has nothing to stop. */
  stop(): void {
    if (this.state !== AgentState.GENERATING) return;
    this.state = AgentState.STOPPING;
    this.abortController?.abort();
  }

  /** The agent is of no use any more: its answer stops, and no one is told of the steps it still ends. */
  destroy(): void {
    this.stop();
    this.stepCallback = null;
    this.approvals.onChange = undefined;
    void this.texera?.close();
  }

  /** The model's part of a turn: it reads the conversation and calls tools, step after step, until it has answered. */
  private async answer(turnId: string, token: string, signal: AbortSignal): Promise<void> {
    signal.throwIfAborted();
    const { tools, instructions } = await this.equipped();
    // Whether the limit is what ended the turn. The AI SDK asks `stopWhen` only after a step whose tool calls were
    // executed, when the loop would otherwise go on, so its answer says so exactly. The last step's finish reason does
    // not: it is the provider's word, and the SDK goes on after a tool call that a provider reported as a plain "stop".
    let stoppedAtStepLimit = false;
    // What failed at the end of a step, as keeping its messages. The SDK does not let what it calls at a step's end
    // fail the turn, and would go on with a step that was not kept: so the failure is taken out of there, ends the
    // loop, and fails the turn.
    let stepFailure: { error: unknown } | undefined;

    // Each step reads the SDK's own messages unchanged: the previous step's input and response. So every model call
    // begins with the previous call's input, and a provider's prompt cache can reuse it.
    const loop = new ToolLoopAgent({
      model: this.modelFor(token),
      instructions,
      tools,
      temperature: 0.2,
      stopWhen: ({ steps }) => {
        if (stepFailure) return true;
        stoppedAtStepLimit = steps.length >= this.maxSteps;
        return stoppedAtStepLimit;
      },
      prepareStep: () => {
        // No call of a step before this one still holds a place: one that was never executed would keep this step's
        // calls waiting.
        this.callOrder.clear();
        return undefined;
      },
      // The model may write several tool calls in one step, as three lookups, or a lookup beside a change: the SDK
      // starts them together, and each is executed in its turn (CallOrder). The model is reached through the LiteLLM
      // proxy as an OpenAI chat model, whatever provider is behind it, so this one option says it.
      // reasoning_effort is configured per-model in litellm-config.yaml via extra_body
      // to bypass LiteLLM's param validation — do not pass it here.
      providerOptions: { openai: { parallelToolCalls: true } },
    });
    await loop.generate({
      messages: (await this.conversation.messages()).map(asRead),
      abortSignal: signal,
      onStepEnd: async step => {
        try {
          await this.record(turnId, messagesOf(step));
        } catch (error) {
          stepFailure ??= { error };
        }
      },
    });

    if (stepFailure) throw stepFailure.error;
    // A stop that lands on the last allowed step lets `loop.generate` return normally, since the stop condition ends the
    // loop before another model call can see the abort. Such a turn ends like a stop on an earlier step.
    signal.throwIfAborted();
    if (stoppedAtStepLimit) await this.addClosing(turnId, stepLimitNotice(this.maxSteps));
  }

  /**
   * The agent's tools and the system prompt that goes with them. They are loaded with the first answer and stay the
   * same from then on, since every request to the model begins with them. Where the Texera MCP Server cannot be reached
   * the answer fails, and the next one tries again.
   */
  private async equipped(): Promise<{ tools: ToolSet; instructions: string }> {
    if (this.equipment) return this.equipment;
    const own = this.ownTools();
    const names = Object.keys(own);
    const texera = await loadTexeraTools(
      texeraMcpServer(env.TEXERA_MCP_ENDPOINT, () => this.requestHeaders(), env.AGENT_EXTERNAL_RESOURCES),
      names
    );
    this.texera = texera;
    // A tool from outside does not take the name of one of Texera's.
    const outside = await outsideTools(env.AGENT_MCP_SERVERS, [...names, ...TEXERA_MCP_TOOLS]);
    const tools = arranged(
      { ...own, ...texera.tools, ...outside.tools },
      {
        lookups: new Set([...OWN_LOOKUPS, ...texera.lookups, ...outside.lookups]),
        approvals: this.approvals,
        order: this.callOrder,
      }
    );
    this.skills = skillsFor(Object.keys(tools));
    const instructions = buildSystemPrompt({
      conversation: this.conversation.rid,
      workflow: this.delegateConfig.workflowId,
      skills: this.skills,
      outsideTools: Object.keys(outside.tools),
    });
    return (this.equipment = { tools, instructions });
  }

  /** The tools that are the agent's own: its skills, its questions, and what the person and the chat have. */
  private ownTools(): ToolSet {
    const token = () => this.delegateConfig.userToken;
    return {
      [TOOL_NAME_LOAD_SKILL]: createLoadSkillTool(() => this.skills),
      [TOOL_NAME_ASK_USER]: createAskUserTool(),
      ...createResourceTools({ token, onRead: resourceId => this.noteRead(resourceId) }),
      ...createConversationTools({
        token,
        workflow: () => {
          const { workflowId, workflowName } = this.delegateConfig;
          return workflowId === undefined ? undefined : { id: workflowId, name: workflowName };
        },
        startWorkflow: name => this.startWorkflow(name),
        ask: asked => this.approvals.ask(asked, this.abortController?.signal),
      }),
    };
  }

  /**
   * What each request to the Texera MCP Server carries, as the agent stands then: the token of whoever it works for,
   * and that it is the agent who asks, how it goes about it, and which message of which chat it asks for (core.tsp in
   * api/catalog).
   */
  private requestHeaders(): Record<string, string> {
    return {
      Authorization: `Bearer ${this.delegateConfig.userToken}`,
      "Texera-Agent": this.agentName,
      "Texera-Agent-Mode": this.approvals.mode,
      "Texera-Conversation": String(this.conversation.rid),
      ...(this.answering !== undefined && { "Texera-Message": String(this.answering) }),
    };
  }

  /** Makes a new workflow of the user's, named so, which the chat builds from here on: for a chat that has none. */
  private async startWorkflow(name: string): Promise<{ id: number; name: string }> {
    const { wid: id, name: called } = await createWorkflow(this.delegateConfig.userToken, name, this.conversation.rid);
    // The conversation is the workflow's from here on, wherever it is kept, before the agent builds on it.
    await this.conversation.setWorkflow(id);
    this.delegateConfig = { ...this.delegateConfig, workflowId: id, workflowName: called };
    this.log.info({ workflowId: id }, "started a workflow");
    return { id, name: called };
  }

  /**
   * Records that the conversation read a dataset or a model. It never fails what was reading: a record that could not
   * be made is logged.
   */
  private async noteRead(resourceId: number): Promise<void> {
    try {
      await this.conversation.recordRead(resourceId);
    } catch (error) {
      this.log.warn({ err: error, resourceId }, "could not record what the conversation read");
    }
  }

  /**
   * Adds the person's message to the conversation: their own words, with who sent them and what they picked to go with
   * them. The model reads it under its sender's name (asRead).
   */
  private async addMessage(turnId: string, content: string, { author, references = [] }: TurnOptions): Promise<void> {
    const [said] = await this.record(turnId, [
      {
        message: { role: "user", content },
        sender: { uid: author.uid, name: author.name },
        ...(references.length > 0 && { shown: { references } }),
      },
    ]);
    this.answering = said.seq;
    // The datasets and models the person picked are read by the chat. An operator they picked is part of its workflow.
    await Promise.all(
      references.flatMap(reference => (reference.kind === "operator" ? [] : [this.noteRead(reference.id)]))
    );
  }

  /** Ends a turn with how it ended, where the model did not say: at the step limit, stopped, or failed. */
  private async addClosing(turnId: string, content: string): Promise<void> {
    await this.record(turnId, [{ message: { role: "assistant", content } }]);
  }

  /**
   * Records a step: the messages it adds to the conversation are kept together, each as part of the step and of its
   * turn, and then told as they are kept. So what anyone is told of a step is in the conversation already.
   */
  private async record(turnId: string, messages: StepMessage[]): Promise<ChatMessage[]> {
    const sentAt = Date.now();
    const step = `step-${this.agentId}-${++this.stepCounter}-${sentAt}`;
    const kept = await this.conversation.append(messages.map(each => ({ ...each, sentAt, step, turn: turnId })));
    this.stepCallback?.(kept);
    return kept;
  }

  /**
   * Ends an answer that an agent before this one did not end, as when the service stopped under it, before anything
   * else is added to the conversation: the calls it left without a result get one, since the model is asked nothing
   * while a call has none, and a step says that the answer was cut off.
   */
  private async endCutOffAnswer(): Promise<void> {
    const messages = await this.conversation.messages();
    const turn = turnCutOffIn(messages);
    if (turn === undefined) return;
    const ending: ChatMessage[] = [];
    const cutOff = callsWithoutResult(messages);
    if (cutOff) {
      ending.push({
        message: unexecutedToolCallsMessage(
          cutOff.calls,
          new Set<string>(),
          "the answer it was part of was cut off before it had a result."
        )!,
        sentAt: Date.now(),
        step: cutOff.step,
        turn: cutOff.turn,
        modelOnly: true,
      });
    }
    ending.push({
      message: { role: "assistant", content: CUT_OFF },
      sentAt: Date.now(),
      step: cutOffStep(turn),
      turn,
    });
    await this.conversation.append(ending);
  }
}
