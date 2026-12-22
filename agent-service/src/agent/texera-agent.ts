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

import { ToolLoopAgent, type ModelMessage, type LanguageModel } from "ai";
import { Subscription } from "rxjs";
import { debounceTime } from "rxjs/operators";
import { WorkflowState } from "./workflow-state";
import { WorkflowSystemMetadata } from "./util/workflow-system-metadata";
import { WorkflowResultState } from "./workflow-result-state";
import type { AgentSettings, ReActStep, TokenUsage, UserInfo } from "../types/agent";
import type { OperatorExecutionSummary } from "../types/execution";
import {
  AgentState as AgentStateEnum,
  CHAT_MAX_STEPS,
  DEFAULT_AGENT_SETTINGS,
  OperatorResultSerializationMode,
  INITIAL_STEP_ID,
} from "../types/agent";
import { buildSystemPrompt } from "./prompts";
import { skillsFor, type Skill } from "./skills";
import {
  createEditWorkflowTool,
  TOOL_NAME_EDIT_WORKFLOW,
  type SavedWorkflow,
  type ToolContext,
} from "./tools/workflow-edit-tools";
import {
  createExecuteWorkflowTool,
  executeAndFormat,
  requestAfterEdit,
  TOOL_NAME_EXECUTE_WORKFLOW,
  type ExecutionConfig,
} from "./tools/workflow-execution-tools";
import { CallOrder } from "./tools/call-order";
import {
  createGetOperatorResultTool,
  createGetWorkflowTool,
  TOOL_NAME_GET_OPERATOR_RESULT,
  TOOL_NAME_GET_WORKFLOW,
  type WorkflowReadContext,
} from "./tools/workflow-read-tools";
import {
  createGetOperatorSchemaTool,
  createListOperatorTypesTool,
  TOOL_NAME_GET_OPERATOR_SCHEMA,
  TOOL_NAME_LIST_OPERATOR_TYPES,
} from "./tools/operator-tools";
import { createAskUserTool, createLoadSkillTool, TOOL_NAME_ASK_USER, TOOL_NAME_LOAD_SKILL } from "./tools/loop-tools";
import {
  createConversationTools,
  createUnitChoice,
  type UnitChoice,
  TOOL_NAME_CREATE_COMPUTING_UNIT,
  TOOL_NAME_LIST_COMPUTING_UNITS,
  TOOL_NAME_START_WORKFLOW,
  TOOL_NAME_USE_COMPUTING_UNIT,
} from "./tools/conversation-tools";
import {
  createResourceTools,
  TOOL_NAME_DESCRIBE_RESOURCE,
  TOOL_NAME_LIST_RESOURCES,
  TOOL_NAME_READ_FILE,
} from "./tools/resource-tools";
import { endedWith, unexecutedToolCallsMessage } from "./util/context-utils";
import {
  asRead,
  callsWithoutResult,
  ConversationMovedOn,
  CUT_OFF,
  cutOffStep,
  OwnConversation,
  turnCutOffIn,
  unitsChosenIn,
  type Conversation,
} from "./conversation";
import { loadOutsideTools, outsideTools, type OutsideTools } from "../mcp/mcp-tools";
import { texeraMcpServer } from "../mcp/texera-mcp";
import { env } from "../config/env";
import { compileWorkflowAsync } from "../api/compile-api";
import { createLogger } from "../logger";
import type { Logger } from "pino";
import { createErrorResult, isErrorResult } from "./tools/tools-utility";
import { changeRoom, readRoom, roomsInUse, tellPresence } from "../api/room-api";
import { listComputingUnits, warehouseFor } from "../api/resource-api";
import { readExternalResource, readVersion } from "../api/catalog-api";
import { createWorkflow, newestVersion } from "../api/workflow-api";
import type { WorkflowContent } from "../types/workflow";
import type { AgentMode, Approval, Reference } from "../types/chat";
import { Approvals, APPROVE_OR_DECLINE, type Approved, type Asked } from "./approvals";
import type { AskedIn } from "../api/execution-api";
import type { ChatMessage } from "../chat/chat-store";

const PERSIST_DEBOUNCE_MS = 500;

/**
 * The tools `settings.disabledTools` cannot switch off: nothing else shows the model the workflow, a result, an
 * operator type, or how to do a task.
 */
const ALWAYS_ENABLED_TOOLS: ReadonlySet<string> = new Set([
  TOOL_NAME_LOAD_SKILL,
  TOOL_NAME_GET_WORKFLOW,
  TOOL_NAME_GET_OPERATOR_RESULT,
  TOOL_NAME_LIST_OPERATOR_TYPES,
  TOOL_NAME_GET_OPERATOR_SCHEMA,
]);

/** What an agent that chooses its computing unit is told when it executes before it has chosen one. */
const NO_COMPUTING_UNIT =
  `No computing unit is chosen for this chat's executions. Call ${TOOL_NAME_LIST_COMPUTING_UNITS}, then choose one ` +
  `with ${TOOL_NAME_USE_COMPUTING_UNIT}, or make one with ${TOOL_NAME_CREATE_COMPUTING_UNIT}.`;

/** What an agent in a chat is told when it changes or executes a workflow before the chat has one. */
const NO_WORKFLOW = `This chat has no workflow yet. Call ${TOOL_NAME_START_WORKFLOW} with a short name for it first, then write its operations.`;

/** What it is told when it reads the workflow before the chat has one: reading fails nothing. */
const NO_WORKFLOW_TO_READ =
  "This chat has no workflow yet, so there is nothing to read. Start one with " +
  `${TOOL_NAME_START_WORKFLOW} when the person asks you to build something.`;

/**
 * The agent's own tools that change nothing: lookups, which are executed at the same time when the model writes
 * several calls in one step (CallOrder). Every other tool of its own is a change, executed alone. A tool of an MCP
 * server is a lookup when its server says that it changes nothing.
 */
const LOOKUP_TOOLS: ReadonlySet<string> = new Set([
  TOOL_NAME_LOAD_SKILL,
  TOOL_NAME_GET_WORKFLOW,
  TOOL_NAME_GET_OPERATOR_RESULT,
  TOOL_NAME_LIST_OPERATOR_TYPES,
  TOOL_NAME_GET_OPERATOR_SCHEMA,
  TOOL_NAME_LIST_RESOURCES,
  TOOL_NAME_DESCRIBE_RESOURCE,
  TOOL_NAME_READ_FILE,
  TOOL_NAME_LIST_COMPUTING_UNITS,
]);

/**
 * The tools of the agent's own that a person approves in a way of their own: a batch once it is checked, a new
 * workflow by its name, a computing unit among the others, and an execution by what it executes.
 */
const NOT_ASKED_HERE: ReadonlySet<string> = new Set([
  TOOL_NAME_EDIT_WORKFLOW,
  TOOL_NAME_EXECUTE_WORKFLOW,
  TOOL_NAME_START_WORKFLOW,
  TOOL_NAME_USE_COMPUTING_UNIT,
  TOOL_NAME_CREATE_COMPUTING_UNIT,
]);

/** What a tool that the person declined answers the model with. */
const DECLINED = createErrorResult(
  "Nothing was done: the person declined this. Do not do it another way: ask them what they would like instead."
);

/** What a tool was given, a line for each thing, for the person who is asked whether it may go on. */
function givenTo(input: unknown): string[] {
  if (typeof input !== "object" || input === null) return [];
  return Object.entries(input)
    .filter(([, value]) => value !== undefined && value !== null && value !== "")
    .map(([key, value]) => {
      const said = typeof value === "string" ? value : JSON.stringify(value);
      return `${key}: ${said.length > 160 ? `${said.slice(0, 160)}…` : said}`;
    });
}

/** Who the agent works for, and on what: the workflow, which a chat may not have yet, and where it executes. */
export interface DelegateConfig {
  userToken: string;
  userInfo?: UserInfo;
  /** The workflow the agent builds. A chat that starts on the start page has none until the agent starts one. */
  workflowId?: number;
  workflowName?: string;
  computingUnitId?: number;
  warehouseId?: number;
}

export interface TexeraAgentConfig {
  model: LanguageModel;
  modelType: string;
  agentId: string;
  agentName: string;
  systemPrompt?: string;
  /** JWT of the user the agent acts for, sent on backend calls that are not tied to a workflow. */
  userToken?: string;
  /**
   * uid of the user who created the agent through the agents API, the only one it is listed for and answers to. A
   * chat's agent has none: the catalog says who may use its chat.
   */
  ownerUid?: number;
  /**
   * Makes the model in the name of the user a turn is for, when several people talk to one agent: each turn then
   * works with the token of whoever sent its message. Without it every turn works for the user the agent was made for.
   */
  modelFor?: (token: string) => LanguageModel;
  /**
   * Whether the agent talks with people in a chat that shows its questions and the datasets and models it finds:
   * it may then ask the user to choose, and choose the computing unit it executes on.
   */
  conversational?: boolean;
  /**
   * Where the agent's conversation is kept, as a chat's is in the chat store: the agent then keeps none of it, and
   * one made anew for the same conversation goes on from where the last one stopped. Without it the conversation
   * is kept in memory for as long as the agent lives.
   */
  conversation?: Conversation;
}

/** Who a turn is for, when several people talk to one agent: the person whose message it answers. */
export interface TurnOptions {
  /** Their token: everything the turn does, it does in their name. */
  token: string;
  author: UserInfo;
  /** The datasets and models they picked to go with their message, and the operators of the workflow it is about. */
  references?: Reference[];
  /** How the agent goes about what makes or changes something while it answers them. Without one, by itself. */
  mode?: AgentMode;
}

export interface AgentMessageResult {
  response: string;
  messages: ModelMessage[];
  usage: TokenUsage;
  stopped: boolean;
  error?: string;
}

/** A message a step adds to the conversation, before it is given the step it is part of. */
type StepMessage = Pick<ChatMessage, "message" | "sender" | "shown" | "modelOnly">;

/** What is told of a step once it is recorded: the step, and the messages it added to the conversation. */
type ReActStepCallback = (step: ReActStep, messages: ChatMessage[]) => void;

/**
 * What the agent says when the step limit ends a turn. Such a turn stops on a tool call, with no
 * closing answer from the model, so without this the chat would only go quiet.
 */
function stepLimitNotice(maxSteps: number): string {
  const limit = maxSteps === 1 ? "1 step" : `${maxSteps} steps`;
  return (
    `I stopped because I reached the limit of ${limit} for one message, so the task may be unfinished. ` +
    "Send another message to continue, or raise the limit in the agent's settings."
  );
}

/**
 * A single Texera agent instance.
 *
 * Owns the workflow being edited (`WorkflowState`), cached operator execution results
 * (`WorkflowResultState`), the ReAct step tree with HEAD tracking, and the tool surface exposed to
 * the LLM. Each call to `sendMessage` drives one multi-step turn of the AI SDK's `ToolLoopAgent`
 * over the conversation, streaming step updates to subscribed clients.
 *
 * The conversation is what the model reads, after the system prompt and nothing else: the AI SDK's
 * own messages, in the order they were sent, never rewritten (`Conversation`). The agent adds to it
 * and holds none of it.
 */
export class TexeraAgent {
  readonly agentId: string;
  readonly agentName: string;
  readonly modelType: string;
  readonly createdAt: Date;
  readonly ownerUid?: number;

  private state: AgentStateEnum = AgentStateEnum.AVAILABLE;
  private workflowState: WorkflowState;
  private metadataStore: WorkflowSystemMetadata;
  private head: string = INITIAL_STEP_ID;
  private stepsById: Map<string, ReActStep> = new Map();
  private stepCounter = 0;
  private workflowResultState: WorkflowResultState;

  private clients: Set<any> = new Set();

  private model: LanguageModel;
  private readonly userToken?: string;
  private readonly modelFor?: (token: string) => LanguageModel;
  private readonly conversational: boolean;
  /**
   * What the workflow's room held when the agent last read it, as the agent writes a workflow: what its next change
   * is made from, so that only what the agent changed since is changed in the room.
   */
  private roomBase: WorkflowContent | undefined;
  /** The computing unit each person's turns execute on, by their id, in a chat several people write in. */
  private readonly unitOf = new Map<number, number>();
  /** The computing unit chosen last in the chat, by anyone. */
  private lastUnit: number | undefined;
  /** The tools the agent has from outside Texera: those of the MCP servers the deployment names. */
  private outside: OutsideTools | undefined;
  /**
   * Texera's own tools as the Texera MCP Server gives them, generated from the contract of its API: for a chat's
   * agent, where the deployment says where that server is. Each call is made as whoever the agent works for then.
   */
  private texera: OutsideTools | undefined;
  /** The skills the agent has: those of use with the tools it has. */
  private skills: Skill[] = [];
  private systemPrompt: string;
  private settings: AgentSettings;

  private reActStepsByMessageId: Map<string, ReActStep[]> = new Map();

  /** The conversation: the list of messages the model reads. */
  private readonly conversation: Conversation;
  /** The conversation the agent keeps itself, when it is given none to keep it in. */
  private readonly ownConversation?: OwnConversation;

  /**
   * The id the agent step now being generated will take. A step is recorded when it ends, but a call that changes
   * the workflow executes what it wrote before that, and the results are filed under this step.
   */
  private stepInProgress: string | undefined = undefined;

  /** The order in which a step's tool calls are executed, when the model writes several in one step. */
  private readonly callOrder = new CallOrder();
  /** What the agent asks the person before it makes or changes something, in manual mode. */
  private readonly approvals = new Approvals();
  /** Where the chat executes, as the person has their say in it: there once the chat's tools are made. */
  private units: UnitChoice | undefined;

  private currentMessageId: string | undefined = undefined;
  /** The person's message the turn under way answers, in a chat: what an execution it asks for is asked in. */
  private askedIn: AskedIn | undefined = undefined;

  private delegateConfig?: DelegateConfig;

  private stepCallback: ReActStepCallback | null = null;

  private messageCounter = 0;

  private tools: Record<string, any> = {};

  private abortController: AbortController | null = null;
  // Set by destroy(). A run still unwinding after it must not write steps, results or workflow
  // content back into the state destroy() cleared.
  private destroyed = false;

  private workflowChangeSubscription: Subscription | null = null;

  private log: Logger;

  constructor(config: TexeraAgentConfig) {
    this.agentId = config.agentId;
    this.agentName = config.agentName;
    this.modelType = config.modelType;
    this.createdAt = new Date();
    this.ownerUid = config.ownerUid;
    this.model = config.model;
    this.userToken = config.userToken;
    this.modelFor = config.modelFor;
    this.conversational = config.conversational ?? false;
    this.systemPrompt = config.systemPrompt || "";
    this.log = createLogger("TexeraAgent", { agentId: this.agentId });

    this.workflowState = new WorkflowState();
    this.metadataStore = WorkflowSystemMetadata.getInstance();
    this.workflowResultState = new WorkflowResultState(() => this.getAncestorPath());
    this.conversation =
      config.conversation ?? (this.ownConversation = new OwnConversation(() => this.getAncestorPath()));

    const initialStep: ReActStep = {
      id: INITIAL_STEP_ID,
      messageId: "initial",
      stepId: -1,
      timestamp: Date.now(),
      role: "user",
      content: "",
      isBegin: true,
      isEnd: true,
      parentId: undefined,
    };
    this.stepsById.set(INITIAL_STEP_ID, initialStep);

    this.settings = {
      ...DEFAULT_AGENT_SETTINGS,
      ...(this.conversational && { maxSteps: CHAT_MAX_STEPS }),
      systemPrompt: this.systemPrompt,
    };

    this.resetTools();
  }

  async initialize(): Promise<void> {
    try {
      if (!this.metadataStore.isInitialized()) {
        await this.metadataStore.initializeFromBackend();
      }
    } catch (error) {
      this.log.error({ err: error }, "failed to initialize metadata");
    }

    // An agent in a chat also has the tools of the servers the deployment names, such as a search of the
    // literature, and Texera's own generated tools, where the deployment says where the Texera MCP Server is.
    if (this.conversational) {
      const own = Object.keys(this.createTools());
      try {
        this.outside = await outsideTools(env.AGENT_MCP_SERVERS, own);
      } catch (error) {
        this.log.error({ err: error }, "failed to load the tools from outside");
      }
      if (env.TEXERA_MCP_ENDPOINT) {
        try {
          // The server is asked as whoever the agent works for at that moment, for the conversation it is in: so
          // its tools are this agent's own, asked for anew by each agent.
          await this.texera?.close();
          this.texera = await loadOutsideTools(
            {
              texera: texeraMcpServer(
                env.TEXERA_MCP_ENDPOINT,
                () => this.requestHeaders(),
                env.AGENT_EXTERNAL_RESOURCES
              ),
            },
            own
          );
        } catch (error) {
          this.log.error({ err: error }, "failed to load the tools of the Texera MCP Server");
        }
      }
    }

    // The prompt names no operator type, so it is the same whether or not the operator types could be read: an
    // agent that could not read them still has its rules and its skills.
    this.resetTools();
    const texera = this.texera?.tools ?? {};
    this.systemPrompt = buildSystemPrompt({
      skills: this.skills,
      conversational: this.conversational,
      // A tool from outside that has the name of one of Texera's is not the one the agent has under that name.
      outsideTools: Object.keys(this.outside?.tools ?? {}).filter(name => !(name in texera)),
      // Only an agent that has tools which take a conversation is told which one its own chat is.
      ...(Object.keys(texera).length > 0 && { conversation: this.conversation.rid }),
    });
    this.settings.systemPrompt = this.systemPrompt;

    this.log.info({ operatorCount: this.metadataStore.getOperatorCount() }, "agent initialized");
  }

  /**
   * What a request carries that the agent makes for its conversation, as whoever it works for now: their token, and
   * the conversation's rid where it has one, so that what the request makes or opens is recorded as the chat's.
   */
  private requestHeaders(): Record<string, string> {
    const token = this.delegateConfig?.userToken ?? this.userToken;
    const { rid } = this.conversation;
    return {
      ...(token && { Authorization: `Bearer ${token}` }),
      ...(rid !== undefined && { "Texera-Conversation": String(rid) }),
    };
  }

  /**
   * The workflow's room, where the agent edits the workflow and the people who have it open see each change at once,
   * with the token the agent does so with. None where the deployment has no rooms, or the chat no workflow yet.
   */
  private get room(): { token: string; workflowId: number } | undefined {
    const config = this.delegateConfig;
    if (!roomsInUse() || config?.workflowId === undefined) return undefined;
    return { token: config.userToken, workflowId: config.workflowId };
  }

  private get inRoom(): boolean {
    return this.room !== undefined;
  }

  /** Takes the workflow as its room holds it now, with what people changed since the agent last read it. */
  private async readFromRoom(): Promise<void> {
    const { token, workflowId } = this.room!;
    const { content } = await readRoom(token, workflowId);
    this.workflowState.setWorkflowContent(content);
    // As the agent writes a workflow, so that only what it changes from here differs from the base.
    this.roomBase = this.workflowState.getWorkflowContent();
  }

  /**
   * Makes in the room what the agent changed since it last read it, and takes back what the room holds then, with
   * what people changed meanwhile.
   */
  private async writeToRoom(): Promise<void> {
    const changed = this.workflowState.getWorkflowContent();
    if (!this.roomBase || JSON.stringify(changed) === JSON.stringify(this.roomBase)) return;
    const { token, workflowId } = this.room!;
    this.workflowState.setWorkflowContent(await changeRoom(token, workflowId, this.roomBase, changed));
    this.roomBase = this.workflowState.getWorkflowContent();
  }

  /**
   * Makes in the workflow's room what a tool call just changed, before the call answers, and shows the people there
   * where the agent is at work. A change the room refuses, as one by a user who may only look at the workflow, is
   * undone here and thrown, for the tool to tell the model in place of its own word that the change was made.
   * Nothing to do where the workflow is not edited in a room: it is then saved a moment after it changes.
   *
   * @returns the workflow and the number of the version it has since: the room saves a change before it answers,
   *          so the newest version is the one this change made. None where the catalog does not say.
   */
  private async commitChange(operationIds: string[] = []): Promise<SavedWorkflow | undefined> {
    const room = this.room;
    if (!room) return undefined;
    try {
      await this.writeToRoom();
    } catch (error) {
      this.log.warn({ err: error }, "failed to change the workflow in its room");
      if (this.roomBase) this.workflowState.setWorkflowContent(this.roomBase);
      throw error;
    }
    if (operationIds.length > 0) void this.showInRoom(operationIds);
    try {
      const version = await newestVersion(room.token, room.workflowId);
      return version === undefined ? undefined : { id: room.workflowId, version };
    } catch (error) {
      // The change stands: only which version it made is not known.
      this.log.warn({ err: error }, "could not read the version a change was saved as");
      return undefined;
    }
  }

  /** Shows the people in the room where the agent is at work: on the operations it just added or changed. */
  private async showInRoom(operationIds: string[] = []): Promise<void> {
    const room = this.room;
    if (!room) return;
    const last = operationIds.at(-1);
    const position = last === undefined ? undefined : this.workflowState.positionOf(last);
    await tellPresence(room.token, room.workflowId, {
      name: this.agentName,
      selection: operationIds,
      // On the operation's mark, as a person's pointer would be on it.
      ...(position && { pointer: { x: position.x + 16, y: position.y + 16 } }),
    });
  }

  /** The agent is done in the room: it is no longer shown among the people there. */
  private async leaveRoom(): Promise<void> {
    const room = this.room;
    if (!room) return;
    await tellPresence(room.token, room.workflowId, null);
  }

  /** Where and as whom the workflow is executed. None while a chat has no workflow to execute. */
  private buildExecutionConfig(): ExecutionConfig | undefined {
    const config = this.delegateConfig;
    if (config?.workflowId === undefined) return undefined;
    return {
      userToken: config.userToken,
      workflowId: config.workflowId,
      computingUnitId: config.computingUnitId,
      warehouseId: config.warehouseId,
      ...(this.askedIn && { askedIn: this.askedIn }),
      maxOperatorResultCharLimit: this.settings.maxOperatorResultCharLimit,
      maxOperatorResultCellCharLimit: this.settings.maxOperatorResultCellCharLimit,
      executionTimeoutMs: this.settings.executionTimeoutMs,
    };
  }

  private createTools(): Record<string, any> {
    const getExecutionConfig = this.delegateConfig ? () => this.buildExecutionConfig()! : undefined;
    // An agent that chooses its computing unit executes nothing before it has chosen one.
    const noUnit = () =>
      this.conversational && this.delegateConfig?.computingUnitId === undefined ? NO_COMPUTING_UNIT : undefined;

    const context: ToolContext = {
      metadataStore: this.metadataStore,
      placeOnlyNew: this.conversational,
      // A batch changes the workflow, so the results of executing what it wrote hold from the step that made the
      // call on, not from the head that step started at.
      executeWritten: getExecutionConfig
        ? async (operationIds, options) => {
            // The change stands, and its result says why no execution follows it, and what to do first.
            const why = noUnit();
            if (why !== undefined) return { text: `Not executed. ${why}` };
            const request = requestAfterEdit(this.workflowState.getWorkflowContent(), operationIds);
            if (!request) {
              return { text: "Not executed: no operation the batch wrote is executed and makes a result." };
            }
            const { abortSignal, approverUid } = options;
            return await executeAndFormat(
              this.workflowState,
              getExecutionConfig(),
              { ...request, ...(approverUid !== undefined && { approverUid }) },
              {
                abortSignal,
                onResult: (operationId, operatorInfo) => {
                  this.recordResult(operationId, this.stepInProgress ?? this.head, operatorInfo);
                },
              }
            );
          }
        : undefined,
      commitChange: operationIds => this.commitChange(operationIds),
      // A batch reads a version that whoever the agent works for then may read.
      version: (rid, vno) => readVersion(this.delegateConfig?.userToken ?? this.userToken, rid, vno),
      // An operation of a chat's workflow may read the code of an external resource it does the work of, such as a
      // repository added in the chat: the resource is looked up in the name of whoever the agent works for then. In
      // a chat the person may be asked before a batch is made.
      ...(this.conversational && {
        ...(env.AGENT_EXTERNAL_RESOURCES && {
          externalResource: (rid: number) =>
            readExternalResource(this.delegateConfig?.userToken ?? this.userToken, rid),
        }),
        approve: async (question: string, details: string[]) => {
          // Where the person approves what the agent does, they say where the chat executes before a batch is made.
          await this.units?.first();
          return this.approved(question, details);
        },
      }),
    };

    // Nothing writes the workflow into the conversation: the model sees it whole only through
    // get_workflow, and reads a kept result again through get_operator_result.
    const readContext: WorkflowReadContext = {
      workflowState: this.workflowState,
      compileWorkflow: async () =>
        await compileWorkflowAsync(
          this.workflowState.getWorkflowContent(),
          this.delegateConfig?.userToken ?? this.userToken,
          this.abortController?.signal
        ),
      getResult: operationId => {
        const entry = this.workflowResultState.get(operationId);
        if (!entry) return undefined;
        const outdated =
          entry.fingerprint !== undefined && entry.fingerprint !== this.workflowState.executionFingerprint(operationId);
        return { summary: entry.operatorInfo, outdated };
      },
      getResultCharLimit: () => this.settings.maxOperatorResultCharLimit,
    };

    const tools: Record<string, any> = {
      [TOOL_NAME_LOAD_SKILL]: createLoadSkillTool(() => this.skills),
      [TOOL_NAME_GET_WORKFLOW]: createGetWorkflowTool(readContext),
      [TOOL_NAME_GET_OPERATOR_RESULT]: createGetOperatorResultTool(readContext),
      [TOOL_NAME_LIST_OPERATOR_TYPES]: createListOperatorTypesTool(this.metadataStore),
      [TOOL_NAME_GET_OPERATOR_SCHEMA]: createGetOperatorSchemaTool(this.metadataStore),
      [TOOL_NAME_EDIT_WORKFLOW]: createEditWorkflowTool(this.workflowState, context),
    };

    if (getExecutionConfig) {
      tools[TOOL_NAME_EXECUTE_WORKFLOW] = createExecuteWorkflowTool(this.workflowState, getExecutionConfig, {
        onResult: (opId, operatorInfo) => {
          this.recordResult(opId, this.head, operatorInfo);
        },
        // In a chat the person may be asked before the workflow is executed, as before it is changed.
        ...(this.conversational && {
          approve: (question: string, details: string[]) => this.approved(question, details),
        }),
      });
    }

    // What the agent finds and asks beyond the workflow, in a chat that shows it: the user's datasets and models,
    // the computing units, the workflow it starts, and a question with its choices.
    if (this.conversational) {
      // A tool that cannot be used yet answers with what to do about it: one that needs the workflow while the chat
      // has none, and an execution before the agent has chosen where it executes. The model learns what holds from
      // these answers, as nothing else tells it. The tools stay the same from the first step on, as what the model
      // is given is kept for its next request.
      const answeredWhile = (name: string, problem: () => string | undefined, say: (why: string) => string) => {
        const original = tools[name];
        if (!original) return;
        tools[name] = {
          ...original,
          execute: (args: unknown, options: unknown) => {
            const why = problem();
            return why === undefined ? original.execute(args, options) : say(why);
          },
        };
      };
      const hasNoWorkflow = () => this.delegateConfig?.workflowId === undefined;
      const noWorkflow = () => (hasNoWorkflow() ? NO_WORKFLOW : undefined);
      answeredWhile(TOOL_NAME_EDIT_WORKFLOW, noWorkflow, createErrorResult);
      answeredWhile(TOOL_NAME_EXECUTE_WORKFLOW, () => noWorkflow() ?? noUnit(), createErrorResult);
      // Reading a workflow that is not there fails nothing: the answer says there is none yet.
      for (const name of [TOOL_NAME_GET_WORKFLOW, TOOL_NAME_GET_OPERATOR_RESULT]) {
        answeredWhile(
          name,
          () => (hasNoWorkflow() ? NO_WORKFLOW_TO_READ : undefined),
          why => why
        );
      }
      // The listing of a chat's workflow starts with which workflow it is, by the id it is named and shared by:
      // nothing else tells the model.
      const listing = tools[TOOL_NAME_GET_WORKFLOW];
      tools[TOOL_NAME_GET_WORKFLOW] = {
        ...listing,
        execute: async (args: unknown, options: unknown) => {
          const listed = await listing.execute(args, options);
          const { workflowId, workflowName } = this.delegateConfig ?? {};
          if (workflowId === undefined) return listed;
          return `Workflow${workflowName ? ` ${workflowName}` : ""} (id ${workflowId}), which this chat builds.\n\n${listed}`;
        },
      };
      const token = () => this.delegateConfig?.userToken ?? this.userToken;
      const conversation = {
        token,
        computingUnitId: () => this.delegateConfig?.computingUnitId,
        useComputingUnit: (computingUnitId: number) => this.setDelegateComputingUnit(computingUnitId),
        workflow: () => {
          const { workflowId, workflowName } = this.delegateConfig ?? {};
          return workflowId === undefined ? undefined : { id: workflowId, name: workflowName ?? `#${workflowId}` };
        },
        startWorkflow: (name: string) => this.startWorkflow(name),
        ask: async (asked: () => Promise<Asked>) =>
          (await this.approvals.ask(asked, this.abortController?.signal)).option,
        asks: () => this.approvals.mode === "manual",
      };
      this.units = createUnitChoice(conversation);
      Object.assign(
        tools,
        createResourceTools({
          token,
          onRead: resourceId => this.noteRead(resourceId),
        }),
        createConversationTools(conversation, this.units),
        { [TOOL_NAME_ASK_USER]: createAskUserTool() },
        this.outside?.tools ?? {},
        // Texera's own tools last: one of them is not replaced by a tool from outside that has its name.
        this.texera?.tools ?? {}
      );
      // Whatever else makes or changes something, as keeping a file as a dataset or a tool of a server, waits for
      // the person's approval where they give it: they are shown the tool and what it was given.
      for (const [name, each] of Object.entries(tools)) {
        if (NOT_ASKED_HERE.has(name) || this.isLookup(name) || typeof each.execute !== "function") continue;
        tools[name] = {
          ...each,
          execute: async (args: unknown, options: unknown) =>
            (await this.approved(`Go on with "${name.replaceAll("_", " ")}"?`, givenTo(args)))
              ? each.execute(args, options)
              : DECLINED,
        };
      }
    }

    return this.inOrder(tools);
  }

  /**
   * The tools, each executed in its turn when the model writes several calls in one step: lookups at the same time,
   * a change alone and in the place it was written (CallOrder). A tool that is not executed, as a question to the
   * person, has no turn to wait for.
   */
  private inOrder(tools: Record<string, any>): Record<string, any> {
    return Object.fromEntries(
      Object.entries(tools).map(([name, each]) => {
        if (typeof each.execute !== "function") return [name, each];
        const alone = !this.isLookup(name);
        return [
          name,
          {
            ...each,
            // The SDK tells a step's calls here one after another, in the order the model wrote them, before it
            // executes any: that is when each takes its place.
            onInputAvailable: ({ toolCallId }: { toolCallId: string }) => this.callOrder.arrive(toolCallId, alone),
            execute: (args: unknown, options?: { toolCallId?: string; abortSignal?: AbortSignal }) =>
              this.callOrder.run(options?.toolCallId, alone, () => each.execute(args, options), options?.abortSignal),
          },
        ];
      })
    );
  }

  /** Whether a tool only looks something up: it makes and changes nothing. */
  private isLookup(name: string): boolean {
    // A tool has the name of one of Texera's where both a server from outside and Texera's own list it.
    return name in (this.texera?.tools ?? {})
      ? this.texera!.lookups.has(name)
      : LOOKUP_TOOLS.has(name) || (this.outside?.lookups.has(name) ?? false);
  }

  /**
   * Whether to go on with what makes or changes something, and who approved it: the person is asked and waited for in
   * manual mode, and nothing is asked in auto mode, where no one approves it.
   *
   * @returns who approved it, or nothing where it is declined
   */
  private async approved(question: string, details: string[]): Promise<Approved | undefined> {
    const asked = { question, ...(details.length > 0 && { details }), options: APPROVE_OR_DECLINE };
    const { option, by } = await this.approvals.ask(asked, this.abortController?.signal);
    if (option !== 0) return undefined;
    return by === undefined ? {} : { by };
  }

  /** How the agent goes about what makes or changes something, from here on. Auto takes what it waits for. */
  setMode(mode: AgentMode): void {
    this.approvals.setMode(mode);
  }

  /** What the agent waits on the person for now, while it does. */
  getAsking(): Approval | undefined {
    return this.approvals.asking;
  }

  /** Takes a person's pick of what the agent waits for, with the uid of whoever picked. Whether it was taken. */
  decide(id: string, option: number, by?: number): boolean {
    return this.approvals.decide(id, option, by);
  }

  /** Who is told whenever what the agent waits on the person for changes. */
  setAskingCallback(callback: (() => void) | null): void {
    this.approvals.onChange = callback ?? undefined;
  }

  /** Makes the agent's tools anew, as after its settings changed, and takes the skills that are of use with them. */
  private resetTools(): void {
    this.tools = this.createTools();
    this.skills = skillsFor(Object.keys(this.tools));
  }

  /** Files an execution's result with what it depended on, so a later change marks it outdated. */
  private recordResult(operationId: string, stepId: string, operatorInfo: OperatorExecutionSummary): void {
    if (this.destroyed) return;
    this.workflowResultState.set(
      operationId,
      stepId,
      operatorInfo,
      this.workflowState.executionFingerprint(operationId)
    );
  }

  /** Whether the model may call a tool: every tool except those in `settings.disabledTools`. */
  private isToolEnabled(name: string): boolean {
    return ALWAYS_ENABLED_TOOLS.has(name) || !this.settings.disabledTools.has(name);
  }

  private getEnabledTools(): Record<string, any> {
    return Object.fromEntries(
      Object.entries(this.tools)
        .filter(([name]) => this.isToolEnabled(name))
        .map(([name, tool]) => [name, this.skipOnceDestroyed(tool)])
    );
  }

  /**
   * The AI SDK runs a step's tool calls before it checks the abort signal again, so a destroy() that
   * lands while the model answers would still let those calls write into the cleared workflow.
   */
  private skipOnceDestroyed(tool: any): any {
    if (typeof tool?.execute !== "function") return tool;
    const execute = tool.execute;
    return {
      ...tool,
      execute: (...args: any[]) => {
        if (this.destroyed) throw new DOMException("The agent was deleted.", "AbortError");
        return execute(...args);
      },
    };
  }

  getState(): AgentStateEnum {
    return this.state;
  }

  getWorkflowState(): WorkflowState {
    return this.workflowState;
  }

  getHead(): string {
    return this.head;
  }

  /** The turn the agent is answering, by its id: the one every step of the answer names. None while it answers none. */
  getTurnInProgress(): string | undefined {
    return this.currentMessageId;
  }

  getAncestorPath(stepId?: string): string[] {
    const target = stepId ?? this.head;
    const chain: string[] = [];
    let current: string | undefined = target;
    while (current) {
      chain.unshift(current);
      current = this.stepsById.get(current)?.parentId;
    }
    return chain;
  }

  getWorkflowResultState(): WorkflowResultState {
    return this.workflowResultState;
  }

  getClients(): Set<any> {
    return this.clients;
  }

  addClient(ws: any): void {
    this.clients.add(ws);
  }

  removeClient(ws: any): void {
    this.clients.delete(ws);
  }

  getReActSteps(): ReActStep[] {
    const all: ReActStep[] = [];
    for (const steps of this.reActStepsByMessageId.values()) {
      all.push(...steps);
    }
    return all;
  }

  getVisibleReActSteps(): ReActStep[] {
    const path = this.getAncestorPath();
    return path
      .filter(id => id !== INITIAL_STEP_ID)
      .map(id => this.stepsById.get(id)!)
      .filter(Boolean);
  }

  getAllSteps(): ReActStep[] {
    return Array.from(this.stepsById.values()).filter(s => s.id !== INITIAL_STEP_ID);
  }

  setStepCallback(callback: ReActStepCallback | null): void {
    this.stepCallback = callback;
  }

  private generateStepId(): string {
    return `step-${this.agentId}-${++this.stepCounter}-${Date.now()}`;
  }

  /** Takes a step among the agent's steps, and tells of it. */
  private addStep(step: ReActStep, messages: ChatMessage[] = []): void {
    if (this.destroyed) return;
    let steps = this.reActStepsByMessageId.get(step.messageId);
    if (!steps) {
      steps = [];
      this.reActStepsByMessageId.set(step.messageId, steps);
    }
    steps.push(step);
    this.stepsById.set(step.id, step);
    if (this.stepCallback) {
      this.stepCallback(step, messages);
    }
  }

  /**
   * Records a step: the messages it adds to the conversation are kept first, together, each as part of the step and
   * of its turn, and then the step is told, with its messages as they are kept. So what anyone is told of a step is
   * in the conversation already.
   */
  private async record(step: ReActStep, messages: StepMessage[]): Promise<ChatMessage[]> {
    const kept = await this.conversation.append(
      messages.map(each => ({ ...each, sentAt: step.timestamp, step: step.id, turn: step.messageId }))
    );
    this.addStep(step, kept);
    return kept;
  }

  /** What the model reads: the conversation's messages as they are kept, each person's under their name. */
  private async readConversation(): Promise<ModelMessage[]> {
    return (await this.conversation.messages()).map(asRead);
  }

  /**
   * Ends an answer that an agent before this one did not end, as when the service stopped under it, before anything
   * else is added to the conversation: the calls it left without a result get one, since the model is asked nothing
   * while a call has none, and a step says that the answer was cut off. An agent that keeps its own conversation
   * was there for all of it, and has nothing to end.
   */
  private async endCutOffAnswer(): Promise<void> {
    if (this.ownConversation) return;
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

  /**
   * Records that the conversation read a dataset or a model, where the conversation keeps what it read. It never
   * fails what was reading: a record that could not be made is logged.
   */
  private async noteRead(resourceId: number): Promise<void> {
    if (!this.conversation.recordRead) return;
    try {
      await this.conversation.recordRead(resourceId);
    } catch (error) {
      this.log.warn({ err: error, resourceId }, "could not record what the conversation read");
    }
  }

  getSystemInfo(): {
    systemPrompt: string;
    tools: Array<{ name: string; description: string; inputSchema: any; enabled: boolean }>;
  } {
    const toolsInfo = Object.entries(this.tools).map(([name, toolDef]) => {
      const description = toolDef.description || "";
      const inputSchema = toolDef.parameters || {};
      const enabled = this.isToolEnabled(name);

      return {
        name,
        description,
        inputSchema,
        enabled,
      };
    });

    return {
      systemPrompt: this.systemPrompt,
      tools: toolsInfo,
    };
  }

  getSettings(): AgentSettings {
    return { ...this.settings };
  }

  updateSettings(updates: {
    maxOperatorResultCharLimit?: number;
    maxOperatorResultCellCharLimit?: number;
    operatorResultSerializationMode?: OperatorResultSerializationMode;
    toolTimeoutMs?: number;
    executionTimeoutMs?: number;
    disabledTools?: Set<string>;
    maxSteps?: number;
  }): void {
    if (updates.maxOperatorResultCharLimit !== undefined) {
      this.settings.maxOperatorResultCharLimit = updates.maxOperatorResultCharLimit;
    }
    if (updates.maxOperatorResultCellCharLimit !== undefined) {
      this.settings.maxOperatorResultCellCharLimit = updates.maxOperatorResultCellCharLimit;
    }
    if (updates.operatorResultSerializationMode !== undefined) {
      this.settings.operatorResultSerializationMode = updates.operatorResultSerializationMode;
    }
    if (updates.toolTimeoutMs !== undefined) {
      this.settings.toolTimeoutMs = updates.toolTimeoutMs;
    }
    if (updates.executionTimeoutMs !== undefined) {
      this.settings.executionTimeoutMs = updates.executionTimeoutMs;
    }
    if (updates.disabledTools !== undefined) {
      this.settings.disabledTools = updates.disabledTools;
    }
    if (updates.maxSteps !== undefined) {
      this.settings.maxSteps = Math.max(1, Math.trunc(updates.maxSteps));
    }

    this.resetTools();
    this.log.info(
      {
        maxOperatorResultCharLimit: this.settings.maxOperatorResultCharLimit,
        maxOperatorResultCellCharLimit: this.settings.maxOperatorResultCellCharLimit,
      },
      "settings updated"
    );
  }

  async refreshWorkflowFromBackend(): Promise<void> {
    // A workflow edited in a room is whatever the room holds now: people change it between the agent's turns.
    if (this.inRoom) {
      try {
        await this.readFromRoom();
      } catch (error) {
        this.log.warn({ err: error }, "failed to read the workflow from its room");
      }
      return;
    }

    // HEAD at a real step means the workflow is determined by that step's snapshot;
    // only reload from backend when HEAD is the initial sentinel.
    if (this.head !== INITIAL_STEP_ID) {
      return;
    }

    if (!this.delegateConfig?.workflowId || !this.delegateConfig?.userToken) {
      return;
    }

    try {
      const { retrieveWorkflow } = await import("../api/workflow-api");
      const workflow = await retrieveWorkflow(
        this.delegateConfig.userToken,
        this.delegateConfig.workflowId,
        this.abortController?.signal
      );
      if (this.destroyed) return;
      this.workflowState.setWorkflowContent(workflow.content);
      // The workflow's own name is the one the agent saves it under, where the agent was not told it: an agent
      // made anew for a chat is told only which workflow the chat builds.
      if (this.delegateConfig.workflowName === undefined && workflow.name) {
        this.delegateConfig = { ...this.delegateConfig, workflowName: workflow.name };
      }
      this.log.debug({ workflowId: this.delegateConfig.workflowId }, "refreshed workflow from backend");
    } catch (error) {
      this.log.warn({ err: error }, "failed to refresh workflow from backend");
    }
  }

  setDelegateConfig(config: DelegateConfig): void {
    this.delegateConfig = config;
    if (config.computingUnitId !== undefined) this.lastUnit = config.computingUnitId;

    this.resetTools();

    this.setupWorkflowChangeHandlers();
  }

  /**
   * Makes a new workflow of the user's, named so, and builds it from here on: for a chat that started without one.
   * What the agent changes then goes into that workflow (into its room, where the deployment edits in rooms), and
   * its executions are that workflow's.
   */
  async startWorkflow(name: string): Promise<{ id: number; name: string }> {
    const config = this.delegateConfig;
    if (!config) throw new Error("There is no user to make a workflow for.");
    if (config.workflowId !== undefined)
      throw new Error(`This agent builds the workflow ${config.workflowId} already.`);
    // Made for the conversation, where it is one of the catalog's: the workflow is then recorded as made in the
    // chat, which is what shares it with whoever the chat is shared with.
    const workflow = await createWorkflow(
      config.userToken,
      name,
      this.workflowState.getWorkflowContent(),
      this.conversation.rid
    );
    // The conversation is the workflow's from here on, wherever it is kept, before the agent builds on it.
    await this.conversation.setWorkflow?.(workflow.wid);
    this.delegateConfig = { ...config, workflowId: workflow.wid, workflowName: workflow.name };
    this.setupWorkflowChangeHandlers();
    // The room holds the new workflow as the Dashboard Service saved it: the agent's next change is made from it.
    if (this.inRoom) await this.readFromRoom();
    this.log.info({ workflowId: workflow.wid }, "started a workflow");
    return { id: workflow.wid, name: workflow.name };
  }

  /**
   * Point the delegate at the warehouse the workspace has selected now. The rest
   * of the config is fixed at creation; this one travels per prompt because the
   * user can pick (or first load) a warehouse after the agent exists (#7751).
   */
  setDelegateWarehouse(warehouseId: number | undefined): void {
    if (!this.delegateConfig || this.delegateConfig.warehouseId === warehouseId) {
      return;
    }
    this.delegateConfig = { ...this.delegateConfig, warehouseId };
  }

  /** Makes a computing unit the one the agent executes on from here on, as the user or the agent chose it. */
  setDelegateComputingUnit(computingUnitId: number | undefined): void {
    if (!this.delegateConfig || this.delegateConfig.computingUnitId === computingUnitId) {
      return;
    }
    this.delegateConfig = { ...this.delegateConfig, computingUnitId };
    if (computingUnitId === undefined) return;
    this.lastUnit = computingUnitId;
    // It is the choice of whoever the agent works for now: their next turns execute there too.
    const uid = this.delegateConfig.userInfo?.uid;
    if (uid !== undefined) this.unitOf.set(uid, computingUnitId);
  }

  /**
   * Takes up the conversation that an agent before this one had, as after a restart: where each person's turns
   * execute is what the conversation's messages say was chosen. Nothing is added to the conversation by taking it
   * up, so that whoever may only read a chat can open it: an answer that was cut off is ended by the next turn
   * (endCutOffAnswer).
   */
  async resume(): Promise<void> {
    const { byUser, last } = unitsChosenIn(await this.conversation.messages());
    for (const [uid, computingUnitId] of byUser) this.unitOf.set(uid, computingUnitId);
    if (last === undefined) return;
    this.lastUnit = last;
    if (this.delegateConfig) this.delegateConfig = { ...this.delegateConfig, computingUnitId: last };
  }

  /**
   * The unit a person's turn executes on: the one chosen in a turn of theirs, or else the one chosen last in the
   * chat, if they may execute on it too, as on a unit that is shared with them. None when they have yet to choose:
   * a unit is its owner's, so one person's choice is not another's.
   */
  private async unitFor({ token, author }: TurnOptions): Promise<number | undefined> {
    const candidate = this.unitOf.get(author.uid) ?? this.lastUnit;
    if (candidate === undefined) return undefined;
    try {
      const units = await listComputingUnits(token);
      return units.some(unit => unit.id === candidate && unit.status === "Running") ? candidate : undefined;
    } catch (error) {
      this.log.warn({ err: error }, "could not list the user's computing units");
      return undefined;
    }
  }

  getDelegateConfig(): DelegateConfig | undefined {
    return this.delegateConfig;
  }

  private setupWorkflowChangeHandlers(): void {
    if (this.workflowChangeSubscription) {
      this.workflowChangeSubscription.unsubscribe();
    }

    const subscription = new Subscription();
    const workflowChanged$ = this.workflowState.getWorkflowChangedStream();

    // A workflow edited in a room is saved by the shared editing service, as each change is made there: saving it
    // here as well would write over what people changed in the room meanwhile.
    if (!this.inRoom && this.delegateConfig?.workflowId && this.delegateConfig.userToken) {
      const persistSubscription = workflowChanged$.pipe(debounceTime(PERSIST_DEBOUNCE_MS)).subscribe(async () => {
        if (!this.delegateConfig?.workflowId || !this.delegateConfig.userToken) {
          return;
        }

        try {
          const { persistWorkflow } = await import("../api/workflow-api");
          const workflowContent = this.workflowState.getWorkflowContent();
          await persistWorkflow(
            this.delegateConfig.userToken,
            this.delegateConfig.workflowId,
            this.delegateConfig.workflowName || "Agent Workflow",
            workflowContent
          );
          this.log.debug({ workflowId: this.delegateConfig.workflowId }, "auto-persisted workflow");
        } catch (error) {
          this.log.error({ err: error }, "failed to auto-persist workflow");
        }
      });

      subscription.add(persistSubscription);
    }

    this.workflowChangeSubscription = subscription;
    this.workflowState.addSubscription(subscription);
  }

  async sendMessage(
    userMessage: string,
    messageSource?: "chat" | "feedback",
    turn?: TurnOptions
  ): Promise<AgentMessageResult> {
    // State flips synchronously, before the first await below, so a second
    // prompt arriving while this one is mid-flight sees GENERATING and is
    // rejected instead of interleaving with this run's head/abortController/
    // currentMessageId (#8711).
    if (this.state !== AgentStateEnum.AVAILABLE) {
      throw new Error("Agent is busy processing another message");
    }
    const messageId = `msg-${this.agentId}-${++this.messageCounter}-${Date.now()}`;
    let stepIndex = 0;
    // Ends the turn with a step that says how it ended: at the step limit, stopped, or failed.
    const addClosingStep = async (content: string): Promise<void> => {
      stepIndex++;
      const step: ReActStep = {
        id: this.generateStepId(),
        parentId: this.head,
        messageId,
        stepId: stepIndex,
        timestamp: Date.now(),
        role: "agent",
        content,
        isBegin: false,
        isEnd: true,
      };
      // The next turn reads how this one ended, as the chat shows it.
      await this.record(step, [{ message: { role: "assistant", content } }]);
      this.head = step.id;
    };

    // The person's message, as the first step of the turn: their own words, with who sent them and what they picked
    // to go with them. The model reads it under its sender's name (asRead), as where it is kept says who that is.
    let userStepId: string | undefined;
    const addUserStep = async (): Promise<void> => {
      const workflowContent = this.workflowState.getWorkflowContent();
      const estimatedInputTokens = Math.ceil(userMessage.length / 4);
      const step: ReActStep = {
        id: this.generateStepId(),
        parentId: this.head,
        messageId,
        stepId: 0,
        timestamp: Date.now(),
        role: "user",
        content: userMessage,
        isBegin: true,
        isEnd: true,
        messageSource,
        ...(turn && { author: turn.author }),
        ...(turn?.references?.length && { references: turn.references }),
        beforeWorkflowContent: workflowContent,
        afterWorkflowContent: workflowContent,
        usage: {
          inputTokens: estimatedInputTokens,
          outputTokens: 0,
          totalTokens: estimatedInputTokens,
        },
      };
      const [said] = await this.record(step, [
        {
          message: { role: "user", content: userMessage },
          ...(turn && { sender: { uid: turn.author.uid, name: turn.author.name } }),
          ...(turn?.references?.length && { shown: { references: turn.references } }),
        },
      ]);
      this.head = userStepId = step.id;
      // In a chat, an execution the turn asks for is asked in this message: by the chat, and the message's place.
      const conversation = this.conversation.rid;
      this.askedIn =
        conversation !== undefined && said?.seq !== undefined ? { conversation, seq: said.seq } : undefined;
      // The datasets and models the person picked are what the chat read, as far as the conversation keeps that. An
      // operator they picked is part of the chat's own workflow.
      await Promise.all(
        (turn?.references ?? []).flatMap(reference =>
          reference.kind === "operator" ? [] : [this.noteRead(reference.id)]
        )
      );
    };

    // The agent is busy from here on: whoever asks its state meanwhile is told so. Whatever fails after this, the
    // end of the turn makes it available again.
    this.state = AgentStateEnum.GENERATING;
    this.abortController = new AbortController();
    this.currentMessageId = messageId;
    // The turn goes about what it makes and changes as whoever it is for said with their message.
    this.approvals.setMode(turn?.mode ?? "auto");

    try {
      // The turn is for whoever wrote the message: everything it does, it does in their name, and first of all what
      // it adds to the conversation.
      if (turn && this.delegateConfig) {
        this.delegateConfig = { ...this.delegateConfig, userToken: turn.token, userInfo: turn.author };
      }
      // Before anything else is added to the conversation. A turn that cannot do this adds nothing, and fails.
      await this.endCutOffAnswer();

      try {
        // It executes where they do, and thinks with the model that is reached in their name.
        if (turn && this.delegateConfig) {
          const computingUnitId = this.conversational ? await this.unitFor(turn) : this.delegateConfig.computingUnitId;
          this.delegateConfig = { ...this.delegateConfig, computingUnitId };
          if (this.modelFor) this.model = this.modelFor(turn.token);
        }
        // Where each user's executions keep their results in a warehouse of theirs and their page named none, the
        // agent executes into their first one.
        if (this.conversational && this.delegateConfig && this.delegateConfig.warehouseId === undefined) {
          const warehouseId = await warehouseFor(this.delegateConfig.userToken).catch(() => undefined);
          this.delegateConfig = { ...this.delegateConfig, warehouseId };
        }

        await this.refreshWorkflowFromBackend();
        // The refresh swallows its own errors, an abort among them, and the AI SDK does not check the signal before
        // its first model call. A stop or delete during the refresh ends the turn here.
        this.abortController?.signal.throwIfAborted();
        void this.showInRoom();

        let beforeStepContent = this.workflowState.getWorkflowContent();
        await addUserStep();

        // The limit for this turn: one saved while the turn is in flight applies from the next
        // message on.
        const maxSteps = this.settings.maxSteps;
        // Whether the limit is what ended the turn. The AI SDK asks `stopWhen` only after a step
        // whose tool calls were executed, when the loop would otherwise go on, so its answer says
        // so exactly. The last step's finish reason does not: it is the provider's word, and the
        // SDK goes on after a tool call that a provider reported as a plain "stop".
        let stoppedAtStepLimit = false;
        // What failed at the end of a step, as keeping its messages. The SDK does not let what it calls at a step's
        // end fail the turn, and would go on with a step that was not kept: so the failure is taken out of there,
        // ends the loop, and fails the turn.
        let stepFailure: { error: unknown } | undefined;

        let isFirstStep = true;
        let lastPreparedMessages: ModelMessage[] | undefined;

        const loop = new ToolLoopAgent({
          model: this.model,
          instructions: this.systemPrompt,
          tools: this.getEnabledTools(),
          temperature: 0.2,
          stopWhen: ({ steps }) => {
            if (stepFailure) return true;
            stoppedAtStepLimit = steps.length >= maxSteps;
            return stoppedAtStepLimit;
          },
          // Each step reads the SDK's own messages unchanged: the previous step's input and response.
          // So every model call begins with the previous call's input, and a provider's prompt cache
          // can reuse it. The model reads the workflow and its results through the read tools.
          prepareStep: async ({ messages }) => {
            // Each step starts from what the room holds: someone may have changed the workflow since the last one.
            if (this.inRoom) {
              try {
                await this.readFromRoom();
              } catch (error) {
                this.log.warn({ err: error }, "failed to read the workflow from its room");
              }
            }
            this.stepInProgress = this.generateStepId();
            // No call of a step before this one still holds a place: one that was never executed would keep this
            // step's calls waiting.
            this.callOrder.clear();
            lastPreparedMessages = messages;
            return undefined;
          },
          // The model may write several tool calls in one step, as three lookups, or a lookup beside a change: the
          // SDK starts them together, and each is executed in its turn (CallOrder). The model is reached through
          // the LiteLLM proxy as an OpenAI chat model, whatever provider is behind it, so this one option says it.
          // reasoning_effort is configured per-model in litellm-config.yaml via extra_body
          // to bypass LiteLLM's param validation — do not pass it here.
          providerOptions: { openai: { parallelToolCalls: true } },
        });

        const result = await loop.generate({
          // The conversation as it is kept, with the message just added to it.
          messages: await this.readConversation(),
          abortSignal: this.abortController?.signal,
          onStepEnd: async ({ text, toolCalls, content, usage, response, finishReason }) => {
            try {
              stepIndex++;

              const formattedToolCalls = toolCalls?.map(tc => ({
                toolName: tc.toolName,
                toolCallId: tc.toolCallId,
                input: tc.input,
              }));

              const formattedToolResults = content
                .filter(part => part.type === "tool-result" || part.type === "tool-error")
                .map(part => ({
                  toolCallId: part.toolCallId,
                  output:
                    part.type === "tool-error"
                      ? part.error instanceof Error
                        ? part.error.message
                        : String(part.error)
                      : part.output,
                  isError: part.type === "tool-error" || isErrorResult(part.output),
                }));
              const toolResultsByCallId = new Map(formattedToolResults.map(result => [result.toolCallId, result]));

              const afterStepContent = this.workflowState.getWorkflowContent();

              const agentStepId = this.stepInProgress ?? this.generateStepId();
              this.stepInProgress = undefined;
              const agentStep: ReActStep = {
                id: agentStepId,
                parentId: this.head,
                messageId,
                stepId: stepIndex,
                timestamp: Date.now(),
                role: "agent",
                content: text || "",
                isBegin: isFirstStep,
                isEnd: false,
                toolCalls: formattedToolCalls,
                toolResults: formattedToolResults,
                usage: usage
                  ? {
                      inputTokens: usage.inputTokens,
                      outputTokens: usage.outputTokens,
                      totalTokens: usage.totalTokens,
                    }
                  : undefined,
                inputMessages: lastPreparedMessages,
                beforeWorkflowContent: beforeStepContent,
                afterWorkflowContent: afterStepContent,
              };
              lastPreparedMessages = undefined;

              // What a tool answered besides its words, such as the datasets a search found, is what the chat draws
              // from. The model reads the words alone, so the rest is kept beside the message of the results.
              const drawnFrom = Object.fromEntries(
                formattedToolResults
                  .filter(result => typeof result.output === "object" && result.output !== null)
                  .map(result => [result.toolCallId, result.output])
              );
              const messages: StepMessage[] = response.messages.map(message => ({
                message,
                ...(message.role === "tool" && Object.keys(drawnFrom).length > 0 && { shown: { outputs: drawnFrom } }),
              }));
              const unexecuted = unexecutedToolCallsMessage(toolCalls, toolResultsByCallId, endedWith(finishReason));
              if (unexecuted) messages.push({ message: unexecuted, modelOnly: true });
              await this.record(agentStep, messages);
              this.head = agentStepId;

              beforeStepContent = afterStepContent;
              isFirstStep = false;
            } catch (error) {
              stepFailure ??= { error };
            }
          },
        });

        // A step that could not be kept ended the loop, and fails the turn with what failed it.
        if (stepFailure) throw stepFailure.error;

        // A stop that lands on the last allowed step lets `loop.generate` return normally, since the
        // stop condition ends the loop before another model call can see the abort. Such a turn ends
        // like a stop on an earlier step, in the catch below.
        this.abortController?.signal.throwIfAborted();

        // A turn the limit cut short has no closing answer, so the agent says why it stopped.
        if (stoppedAtStepLimit) await addClosingStep(stepLimitNotice(maxSteps));

        const msgSteps = this.reActStepsByMessageId.get(messageId);
        if (msgSteps && msgSteps.length > 0) {
          const lastStep = msgSteps[msgSteps.length - 1];
          if (lastStep.role === "agent") {
            lastStep.isEnd = true;
          }
        }

        const finalUsage = (result as any).totalUsage || result.usage;
        const usage: TokenUsage = {
          inputTokens: finalUsage?.inputTokens ?? finalUsage?.promptTokens ?? 0,
          outputTokens: finalUsage?.outputTokens ?? finalUsage?.completionTokens ?? 0,
          totalTokens: finalUsage?.totalTokens ?? 0,
        };

        return {
          response: result.text,
          messages: result.response.messages,
          usage,
          stopped: false,
        };
      } catch (error: any) {
        // Someone else added to the conversation meanwhile: nothing more is added after what they added, not even
        // how this turn ended.
        if (error instanceof ConversationMovedOn) throw error;

        const errorMessage = error?.message || String(error);
        const isAborted = error?.name === "AbortError" || this.abortController?.signal.aborted;

        // A turn that failed before the model was asked still holds the message it was to answer: how the turn
        // ended is said after it, in the conversation as in the chat.
        if (userStepId === undefined) await addUserStep();

        if (isAborted) {
          await addClosingStep("Generation stopped by user.");
          return {
            response: "",
            messages: [],
            usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
            stopped: true,
          };
        }

        await addClosingStep(`Error: ${errorMessage}`);
        return {
          response: "",
          messages: [],
          usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
          stopped: false,
          error: errorMessage,
        };
      }
    } finally {
      this.abortController = null;
      this.stepInProgress = undefined;
      this.callOrder.clear();
      this.currentMessageId = undefined;
      this.askedIn = undefined;
      this.state = AgentStateEnum.AVAILABLE;
      void this.leaveRoom();
    }
  }

  stop(): void {
    // Only a run in flight can be stopped. An idle agent has no finally to
    // reset STOPPING, so setting it here would wedge sendMessage's busy guard.
    if (this.state !== AgentStateEnum.GENERATING) {
      return;
    }
    this.state = AgentStateEnum.STOPPING;
    if (this.abortController) {
      this.abortController.abort();
    }
  }

  clearHistory(): void {
    this.reActStepsByMessageId.clear();
    this.stepsById.clear();
    this.ownConversation?.clear();
    this.currentMessageId = undefined;
    this.head = INITIAL_STEP_ID;
    const initialStep: ReActStep = {
      id: INITIAL_STEP_ID,
      messageId: "initial",
      stepId: -1,
      timestamp: Date.now(),
      role: "user",
      content: "",
      isBegin: true,
      isEnd: true,
    };
    this.stepsById.set(INITIAL_STEP_ID, initialStep);
  }

  /** The operations a step wrote: those of its batches that changed the workflow, as each batch's result names them. */
  private operatorsWrittenIn(step: ReActStep): string[] {
    const written: string[] = [];
    for (const call of step.toolCalls ?? []) {
      if (call.toolName !== TOOL_NAME_EDIT_WORKFLOW) continue;
      const result = step.toolResults?.find(each => each.toolCallId === call.toolCallId);
      if (!result || result.isError) continue;
      const operations = (result.output as { operations?: unknown } | undefined)?.operations;
      if (Array.isArray(operations)) written.push(...operations.filter(each => typeof each === "string"));
    }
    return written;
  }

  /** The steps that wrote one of the operators, or every step when none is named. */
  public getReActStepsByOperatorIds(operatorIds: string[]): ReActStep[] {
    const allSteps = this.getReActSteps();
    if (!operatorIds || operatorIds.length === 0) {
      return allSteps;
    }
    const asked = new Set(operatorIds);
    return allSteps.filter(step => this.operatorsWrittenIn(step).some(id => asked.has(id)));
  }

  destroy(): void {
    // Abort a run in flight, or it goes on calling the model and executing operators with the
    // user's token after the agent is gone. The steps it records as it winds down reach no one.
    this.destroyed = true;
    this.stop();
    this.stepCallback = null;

    if (this.workflowChangeSubscription) {
      this.workflowChangeSubscription.unsubscribe();
      this.workflowChangeSubscription = null;
    }

    this.workflowState.destroy();
    void this.texera?.close();

    this.clients.clear();

    this.reActStepsByMessageId.clear();
    this.stepsById.clear();
    this.ownConversation?.clear();
    this.workflowResultState.clear();
    this.currentMessageId = undefined;
  }
}
