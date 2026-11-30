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

import { generateText, type ModelMessage, type LanguageModel, stepCountIs } from "ai";
import { Subscription } from "rxjs";
import { debounceTime } from "rxjs/operators";
import { WorkflowState } from "./workflow-state";
import { WorkflowSystemMetadata } from "./util/workflow-system-metadata";
import { WorkflowResultState } from "./workflow-result-state";
import { formatOperatorResult } from "./tools/result-formatting";
import type { AgentSettings, ReActStep, TokenUsage, UserInfo } from "../types/agent";
import {
  AgentState as AgentStateEnum,
  DEFAULT_AGENT_SETTINGS,
  OperatorResultSerializationMode,
  INITIAL_STEP_ID,
} from "../types/agent";
import { buildSystemPrompt } from "./prompts";
import {
  createAddOperatorTool,
  createModifyOperatorTool,
  createDeleteOperatorTool,
  TOOL_NAME_ADD_OPERATOR,
  TOOL_NAME_MODIFY_OPERATOR,
  TOOL_NAME_DELETE_OPERATOR,
  type ToolContext,
} from "./tools/workflow-crud-tools";
import {
  createExecuteOperatorTool,
  executeOperatorAndFormat,
  TOOL_NAME_EXECUTE_OPERATOR,
  type ExecutionConfig,
} from "./tools/workflow-execution-tools";
import { assembleContext, informingTools } from "./util/context-utils";
import { outsideTools } from "../mcp/mcp-tools";
import { env } from "../config/env";
import { compileWorkflowAsync, type WorkflowCompilationResponse } from "../api/compile-api";
import { createLogger } from "../logger";
import type { Logger } from "pino";
import { createErrorResult, isErrorResult } from "./tools/tools-utility";
import { changeRoom, readRoom, roomsInUse, tellPresence } from "../api/room-api";
import { listComputingUnits, warehouseFor } from "../api/resource-api";
import { createWorkflow } from "../api/workflow-api";
import type { WorkflowContent } from "../types/workflow";
import { createConversationTools } from "./tools/conversation-tools";
import { createResourceTools } from "./tools/resource-tools";
import type { ResourceReference } from "../types/chat";

const PERSIST_DEBOUNCE_MS = 500;

/** What an agent that chooses its computing unit is told when it executes before it has chosen one. */
const NO_COMPUTING_UNIT =
  "No computing unit is chosen for this chat's executions. Call listComputingUnits, then choose one with " +
  "useComputingUnit, or make one with createComputingUnit.";

/** What an agent in a chat is told when it changes or executes a workflow before the chat has one. */
const NO_WORKFLOW =
  "This chat has no workflow yet. Call start_workflow with a short name for it first, then add its operators.";

/** The tools that change the workflow, whose changes are made in its room where a deployment edits in rooms. */
const WORKFLOW_CHANGING_TOOLS = new Set([TOOL_NAME_ADD_OPERATOR, TOOL_NAME_MODIFY_OPERATOR, TOOL_NAME_DELETE_OPERATOR]);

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
  agentName?: string;
  systemPrompt?: string;
  /** JWT of the user the agent acts for, sent on backend calls that are not tied to a workflow. */
  userToken?: string;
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
}

/** Who a turn is for, when several people talk to one agent: the person whose message it answers. */
export interface TurnOptions {
  /** Their token: everything the turn does, it does in their name. */
  token: string;
  author: UserInfo;
  /** The datasets and models they picked to go with their message. */
  references?: ResourceReference[];
}

export interface AgentMessageResult {
  response: string;
  messages: ModelMessage[];
  usage: TokenUsage;
  stopped: boolean;
  error?: string;
}

type ReActStepCallback = (step: ReActStep) => void;

/**
 * A single Texera agent instance.
 *
 * Owns the conversation (ReAct step tree with HEAD tracking), the
 * workflow being edited (`WorkflowState`), cached operator execution results
 * (`WorkflowResultState`), and the tool surface exposed to the LLM. Each call
 * to `sendMessage` drives one multi-step generation via the Vercel AI SDK,
 * streaming step updates to subscribed clients.
 */
export class TexeraAgent {
  readonly agentId: string;
  readonly agentName: string;
  readonly modelType: string;
  readonly createdAt: Date;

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
  /** The tools the agent has from outside Texera, by name: those of the MCP servers the deployment names. */
  private outside: Record<string, any> = {};
  private systemPrompt: string;
  private settings: AgentSettings;

  private reActStepsByMessageId: Map<string, ReActStep[]> = new Map();

  private currentMessageId: string | undefined = undefined;

  private delegateConfig?: DelegateConfig;

  private stepCallback: ReActStepCallback | null = null;

  private messageCounter = 0;

  private tools: Record<string, any>;

  private abortController: AbortController | null = null;

  private workflowChangeSubscription: Subscription | null = null;

  private log: Logger;

  constructor(config: TexeraAgentConfig) {
    this.agentId = config.agentId;
    this.agentName = config.agentName || `Agent-${config.agentId}`;
    this.modelType = config.modelType;
    this.createdAt = new Date();
    this.model = config.model;
    this.userToken = config.userToken;
    this.modelFor = config.modelFor;
    this.conversational = config.conversational ?? false;
    this.systemPrompt = config.systemPrompt || "";
    this.log = createLogger("TexeraAgent", { agentId: this.agentId });

    this.workflowState = new WorkflowState();
    this.metadataStore = WorkflowSystemMetadata.getInstance();
    this.workflowResultState = new WorkflowResultState(() => this.getAncestorPath());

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
      systemPrompt: this.systemPrompt,
    };

    this.tools = this.createTools();
  }

  async initialize(): Promise<void> {
    try {
      if (!this.metadataStore.isInitialized()) {
        await this.metadataStore.initializeFromBackend();
      }

      // An agent in a chat also has the tools of the servers the deployment names, such as a search of the
      // literature: what they answer is what the agent learned, so it is kept whole in what it reads at each step.
      if (this.conversational) {
        this.outside = (await outsideTools(env.AGENT_MCP_SERVERS, Object.keys(this.createTools()))).tools;
        for (const name of Object.keys(this.outside)) informingTools.add(name);
      }

      this.rebuildSystemPrompt();

      this.tools = this.createTools();
      this.log.info({ operatorCount: this.metadataStore.getOperatorCount() }, "agent initialized");
    } catch (error) {
      this.log.error({ err: error }, "failed to initialize metadata");
    }
  }

  private rebuildSystemPrompt(): void {
    this.systemPrompt = buildSystemPrompt(this.metadataStore, this.settings.allowedOperatorTypes, {
      conversational: this.conversational,
      outsideTools: Object.keys(this.outside),
    });
    this.settings.systemPrompt = this.systemPrompt;
  }

  /**
   * What holds now besides the dataflow, for an agent in a chat: whether the chat has a workflow yet, and whether it
   * has chosen where it executes.
   */
  private situation(): string[] {
    if (!this.conversational) return [];
    const { workflowId, workflowName, computingUnitId } = this.delegateConfig ?? {};
    return [
      workflowId === undefined
        ? "This chat has no workflow yet. When the person asks you to build one, call start_workflow first."
        : `This chat builds the workflow with id ${workflowId}${workflowName ? `, ${workflowName}` : ""}.`,
      computingUnitId === undefined
        ? "No computing unit is chosen for this chat's executions yet."
        : `This chat's executions run on the computing unit with id ${computingUnitId}.`,
    ];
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

  /** Shows the people in the room where the agent is at work: on the operators it just added or changed. */
  private async showInRoom(operatorIds: string[] = []): Promise<void> {
    const room = this.room;
    if (!room) return;
    const last = operatorIds.at(-1);
    const position = last === undefined ? undefined : this.workflowState.getOperatorPosition(last);
    await tellPresence(room.token, room.workflowId, {
      name: this.agentName,
      selection: operatorIds,
      // A little inside the operator's card, as a person's pointer would be on it.
      ...(position && { pointer: { x: position.x + 40, y: position.y + 24 } }),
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
      maxOperatorResultCharLimit: this.settings.maxOperatorResultCharLimit,
      maxOperatorResultCellCharLimit: this.settings.maxOperatorResultCellCharLimit,
      executionTimeoutMs: this.settings.executionTimeoutMs,
    };
  }

  private createTools(): Record<string, any> {
    const operatorSchemas = new Map<string, any>();
    for (const type of Object.keys(this.metadataStore.getAllOperatorTypes())) {
      const jsonSchema = this.metadataStore.getSchema(type);
      const additionalMetadata = this.metadataStore.getAdditionalMetadata(type);
      if (jsonSchema) {
        operatorSchemas.set(type, { jsonSchema, additionalMetadata });
      }
    }

    const getExecutionConfig = this.delegateConfig ? () => this.buildExecutionConfig()! : undefined;

    const context: ToolContext = {
      metadataStore: this.metadataStore,
      placeOnlyNew: this.conversational,
      settings: {
        maxOperatorResultCharLimit: this.settings.maxOperatorResultCharLimit,
        toolTimeoutMs: this.settings.toolTimeoutMs,
        executionTimeoutMs: this.settings.executionTimeoutMs,
      },
    };

    const tools: Record<string, any> = {
      [TOOL_NAME_DELETE_OPERATOR]: createDeleteOperatorTool(this.workflowState, context),
      [TOOL_NAME_ADD_OPERATOR]: createAddOperatorTool(this.workflowState, operatorSchemas, context),
      [TOOL_NAME_MODIFY_OPERATOR]: createModifyOperatorTool(this.workflowState, context),
    };

    if (getExecutionConfig) {
      tools[TOOL_NAME_EXECUTE_OPERATOR] = createExecuteOperatorTool(
        this.workflowState,
        getExecutionConfig,
        (opId, operatorInfo) => {
          this.workflowResultState.set(opId, this.head, operatorInfo);
        }
      );
    }

    // What the agent finds and asks beyond the workflow, in a chat that shows it: the user's datasets and models,
    // the computing units, the workflow it starts, and a question with its choices.
    if (this.conversational) {
      // A tool that cannot be used yet is refused with what to do about it: one that changes or executes the
      // workflow while the chat has none, and an execution before the agent has chosen where it runs. The tools stay
      // the same from the first step on, as what the model is given is kept for its next request.
      const refusedWhile = (name: string, problem: () => string | undefined) => {
        const original = tools[name];
        if (!original) return;
        tools[name] = {
          ...original,
          execute: (args: unknown, options: unknown) => {
            const why = problem();
            return why === undefined ? original.execute(args, options) : createErrorResult(why);
          },
        };
      };
      const noWorkflow = () => (this.delegateConfig?.workflowId === undefined ? NO_WORKFLOW : undefined);
      for (const name of WORKFLOW_CHANGING_TOOLS) refusedWhile(name, noWorkflow);
      refusedWhile(
        TOOL_NAME_EXECUTE_OPERATOR,
        () => noWorkflow() ?? (this.delegateConfig?.computingUnitId === undefined ? NO_COMPUTING_UNIT : undefined)
      );
      const token = () => this.delegateConfig?.userToken ?? this.userToken;
      Object.assign(
        tools,
        createResourceTools({ token, workflowState: this.workflowState }),
        createConversationTools({
          token,
          computingUnitId: () => this.delegateConfig?.computingUnitId,
          useComputingUnit: computingUnitId => this.setDelegateComputingUnit(computingUnitId),
          workflow: () => {
            const { workflowId, workflowName } = this.delegateConfig ?? {};
            return workflowId === undefined ? undefined : { id: workflowId, name: workflowName ?? `#${workflowId}` };
          },
          startWorkflow: name => this.startWorkflow(name),
        }),
        this.outside
      );
    }

    return tools;
  }

  /** The tools the model may call: every tool except those in `settings.disabledTools`. */
  private getEnabledTools(): Record<string, any> {
    return Object.fromEntries(Object.entries(this.tools).filter(([name]) => !this.settings.disabledTools.has(name)));
  }

  getState(): AgentStateEnum {
    return this.state;
  }

  getWorkflowState(): WorkflowState {
    return this.workflowState;
  }

  getMetadataStore(): WorkflowSystemMetadata {
    return this.metadataStore;
  }

  getHead(): string {
    return this.head;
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

  private addStep(step: ReActStep): void {
    let steps = this.reActStepsByMessageId.get(step.messageId);
    if (!steps) {
      steps = [];
      this.reActStepsByMessageId.set(step.messageId, steps);
    }
    steps.push(step);
    this.stepsById.set(step.id, step);
    if (this.stepCallback) {
      this.stepCallback(step);
    }
  }

  getSystemInfo(): {
    systemPrompt: string;
    tools: Array<{ name: string; description: string; inputSchema: any; enabled: boolean }>;
  } {
    const toolsInfo = Object.entries(this.tools).map(([name, toolDef]) => {
      const description = toolDef.description || "";
      const inputSchema = toolDef.parameters || {};
      const enabled = !this.settings.disabledTools.has(name);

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
    allowedOperatorTypes?: string[];
  }): void {
    let promptNeedsRebuild = false;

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
    if (updates.allowedOperatorTypes !== undefined) {
      this.settings.allowedOperatorTypes = updates.allowedOperatorTypes;
      promptNeedsRebuild = true;
    }

    if (promptNeedsRebuild) {
      this.rebuildSystemPrompt();
    }

    this.tools = this.createTools();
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
      const workflow = await retrieveWorkflow(this.delegateConfig.userToken, this.delegateConfig.workflowId);
      this.workflowState.setWorkflowContent(workflow.content);
      this.log.debug({ workflowId: this.delegateConfig.workflowId }, "refreshed workflow from backend");
    } catch (error) {
      this.log.warn({ err: error }, "failed to refresh workflow from backend");
    }
  }

  setDelegateConfig(config: DelegateConfig): void {
    this.delegateConfig = config;

    this.tools = this.createTools();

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
    const workflow = await createWorkflow(config.userToken, name, this.workflowState.getWorkflowContent());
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
    // It is the choice of whoever the agent works for now: their next turns execute there too.
    const uid = this.delegateConfig.userInfo?.uid;
    if (uid !== undefined && computingUnitId !== undefined) this.unitOf.set(uid, computingUnitId);
  }

  /**
   * The unit a person's turn executes on: the one chosen in a turn of theirs, or else the one the chat executed on
   * last, if they may execute on it too, as on a unit that is shared with them. None when they have yet to choose:
   * a unit is its owner's, so one person's choice is not another's.
   */
  private async unitFor({ token, author }: TurnOptions): Promise<number | undefined> {
    const candidate = this.unitOf.get(author.uid) ?? this.delegateConfig?.computingUnitId;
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
    const messageId = `msg-${this.agentId}-${++this.messageCounter}-${Date.now()}`;
    let stepIndex = 0;

    // The agent is busy from here on: whoever asks its state meanwhile is told so. Whatever fails after this, the
    // end of the turn makes it available again.
    this.state = AgentStateEnum.GENERATING;
    this.abortController = new AbortController();
    this.currentMessageId = messageId;

    try {
      // The turn is for whoever wrote the message: everything it does, it does in their name.
      if (turn && this.delegateConfig) {
        const computingUnitId = this.conversational ? await this.unitFor(turn) : this.delegateConfig.computingUnitId;
        this.delegateConfig = { ...this.delegateConfig, userToken: turn.token, userInfo: turn.author, computingUnitId };
        if (this.modelFor) this.model = this.modelFor(turn.token);
      }
      // Where each user's executions keep their results in a warehouse of theirs and their page named none, the
      // agent executes into their first one.
      if (this.conversational && this.delegateConfig && this.delegateConfig.warehouseId === undefined) {
        const warehouseId = await warehouseFor(this.delegateConfig.userToken).catch(() => undefined);
        this.delegateConfig = { ...this.delegateConfig, warehouseId };
      }

      await this.refreshWorkflowFromBackend();
      void this.showInRoom();

      let beforeStepContent = this.workflowState.getWorkflowContent();

      const estimatedInputTokens = Math.ceil(userMessage.length / 4);
      const userStepId = this.generateStepId();
      const userStep: ReActStep = {
        id: userStepId,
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
        beforeWorkflowContent: beforeStepContent,
        afterWorkflowContent: beforeStepContent,
        usage: {
          inputTokens: estimatedInputTokens,
          outputTokens: 0,
          totalTokens: estimatedInputTokens,
        },
      };
      this.addStep(userStep);
      this.head = userStepId;

      let isFirstStep = true;
      let lastPreparedMessages: ModelMessage[] | undefined;

      // Pass only the current user turn; prepareStep rebuilds full context each step
      // (historical interactions + DAG + this message).
      const currentUserMessage: ModelMessage[] = [{ role: "user", content: userMessage }];
      const result = await generateText({
        model: this.model,
        system: this.systemPrompt,
        messages: currentUserMessage,
        tools: this.getEnabledTools(),
        temperature: 0.2,
        stopWhen: stepCountIs(this.settings.maxSteps),
        prepareStep: async () => {
          // Each step starts from what the room holds: someone may have changed the workflow since the last one.
          if (this.inRoom) {
            try {
              await this.readFromRoom();
            } catch (error) {
              this.log.warn({ err: error }, "failed to read the workflow from its room");
            }
          }
          let compilationResult: WorkflowCompilationResponse | null = null;
          if (this.workflowState.getAllOperators().length > 0) {
            try {
              const logicalPlan = this.workflowState.toLogicalPlan();
              compilationResult = await compileWorkflowAsync(
                logicalPlan,
                this.delegateConfig?.userToken ?? this.userToken
              );
            } catch (e: any) {
              this.log.warn({ err: e?.message || e }, "compilation failed; proceeding without schemas");
            }
          }

          const visibleSteps = this.getVisibleReActSteps();
          const processed = assembleContext(
            visibleSteps,
            this.workflowState,
            this.getFormattedResultsForDAG(),
            false,
            compilationResult,
            this.situation()
          );
          lastPreparedMessages = processed;
          return { messages: processed };
        },
        abortSignal: this.abortController?.signal,
        // reasoning_effort is configured per-model in litellm-config.yaml via extra_body
        // to bypass LiteLLM's param validation — do not pass it here.
        providerOptions: {
          openai: { parallelToolCalls: false },
          anthropic: { disableParallelToolUse: true },
          mistral: { parallelToolCalls: false },
        },
        onStepFinish: async ({ text, toolCalls, content, usage }) => {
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

          // What the step changed is made in the room before anyone is told of the step. A change the room refuses,
          // as one by a user who may only look at the workflow, is undone here, and the model is told so in place
          // of the tool's own word that it was made.
          let roomProblem: string | undefined;
          if (this.inRoom) {
            try {
              await this.writeToRoom();
            } catch (error) {
              roomProblem = error instanceof Error ? error.message : String(error);
              this.log.warn({ err: error }, "failed to change the workflow in its room");
              if (this.roomBase) this.workflowState.setWorkflowContent(this.roomBase);
              for (const call of toolCalls ?? []) {
                const result = toolResultsByCallId.get(call.toolCallId);
                if (result && !result.isError && WORKFLOW_CHANGING_TOOLS.has(call.toolName)) {
                  result.output = createErrorResult(`The workflow was not changed: ${roomProblem}`);
                  result.isError = true;
                }
              }
            }
          }

          const afterStepContent = this.workflowState.getWorkflowContent();

          const agentStepId = this.generateStepId();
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
          this.addStep(agentStep);
          this.head = agentStepId;

          const touched = this.getOperatorIdsFromStep(agentStep);
          const touchedIds = [...touched.added, ...touched.modified];
          if (touchedIds.length > 0) void this.showInRoom(touchedIds);

          const execConfig = this.buildExecutionConfig();
          // An agent that chooses its computing unit executes nothing before it has chosen one.
          const unitChosen = !this.conversational || execConfig?.computingUnitId !== undefined;
          if (execConfig && toolCalls && !roomProblem && unitChosen) {
            const EXECUTE_AFTER_TOOLS = new Set([TOOL_NAME_ADD_OPERATOR, TOOL_NAME_MODIFY_OPERATOR]);

            for (const tc of toolCalls) {
              const tr = toolResultsByCallId.get(tc.toolCallId);
              if (!EXECUTE_AFTER_TOOLS.has(tc.toolName)) continue;
              if (!tr || tr.isError) continue;

              const operatorId = (tc.input as any)?.operatorId;
              if (!operatorId) continue;

              try {
                await executeOperatorAndFormat(this.workflowState, execConfig, operatorId, {
                  abortSignal: this.abortController?.signal,
                  onResult: (opId, operatorInfo) => {
                    this.workflowResultState.set(opId, this.head, operatorInfo);
                  },
                });
              } catch (e: any) {
                this.log.warn({ operatorId, err: e?.message || e }, "post-step execution failed");
              }
            }
          }

          beforeStepContent = afterStepContent;
          isFirstStep = false;
        },
      });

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
      const errorMessage = error?.message || String(error);
      const isAborted = error?.name === "AbortError" || this.abortController?.signal.aborted;

      if (isAborted) {
        stepIndex++;
        const stoppedStepId = this.generateStepId();
        const stoppedStep: ReActStep = {
          id: stoppedStepId,
          parentId: this.head,
          messageId,
          stepId: stepIndex,
          timestamp: Date.now(),
          role: "agent",
          content: "Generation stopped by user.",
          isBegin: false,
          isEnd: true,
        };
        this.addStep(stoppedStep);
        this.head = stoppedStepId;

        return {
          response: "",
          messages: [],
          usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
          stopped: true,
        };
      }

      stepIndex++;
      const errorStepId = this.generateStepId();
      const errorStep: ReActStep = {
        id: errorStepId,
        parentId: this.head,
        messageId,
        stepId: stepIndex,
        timestamp: Date.now(),
        role: "agent",
        content: `Error: ${errorMessage}`,
        isBegin: false,
        isEnd: true,
      };
      this.addStep(errorStep);
      this.head = errorStepId;

      return {
        response: "",
        messages: [],
        usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
        stopped: false,
        error: errorMessage,
      };
    } finally {
      this.abortController = null;
      this.currentMessageId = undefined;
      this.state = AgentStateEnum.AVAILABLE;
      void this.leaveRoom();
    }
  }

  private getFormattedResultsForDAG(): Map<string, string> {
    const result = new Map<string, string>();
    const visible = this.workflowResultState.getAllVisible();
    for (const [operatorId, entry] of visible) {
      result.set(operatorId, formatOperatorResult(operatorId, entry.operatorInfo));
    }
    return result;
  }

  stop(): void {
    this.state = AgentStateEnum.STOPPING;
    if (this.abortController) {
      this.abortController.abort();
    }
  }

  clearHistory(): void {
    this.reActStepsByMessageId.clear();
    this.stepsById.clear();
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

  private getOperatorIdsFromStep(step: ReActStep): { added: string[]; modified: string[] } {
    const added: string[] = [];
    const modified: string[] = [];

    if (!step.toolResults) {
      return { added, modified };
    }

    for (const result of step.toolResults) {
      if (result.isError || !result.output) continue;

      const toolCall = step.toolCalls?.find(tc => tc.toolCallId === result.toolCallId);
      const toolName = toolCall?.toolName || "";

      const outputStr = typeof result.output === "string" ? result.output : JSON.stringify(result.output);

      const addedMatch = outputStr.match(/Added operator ([a-zA-Z0-9_-]+)/);
      if (addedMatch && (toolName === "addOperator" || toolName.toLowerCase().includes("add"))) {
        added.push(addedMatch[1]);
        continue;
      }

      const modifiedMatch = outputStr.match(/Operator ([a-zA-Z0-9_-]+) modified/);
      if (modifiedMatch && (toolName === "modifyOperator" || toolName.toLowerCase().includes("modify"))) {
        modified.push(modifiedMatch[1]);
        continue;
      }

      try {
        const output = JSON.parse(outputStr);
        if (output.operatorId) {
          if (toolName === "addOperator" || toolName === "addCodeOperator") {
            added.push(output.operatorId);
          } else if (toolName === "modifyOperator" || toolName === "modifyCodeOperator") {
            modified.push(output.operatorId);
          }
        }
      } catch {}
    }

    return { added, modified };
  }

  public getReActStepsByOperatorIds(operatorIds: string[]): ReActStep[] {
    const allSteps = this.getReActSteps();
    if (!operatorIds || operatorIds.length === 0) {
      return allSteps;
    }

    const operatorIdSet = new Set(operatorIds);
    const relevantSteps: ReActStep[] = [];

    for (const step of allSteps) {
      const { added, modified } = this.getOperatorIdsFromStep(step);

      const affectsOperator = [...added, ...modified].some(id => operatorIdSet.has(id));

      if (affectsOperator) {
        relevantSteps.push(step);
      }
    }

    return relevantSteps;
  }

  destroy(): void {
    if (this.workflowChangeSubscription) {
      this.workflowChangeSubscription.unsubscribe();
      this.workflowChangeSubscription = null;
    }

    this.workflowState.destroy();

    this.clients.clear();

    this.reActStepsByMessageId.clear();
    this.stepsById.clear();
    this.currentMessageId = undefined;
  }
}
