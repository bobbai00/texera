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

// The tools of an agent that talks with people in a chat: it asks them to choose where the choice is theirs, it
// starts the workflow of a chat that has none, and it finds, makes and chooses the computing unit the workflow is
// executed on. The question is the one tool the agent does not run: calling it ends the agent's answer, the chat
// shows the question with its choices, and what the person picks is their next message.

import { z } from "zod";
import { tool } from "ai";
import { createComputingUnit, listComputingUnits, unitChoices, type ComputingUnit } from "../../api/resource-api";
import { createErrorResult, type RichToolResult } from "./tools-utility";

export const TOOL_NAME_ASK_USER = "askUser";
export const TOOL_NAME_LIST_COMPUTING_UNITS = "listComputingUnits";
export const TOOL_NAME_USE_COMPUTING_UNIT = "useComputingUnit";
export const TOOL_NAME_CREATE_COMPUTING_UNIT = "createComputingUnit";
export const TOOL_NAME_START_WORKFLOW = "start_workflow";

/** The tools whose results are what the agent learned, which it reads whole again at each step of its answer. */
export const CONVERSATION_TOOL_NAMES = [
  TOOL_NAME_LIST_COMPUTING_UNITS,
  TOOL_NAME_USE_COMPUTING_UNIT,
  TOOL_NAME_CREATE_COMPUTING_UNIT,
  TOOL_NAME_START_WORKFLOW,
];

/** What the agent asks a person to choose between. */
export interface Question {
  question: string;
  options: { label: string; description?: string }[];
}

export interface ConversationToolContext {
  /** The token of the user the agent works for now. */
  token: () => string | undefined;
  /** The unit the agent executes on now, if one is chosen. */
  computingUnitId: () => number | undefined;
  /** Makes a unit the one the agent executes on from here on. */
  useComputingUnit: (computingUnitId: number) => void;
  /** The workflow the chat builds, once it has one. */
  workflow: () => { id: number; name: string } | undefined;
  /** Makes a new workflow of the user's, named so, which the chat builds from here on. */
  startWorkflow: (name: string) => Promise<{ id: number; name: string }>;
}

/** The sizes a person is offered for a unit of their own, where the deployment makes units of a size. */
const sizes = ["Small", "Medium", "Large"] as const;

function unitLine(unit: ComputingUnit, chosen: number | undefined): string {
  const limits = [unit.cpu && `${unit.cpu} CPU`, unit.memory && `${unit.memory} memory`].filter(Boolean).join(", ");
  return (
    `- ${unit.name} (id ${unit.id}): ${unit.status}` +
    (limits ? `, ${limits}` : "") +
    (unit.isOwner ? "" : ", shared with the user") +
    (unit.id === chosen ? " <- the one executions run on now" : "")
  );
}

export function createConversationTools(context: ConversationToolContext) {
  const tokenOr = (): string => {
    const token = context.token();
    if (!token) throw new Error("There is no user to ask as.");
    return token;
  };

  return {
    // No execute: a call ends the agent's answer, and the person's choice is their next message.
    [TOOL_NAME_ASK_USER]: tool({
      description:
        "Ask the person a question whose answer is theirs to give, with two to four choices to pick from, and stop: " +
        "what they pick is their next message. Use it when a choice changes what you build or where it runs, such " +
        "as which computing unit to execute on when there are several, or which of two readings of their request " +
        "they mean. Do not ask what you can find out yourself, and do not ask for permission to go on.",
      inputSchema: z.object({
        question: z.string().describe("The question, in one sentence"),
        options: z
          .array(
            z.object({
              label: z.string().describe("The choice, in a few words: it becomes the person's message"),
              description: z.string().optional().describe("What picking it means, in a few words"),
            })
          )
          .min(2)
          .max(4),
      }),
    }),

    [TOOL_NAME_START_WORKFLOW]: tool({
      description:
        "Start the workflow this chat builds: a new, empty workflow of the user's. Call it once, when the person asks " +
        "you to build something and the chat has no workflow yet, before your first operator. The person's page then " +
        "shows the workflow's canvas, where each operator appears as you add it.",
      inputSchema: z.object({
        name: z
          .string()
          .trim()
          .min(1)
          .max(100)
          .describe("A short name that says what the workflow does, such as 'High-risk new patients'"),
      }),
      execute: async ({ name }: { name: string }): Promise<RichToolResult | string> => {
        const building = context.workflow();
        if (building) {
          return createErrorResult(
            `This chat builds the workflow ${building.name} (id ${building.id}) already: add to it.`
          );
        }
        try {
          const started = await context.startWorkflow(name);
          return {
            text: `Started the workflow ${started.name} (id ${started.id}). It is empty: add its operators.`,
            workflow: started,
          };
        } catch (error) {
          return createErrorResult(error instanceof Error ? error.message : String(error));
        }
      },
    }),

    [TOOL_NAME_LIST_COMPUTING_UNITS]: tool({
      description:
        "List the computing units the user may execute on, with their status, and what a new one can be made with. " +
        "A workflow is executed on a unit that is Running.",
      inputSchema: z.object({}),
      execute: async (): Promise<RichToolResult | string> => {
        try {
          const token = tokenOr();
          const [units, choices] = await Promise.all([listComputingUnits(token), unitChoices(token)]);
          const chosen = context.computingUnitId();
          const lines =
            units.length === 0
              ? ["The user has no computing unit."]
              : [
                  `${units.length} computing unit${units.length === 1 ? "" : "s"}:`,
                  ...units.map(u => unitLine(u, chosen)),
                ];
          lines.push(
            choices.types.includes("kubernetes")
              ? `A new unit can be made in one of these sizes: ${sizes.join(", ")}.`
              : "A new unit can be made: it runs on this deployment's own engine, which every unit here shares."
          );
          return { text: lines.join("\n"), units };
        } catch (error) {
          return createErrorResult(error instanceof Error ? error.message : String(error));
        }
      },
    }),

    [TOOL_NAME_USE_COMPUTING_UNIT]: tool({
      description:
        "Choose the computing unit this chat's executions run on from here on, by its id. The unit must be Running.",
      inputSchema: z.object({
        computingUnitId: z.number().int().describe("The unit's id, as listComputingUnits gives it"),
      }),
      execute: async ({ computingUnitId }: { computingUnitId: number }): Promise<RichToolResult | string> => {
        try {
          const unit = (await listComputingUnits(tokenOr())).find(each => each.id === computingUnitId);
          if (!unit) return createErrorResult(`The user has no computing unit with id ${computingUnitId}.`);
          if (unit.status !== "Running") {
            return createErrorResult(`${unit.name} is ${unit.status}, not Running: nothing can be executed on it yet.`);
          }
          context.useComputingUnit(unit.id);
          return { text: `Executions now run on ${unit.name} (id ${unit.id}).`, unit };
        } catch (error) {
          return createErrorResult(error instanceof Error ? error.message : String(error));
        }
      },
    }),

    [TOOL_NAME_CREATE_COMPUTING_UNIT]: tool({
      description:
        "Make a computing unit for the user and choose it for this chat's executions. Give a size where " +
        "listComputingUnits says units come in sizes. Make one only when the user has none, or asked for a new one.",
      inputSchema: z.object({
        name: z.string().describe("A short name for the unit, such as 'Small unit'"),
        size: z.enum(sizes).optional().describe("Small, Medium or Large, where units come in sizes"),
      }),
      execute: async ({
        name,
        size,
      }: {
        name: string;
        size?: (typeof sizes)[number];
      }): Promise<RichToolResult | string> => {
        try {
          const token = tokenOr();
          const choices = await unitChoices(token);
          const cluster = choices.types.includes("kubernetes");
          // The sizes are the smallest, the middle and the largest of what the deployment offers.
          const pick = (options: string[]) =>
            options.length === 0
              ? undefined
              : options[
                  size === "Large" ? options.length - 1 : size === "Medium" ? Math.floor((options.length - 1) / 2) : 0
                ];
          const unit = await createComputingUnit(token, {
            name,
            type: cluster ? "kubernetes" : (choices.types.at(0) ?? "local"),
            ...(cluster && { cpu: pick(choices.cpu), memory: pick(choices.memory) }),
          });
          if (unit.status === "Running") context.useComputingUnit(unit.id);
          return {
            text:
              unit.status === "Running"
                ? `Made ${unit.name} (id ${unit.id}). It is Running, and executions now run on it.`
                : `Made ${unit.name} (id ${unit.id}). It is ${unit.status}: choose it with useComputingUnit once listComputingUnits says it is Running.`,
            unit,
          };
        } catch (error) {
          return createErrorResult(error instanceof Error ? error.message : String(error));
        }
      },
    }),
  };
}
