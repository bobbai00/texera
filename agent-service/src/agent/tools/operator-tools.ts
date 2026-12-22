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

// How the agent learns what it can build with. The system prompt holds no operator catalog:
// `list_operator_types` names every operator type and what it does, and `get_operator_schema` gives
// the settings of the types the agent picks, several in one call, with the ports that reads go into.

import { tool } from "ai";
import { z } from "zod";
import type { WorkflowSystemMetadata } from "../util/workflow-system-metadata";
import { fileSetting, settingPort } from "../util/operation-ports";
import { writtenSettings } from "../util/operation-validation";
import { createErrorResult } from "./tools-utility";

export const TOOL_NAME_LIST_OPERATOR_TYPES = "list_operator_types";
export const TOOL_NAME_GET_OPERATOR_SCHEMA = "get_operator_schema";

/**
 * The most types one `get_operator_schema` call takes. Its result stays in the conversation and is
 * sent again with every later model call, so the largest one stays near the 18 schemas the system
 * prompt used to hold.
 */
export const MAX_OPERATOR_TYPES_PER_LOOKUP = 20;

export function createListOperatorTypesTool(metadataStore: WorkflowSystemMetadata) {
  return tool({
    description:
      "List every operator type, one per line, with what it does. Call it once, before you first choose " +
      "operator types in this conversation.",
    inputSchema: z.object({}),
    execute: async () => {
      const types = Object.entries(metadataStore.getAllOperatorTypes());
      if (types.length === 0) return createErrorResult("No operator types are loaded.");
      return types
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([type, description]) => `${type}: ${description.replace(/\s+/g, " ").trim()}`)
        .join("\n");
    },
  });
}

export function createGetOperatorSchemaTool(metadataStore: WorkflowSystemMetadata) {
  return tool({
    description:
      "Get the settings of one or more operator types: which are required, and each one's type, allowed values " +
      "and default; and the ports of an operation of the type that reads go into, each with what it reads. Call " +
      "it, once for all the types you need, before you write operations of types you have not used in this " +
      "conversation.",
    inputSchema: z.object({
      operatorTypes: z
        .array(z.string())
        .min(1)
        .max(
          MAX_OPERATOR_TYPES_PER_LOOKUP,
          `Ask for at most ${MAX_OPERATOR_TYPES_PER_LOOKUP} operator types in one call, then call again for the rest.`
        )
        .describe(
          `The operator types, as ${TOOL_NAME_LIST_OPERATOR_TYPES} names them, such as Aggregate. ` +
            `At most ${MAX_OPERATOR_TYPES_PER_LOOKUP}.`
        ),
    }),
    execute: async ({ operatorTypes }) => {
      const unknown = operatorTypes.filter(type => metadataStore.getSchema(type) === undefined);
      if (unknown.length > 0) {
        return createErrorResult(
          `No such operator types: ${unknown.join(", ")}. ${TOOL_NAME_LIST_OPERATOR_TYPES} names the types that exist.`
        );
      }
      const schemas = Object.fromEntries(
        operatorTypes.map(type => [
          type,
          {
            description: metadataStore.getDescription(type),
            ...writtenSettings(metadataStore, type),
            ports: portsOfType(metadataStore, type),
          },
        ])
      );
      return JSON.stringify(schemas);
    },
  });
}

/** The ports of an operator type that reads go into, each with what it reads. */
function portsOfType(metadataStore: WorkflowSystemMetadata, operatorType: string): Record<string, string> {
  const inputs = metadataStore.getAdditionalMetadata(operatorType)?.inputPorts ?? [];
  return Object.fromEntries([
    ...inputs.map((port, index) => [
      `input-${index}`,
      `reads results${port.displayName ? ` (${port.displayName})` : ""}${port.disallowMultiLinks ? ", one" : ""}`,
    ]),
    ...metadataStore
      .getReadSettings(operatorType)
      .map(key => [
        settingPort(key),
        key === fileSetting
          ? "reads the file it loads: a file of a dataset's or a model's version, by rid, vno and file"
          : "reads a whole version of a dataset, by rid and vno",
      ]),
  ]);
}
