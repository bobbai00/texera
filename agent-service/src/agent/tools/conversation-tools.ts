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

// The tools of the agent that the chat is about, besides those that look up the person's datasets and models: it starts
// the workflow of a chat that has none, and it finds, makes and chooses the computing unit the workflow is executed on.
// The agent names the unit when it executes the workflow: nothing here keeps which one was chosen, the conversation
// does. The question it may ask the person is a tool of the loop's own (loop-tools.ts).

import { z } from "zod";
import { tool } from "ai";
import { createComputingUnit, listComputingUnits, unitChoices, type ComputingUnit } from "../../api/resource-api";
import { TOOL_NAME_EXECUTE_WORKFLOW } from "../../mcp/texera-mcp";
import { APPROVE_OR_DECLINE, type Asked } from "../approvals";
import { createErrorResult, wordsForModel, type RichToolResult } from "./tools-utility";

export const TOOL_NAME_LIST_COMPUTING_UNITS = "list_computing_units";
export const TOOL_NAME_USE_COMPUTING_UNIT = "use_computing_unit";
export const TOOL_NAME_CREATE_COMPUTING_UNIT = "create_computing_unit";
export const TOOL_NAME_START_WORKFLOW = "start_workflow";

export interface ConversationToolContext {
  /** The token of the user the agent works for now. */
  token: () => string;
  /** The workflow the chat builds, once it has one. */
  workflow: () => { id: number; name?: string } | undefined;
  /** Makes a new workflow of the user's, named so, which the chat builds from here on. */
  startWorkflow: (name: string) => Promise<{ id: number; name: string }>;
  /**
   * Asks the person before something is made or chosen for them, where they approve what the agent does, and
   * answers with the place of the option they pick. Where nothing is asked, the first option stands: what the agent
   * would do. What to ask is made only when it is asked.
   */
  ask: (asked: () => Promise<Asked>) => Promise<number>;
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

/** A unit as the agent names it to the API, and the person sees it. */
const named = ({ name, id }: ComputingUnit): string => `${name} (rid ${id})`;

/** What the agent is told of the unit it is to execute on. */
const executeOnIt = (unit: ComputingUnit): string =>
  `Execute on ${named(unit)}: give that rid to ${TOOL_NAME_EXECUTE_WORKFLOW} as its computingUnit.`;

function unitLine(unit: ComputingUnit): string {
  const limits = limitsOf(unit.cpu, unit.memory);
  return (
    `- ${named(unit)}: ${unit.status}` + (limits ? `, ${limits}` : "") + (unit.isOwner ? "" : ", shared with the user")
  );
}

/**
 * Where a chat executes: on a unit that is there, or on a new one, as the agent proposes it and, where they approve
 * what the agent does, the person settles it.
 *
 * @returns the unit the agent is to execute on, in words that say so where it is not the one the agent proposed
 */
function createUnitChoice({ ask }: ConversationToolContext) {
  /** The units settled on in this chat, by id: the person is not asked about one of them again. */
  const settled = new Set<number>();

  /**
   * Where the chat executes, once the person had their say: they are shown the place the agent proposes beside
   * their other Running units and, where units come in sizes, a new unit of each size, and pick one. Where nothing
   * is asked, the agent's proposal stands.
   */
  const settle = async (token: string, proposed: Place): Promise<Place> => {
    if ("unit" in proposed && settled.has(proposed.unit.id)) return proposed;
    let places: Place[] = [proposed];
    const picked = await ask(async () => {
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

  /** Makes a unit for the user, of a size where units come in sizes. */
  const make = async (token: string, name: string, size: Size | undefined): Promise<RichToolResult> => {
    const choices = await unitChoices(token);
    const cluster = choices.types.includes("kubernetes");
    const unit = await createComputingUnit(token, {
      name,
      type: cluster ? "kubernetes" : (choices.types.at(0) ?? "local"),
      ...(cluster && { cpu: ofSize(choices.cpu, size), memory: ofSize(choices.memory, size) }),
    });
    settled.add(unit.id);
    const text =
      unit.status === "Running"
        ? `Made ${named(unit)}. It is Running. ${executeOnIt(unit)}`
        : `Made ${named(unit)}. It is ${unit.status}: execute on it, by its rid, once ${TOOL_NAME_LIST_COMPUTING_UNITS} says it is Running.`;
    return { text, unit };
  };

  return async (token: string, proposed: Place): Promise<RichToolResult> => {
    const place = await settle(token, proposed);
    let done: RichToolResult;
    if ("unit" in place) {
      settled.add(place.unit.id);
      done = { text: executeOnIt(place.unit), unit: place.unit };
    } else {
      done = await make(token, place.name, place.size);
    }
    return place === proposed ? done : { ...done, text: `The person picked another place to execute. ${done.text}` };
  };
}

const failure = (error: unknown): string => createErrorResult(error instanceof Error ? error.message : String(error));

/** The tool that starts the workflow of a chat that has none. */
const startWorkflowTool = ({ workflow, startWorkflow, ask }: ConversationToolContext) =>
  tool({
    description:
      "Start the workflow this chat builds: a new, empty workflow of the user's. Call it once, when the person asks " +
      "you to build something and the chat has no workflow yet, before your first operation. The person's page then " +
      "shows the workflow's canvas, where each operation appears as you write it.",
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
      const building = workflow();
      if (building) {
        const called = building.name === undefined ? "a workflow" : `the workflow ${building.name}`;
        return createErrorResult(`This chat builds ${called} (rid ${building.id}) already: add to it.`);
      }
      try {
        const asked = async () => ({
          question: `Start a new workflow named "${name}"?`,
          options: APPROVE_OR_DECLINE,
        });
        if ((await ask(asked)) !== 0) {
          return createErrorResult(
            "No workflow was started: the person declined it. Ask them what they would like instead."
          );
        }
        const started = await startWorkflow(name);
        return {
          text: `Started the workflow ${started.name} (rid ${started.id}). It is empty: add its operations.`,
          workflow: started,
        };
      } catch (error) {
        return failure(error);
      }
    },
  });

export function createConversationTools(context: ConversationToolContext) {
  const { token } = context;
  const executeOn = createUnitChoice(context);

  return {
    // A chat that builds a workflow already is offered none to start: a model that has the tool calls it there too.
    ...(context.workflow() === undefined && { [TOOL_NAME_START_WORKFLOW]: startWorkflowTool(context) }),

    [TOOL_NAME_LIST_COMPUTING_UNITS]: tool({
      description:
        "List the computing units the user may execute on, with their status, and what a new one can be made with. " +
        "A workflow is executed on a unit that is Running.",
      inputSchema: z.object({}),
      toModelOutput: wordsForModel,
      execute: async (): Promise<RichToolResult | string> => {
        try {
          const [units, choices] = await Promise.all([listComputingUnits(token()), unitChoices(token())]);
          const lines =
            units.length === 0
              ? ["The user has no computing unit."]
              : [`${units.length} computing unit${units.length === 1 ? "" : "s"}:`, ...units.map(unitLine)];
          lines.push(
            choices.types.includes("kubernetes")
              ? `A new unit can be made in one of these sizes: ${sizes.join(", ")}.`
              : "A new unit can be made: it runs on this deployment's own engine, which every unit here shares."
          );
          return { text: lines.join("\n"), units };
        } catch (error) {
          return failure(error);
        }
      },
    }),

    [TOOL_NAME_USE_COMPUTING_UNIT]: tool({
      description:
        "Choose the computing unit this chat's workflow is executed on, by its rid, before you execute it for the " +
        "first time. The unit must be Running. The person may be shown your choice beside their other units and pick " +
        "another: the answer says which one to execute on.",
      inputSchema: z.object({
        computingUnit: z.number().int().describe(`The unit's rid, as ${TOOL_NAME_LIST_COMPUTING_UNITS} gives it`),
      }),
      toModelOutput: wordsForModel,
      execute: async ({ computingUnit }: { computingUnit: number }): Promise<RichToolResult | string> => {
        try {
          const unit = (await listComputingUnits(token())).find(each => each.id === computingUnit);
          if (!unit) return createErrorResult(`The user has no computing unit with rid ${computingUnit}.`);
          if (unit.status !== "Running") {
            return createErrorResult(`${unit.name} is ${unit.status}, not Running: nothing can be executed on it yet.`);
          }
          return await executeOn(token(), { unit });
        } catch (error) {
          return failure(error);
        }
      },
    }),

    [TOOL_NAME_CREATE_COMPUTING_UNIT]: tool({
      description:
        "Make a computing unit for the user, to execute this chat's workflow on. Give a size where " +
        `${TOOL_NAME_LIST_COMPUTING_UNITS} says units come in sizes. Make one only when the user has none, or asked ` +
        "for a new one. The person may be shown your choice and pick another: the answer says which one to execute on.",
      inputSchema: z.object({
        name: z.string().describe("A short name for the unit, such as 'Small unit'"),
        size: z.enum(sizes).optional().describe("Small, Medium or Large, where units come in sizes"),
      }),
      toModelOutput: wordsForModel,
      execute: async ({ name, size }: { name: string; size?: Size }): Promise<RichToolResult | string> => {
        try {
          return await executeOn(token(), { size, name });
        } catch (error) {
          return failure(error);
        }
      },
    }),
  };
}
