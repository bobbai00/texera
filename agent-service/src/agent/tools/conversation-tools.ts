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

// The tools of an agent in a chat, besides those of the workflow and of the person's datasets and models: it starts the
// workflow of a chat that has none, and it finds, makes and chooses the computing unit the workflow is executed on.
// The question it may ask the person is a tool of the loop's own (loop-tools.ts).

import { z } from "zod";
import { tool } from "ai";
import { createComputingUnit, listComputingUnits, unitChoices, type ComputingUnit } from "../../api/resource-api";
import type { Asked } from "../approvals";
import { createErrorResult, wordsForModel, type RichToolResult } from "./tools-utility";

export const TOOL_NAME_LIST_COMPUTING_UNITS = "list_computing_units";
export const TOOL_NAME_USE_COMPUTING_UNIT = "use_computing_unit";
export const TOOL_NAME_CREATE_COMPUTING_UNIT = "create_computing_unit";
export const TOOL_NAME_START_WORKFLOW = "start_workflow";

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
  /**
   * Asks the person before something is made or chosen for them, where they approve what the agent does, and
   * answers with the place of the option they pick. Where nothing is asked, as without it, the first option stands:
   * what the agent would do. What to ask is made only when it is asked.
   */
  ask?: (asked: () => Promise<Asked>) => Promise<number>;
  /** Whether the person is asked now: they approve what the agent does, as in manual mode. */
  asks?: () => boolean;
}

/** Where a chat executes, as the person has their say in it. */
export interface UnitChoice {
  /**
   * Executes where the person settled on, after being shown what the agent proposed: on a unit that is there, or on
   * a new one. The answer says so when it is not what the agent proposed.
   */
  executeOn: (token: string, proposed: Place) => Promise<RichToolResult>;
  /**
   * Where the person approves what the agent does, has them say where the chat executes before the agent builds
   * anything, while no unit is chosen: they are shown a Running unit of theirs as recommended, else a new Small
   * unit, beside the others. Asked once: after that the agent chooses, and they approve its choice.
   *
   * @returns where executions go from here on, in words, if the person was asked
   */
  first: () => Promise<string | undefined>;
}

/** The sizes a person is offered for a unit of their own, where the deployment makes units of a size. */
const sizes = ["Small", "Medium", "Large"] as const;
type Size = (typeof sizes)[number];

/** Where to execute, as the agent proposes it or the person picks it: a unit that is there, or a new one of a size. */
type Place = { unit: ComputingUnit } | { size: Size | undefined; name: string };

/** The CPU and memory of a unit, in words, as far as they are known. */
const limitsOf = (cpu?: string, memory?: string) =>
  [cpu && `${cpu} CPU`, memory && `${memory} memory`].filter(Boolean).join(", ");

/** The sizes are the smallest, the middle and the largest of what the deployment offers. */
const ofSize = (options: string[], size: Size | undefined): string | undefined =>
  options.length === 0
    ? undefined
    : options[size === "Large" ? options.length - 1 : size === "Medium" ? Math.floor((options.length - 1) / 2) : 0];

function unitLine(unit: ComputingUnit, chosen: number | undefined): string {
  const limits = limitsOf(unit.cpu, unit.memory);
  return (
    `- ${unit.name} (id ${unit.id}): ${unit.status}` +
    (limits ? `, ${limits}` : "") +
    (unit.isOwner ? "" : ", shared with the user") +
    (unit.id === chosen ? " <- the one executions run on now" : "")
  );
}

/** The token of the user the agent works for now. */
function tokenOf(context: ConversationToolContext): string {
  const token = context.token();
  if (!token) throw new Error("There is no user to ask as.");
  return token;
}

/** Where a chat executes: what the agent proposes, and what the person picks where they are asked. */
export function createUnitChoice(context: ConversationToolContext): UnitChoice {
  /** The units the person settled on in this chat, by id. */
  const settled = new Set<number>();

  /**
   * Where the chat executes, once the person had their say: they are shown the place the agent proposes beside
   * their other Running units and, where units come in sizes, a new unit of each size, and pick one. Where nothing
   * is asked, the agent's proposal stands.
   */
  const settle = async (token: string, proposed: Place): Promise<Place> => {
    // A unit the person settled on before is theirs still: as one that was Pending when they picked it.
    const before =
      "unit" in proposed && (settled.has(proposed.unit.id) || context.computingUnitId() === proposed.unit.id);
    if (!context.ask || before) return proposed;
    let places: Place[] = [proposed];
    const picked = await context.ask(async () => {
      const [units, choices] = await Promise.all([listComputingUnits(token), unitChoices(token)]);
      const cluster = choices.types.includes("kubernetes");
      const proposedUnit = "unit" in proposed ? proposed.unit.id : undefined;
      const proposedSize = "unit" in proposed ? undefined : (proposed.size ?? "Small");
      const limitsAt = (size: Size) => limitsOf(ofSize(choices.cpu, size), ofSize(choices.memory, size));
      // A size is offered where it is more than a smaller one, and other than the one proposed: a deployment that
      // makes units of one size offers one new unit.
      const offered = sizes.filter(
        (size, at) =>
          !sizes.slice(0, at).some(smaller => limitsAt(smaller) === limitsAt(size)) &&
          (proposedSize === undefined || limitsAt(size) !== limitsAt(proposedSize))
      );
      places = [
        proposed,
        ...units.filter(unit => unit.status === "Running" && unit.id !== proposedUnit).map(unit => ({ unit })),
        ...(cluster ? offered.map(size => ({ size, name: `${size} unit` })) : []),
      ];
      const option = (place: Place) =>
        "unit" in place
          ? { label: place.unit.name, description: limitsOf(place.unit.cpu, place.unit.memory) || "Running" }
          : {
              label: cluster ? `A new ${place.size ?? "Small"} unit` : "A new unit",
              description: cluster
                ? limitsOf(ofSize(choices.cpu, place.size), ofSize(choices.memory, place.size))
                : "On this deployment's own engine",
            };
      return {
        question: "Where should the workflow be executed?",
        options: places.map((place, at) => {
          const { label, description } = option(place);
          return { label, description: at === 0 ? `Recommended. ${description}` : description };
        }),
      };
    });
    return places[picked] ?? proposed;
  };

  /** Makes a unit for the user, of a size where units come in sizes, and chooses it once it is Running. */
  const make = async (token: string, name: string, size: Size | undefined): Promise<RichToolResult> => {
    const choices = await unitChoices(token);
    const cluster = choices.types.includes("kubernetes");
    const unit = await createComputingUnit(token, {
      name,
      type: cluster ? "kubernetes" : (choices.types.at(0) ?? "local"),
      ...(cluster && { cpu: ofSize(choices.cpu, size), memory: ofSize(choices.memory, size) }),
    });
    settled.add(unit.id);
    if (unit.status === "Running") context.useComputingUnit(unit.id);
    return {
      text:
        unit.status === "Running"
          ? `Made ${unit.name} (id ${unit.id}). It is Running, and executions now run on it.`
          : `Made ${unit.name} (id ${unit.id}). It is ${unit.status}: choose it with ${TOOL_NAME_USE_COMPUTING_UNIT} once ${TOOL_NAME_LIST_COMPUTING_UNITS} says it is Running.`,
      unit,
    };
  };

  const executeOn = async (token: string, proposed: Place): Promise<RichToolResult> => {
    const place = await settle(token, proposed);
    let done: RichToolResult;
    if ("unit" in place) {
      settled.add(place.unit.id);
      context.useComputingUnit(place.unit.id);
      done = { text: `Executions now run on ${place.unit.name} (id ${place.unit.id}).`, unit: place.unit };
    } else {
      done = await make(token, place.name, place.size);
    }
    return place === proposed ? done : { ...done, text: `The person picked another place to execute. ${done.text}` };
  };

  let asked = false;
  const first = async (): Promise<string | undefined> => {
    if (asked || !context.asks?.() || context.computingUnitId() !== undefined) return undefined;
    asked = true;
    const token = tokenOf(context);
    const running = (await listComputingUnits(token)).filter(unit => unit.status === "Running");
    const unit = running.find(each => each.isOwner) ?? running.at(0);
    return (await executeOn(token, unit ? { unit } : { size: "Small", name: "Small unit" })).text;
  };

  return { executeOn, first };
}

/**
 * @param units where the chat executes, which the agent shares with whatever else has the person say where
 */
export function createConversationTools(context: ConversationToolContext, units = createUnitChoice(context)) {
  const tokenOr = () => tokenOf(context);
  const { executeOn } = units;

  return {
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
      toModelOutput: wordsForModel,
      execute: async ({ name }: { name: string }): Promise<RichToolResult | string> => {
        const building = context.workflow();
        if (building) {
          return createErrorResult(
            `This chat builds the workflow ${building.name} (id ${building.id}) already: add to it.`
          );
        }
        try {
          // Where the person approves what the agent does, they say where the chat executes before it builds.
          const place = await units.first();
          const asked = async () => ({
            question: `Start a new workflow named "${name}"?`,
            options: [{ label: "Approve" }, { label: "Decline" }],
          });
          if (context.ask && (await context.ask(asked)) !== 0) {
            return createErrorResult(
              "No workflow was started: the person declined it. Ask them what they would like instead."
            );
          }
          const started = await context.startWorkflow(name);
          return {
            text:
              `Started the workflow ${started.name} (id ${started.id}). It is empty: add its operations.` +
              (place ? ` ${place}` : ""),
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
      toModelOutput: wordsForModel,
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
        "Choose the computing unit this chat's executions run on from here on, by its id. The unit must be Running. " +
        "The person may be shown your choice beside their other units and pick another: the answer says where " +
        "executions run.",
      inputSchema: z.object({
        computingUnitId: z.number().int().describe(`The unit's id, as ${TOOL_NAME_LIST_COMPUTING_UNITS} gives it`),
      }),
      toModelOutput: wordsForModel,
      execute: async ({ computingUnitId }: { computingUnitId: number }): Promise<RichToolResult | string> => {
        try {
          const unit = (await listComputingUnits(tokenOr())).find(each => each.id === computingUnitId);
          if (!unit) return createErrorResult(`The user has no computing unit with id ${computingUnitId}.`);
          if (unit.status !== "Running") {
            return createErrorResult(`${unit.name} is ${unit.status}, not Running: nothing can be executed on it yet.`);
          }
          return await executeOn(tokenOr(), { unit });
        } catch (error) {
          return createErrorResult(error instanceof Error ? error.message : String(error));
        }
      },
    }),

    [TOOL_NAME_CREATE_COMPUTING_UNIT]: tool({
      description:
        "Make a computing unit for the user and choose it for this chat's executions. Give a size where " +
        `${TOOL_NAME_LIST_COMPUTING_UNITS} says units come in sizes. Make one only when the user has none, or asked ` +
        "for a new one. The person may be shown your choice and pick another: the answer says where executions run.",
      inputSchema: z.object({
        name: z.string().describe("A short name for the unit, such as 'Small unit'"),
        size: z.enum(sizes).optional().describe("Small, Medium or Large, where units come in sizes"),
      }),
      toModelOutput: wordsForModel,
      execute: async ({ name, size }: { name: string; size?: Size }): Promise<RichToolResult | string> => {
        try {
          return await executeOn(tokenOr(), { size, name });
        } catch (error) {
          return createErrorResult(error instanceof Error ? error.message : String(error));
        }
      },
    }),
  };
}
