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

// How the agent goes about its tools, whichever they are and wherever they come from. A tool that makes something of
// the person's or shares it is asked of them first, where they approve what the agent does (approvals.ts), and the
// calls of one step are executed in their order (call-order.ts).

import type { ToolSet } from "ai";
import { TOOL_NAME_EDIT_WORKFLOW, TOOL_NAME_EXECUTE_WORKFLOW } from "../../mcp/texera-mcp";
import { APPROVE_OR_DECLINE, type Approvals } from "../approvals";
import type { CallOrder } from "./call-order";
import {
  TOOL_NAME_CREATE_COMPUTING_UNIT,
  TOOL_NAME_LIST_COMPUTING_UNITS,
  TOOL_NAME_START_WORKFLOW,
  TOOL_NAME_USE_COMPUTING_UNIT,
} from "./conversation-tools";
import { TOOL_NAME_LOAD_SKILL } from "./loop-tools";
import { TOOL_NAME_DESCRIBE_RESOURCE, TOOL_NAME_LIST_RESOURCES, TOOL_NAME_READ_FILE } from "./resource-tools";
import { createErrorResult } from "./tools-utility";

/**
 * The agent's own tools that change nothing: lookups. Every other tool of its own is a change. A tool of an MCP server
 * is a lookup when its server says that it changes nothing.
 */
export const OWN_LOOKUPS: readonly string[] = [
  TOOL_NAME_LOAD_SKILL,
  TOOL_NAME_LIST_RESOURCES,
  TOOL_NAME_DESCRIBE_RESOURCE,
  TOOL_NAME_READ_FILE,
  TOOL_NAME_LIST_COMPUTING_UNITS,
];

/**
 * The changes that are not asked here. What the agent edits is a draft, an execution is approved where the workflow
 * is, and starting a workflow and choosing or making a computing unit ask in a way of their own (conversation-tools.ts).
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

/** The tool, which asks the person before it does anything, with its name and what it was given. */
function asking(name: string, each: ToolSet[string], approvals: Approvals): ToolSet[string] {
  return {
    ...each,
    execute: async (input, options) => {
      const details = givenTo(input);
      const picked = await approvals.ask(
        {
          question: `Go on with "${name.replaceAll("_", " ")}"?`,
          ...(details.length > 0 && { details }),
          options: APPROVE_OR_DECLINE,
        },
        options.abortSignal
      );
      return picked === 0 ? (each.execute?.(input, options) as unknown) : DECLINED;
    },
  };
}

/** The tool, each call of which is executed in its turn among those of its step. */
function inTurn(each: ToolSet[string], alone: boolean, order: CallOrder): ToolSet[string] {
  return {
    ...each,
    // The SDK tells a step's calls here one after another, in the order the model wrote them, before it executes any:
    // that is when each takes its place.
    onInputAvailable: ({ toolCallId }: { toolCallId: string }) => order.arrive(toolCallId, alone),
    execute: (input, options) =>
      order.run(options.toolCallId, alone, () => each.execute?.(input, options) as unknown, options.abortSignal),
  };
}

/**
 * The tools as the agent calls them: what makes or shares something is asked of the person first, and the calls of a
 * step are executed each in its turn. A tool that is not executed, as a question to the person, stays as it is.
 *
 * @param lookups the tools that change nothing, by name
 */
export function arranged(
  tools: ToolSet,
  { lookups, approvals, order }: { lookups: ReadonlySet<string>; approvals: Approvals; order: CallOrder }
): ToolSet {
  return Object.fromEntries(
    Object.entries(tools).map(([name, each]) => {
      if (!each.execute) return [name, each];
      const lookup = lookups.has(name);
      const asked = lookup || NOT_ASKED_HERE.has(name) ? each : asking(name, each, approvals);
      return [name, inTurn(asked, !lookup, order)];
    })
  );
}
