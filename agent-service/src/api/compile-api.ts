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

import { getBackendConfig } from "./backend-api";
import { createAuthHeaders } from "./auth-api";
import type { OperatorPortSchemaMap } from "../types/workflow";
import type { WorkflowContent as SentWorkflow } from "./v1/gen";
import type { WorkflowFatalError } from "../types/execution";
import { createLogger } from "../logger";

// WorkflowFatalError is defined in types/execution.ts (shared by compile and
// execution errors); re-exported here for existing importers of this module.
export type { WorkflowFatalError };

const log = createLogger("CompileAPI");

export interface SchemaAttribute {
  attributeName: string;
  attributeType: "string" | "integer" | "double" | "boolean" | "long" | "timestamp" | "binary";
}

export type PortSchema = ReadonlyArray<SchemaAttribute>;

/** What a compile says: the columns each operator puts out, by port ("0_false"), and the errors by operator. */
export interface WorkflowCompilationResponse {
  operatorOutputSchemas: Record<string, OperatorPortSchemaMap>;
  operatorErrors: Record<string, WorkflowFatalError>;
}

/** The compiling service's answer: the columns of each result by its id, null where unknown. */
interface CompilationAnswer {
  resultSchemas?: Record<string, PortSchema | null>;
  operatorErrors?: Record<string, WorkflowFatalError>;
}

/**
 * The columns each operator of `workflow` puts out, on the port that makes each of its results, as the agent's tools
 * read them.
 */
function outputSchemasOf(answer: CompilationAnswer, workflow: SentWorkflow): Record<string, OperatorPortSchemaMap> {
  const schemas: Record<string, OperatorPortSchemaMap> = {};
  for (const result of workflow.results) {
    if (!(result.id in (answer.resultSchemas ?? {}))) continue;
    const place = /^output-(\d+)$/.exec(result.port)?.[1] ?? "0";
    schemas[result.operation] = {
      ...schemas[result.operation],
      [`${place}_false`]: answer.resultSchemas?.[result.id] ?? undefined,
    };
  }
  return schemas;
}

export async function compileWorkflowAsync(
  workflow: SentWorkflow,
  token?: string,
  signal?: AbortSignal
): Promise<WorkflowCompilationResponse | null> {
  const config = getBackendConfig();
  const url = `${config.compileEndpoint}/api/compile`;

  try {
    const response = await fetch(url, {
      method: "POST",
      headers: token ? createAuthHeaders(token) : { "Content-Type": "application/json" },
      body: JSON.stringify(workflow),
      signal,
    });

    if (!response.ok) {
      const errorText = await response.text();
      log.warn({ status: response.status, statusText: response.statusText, body: errorText }, "compilation failed");
      return null;
    }

    const answer = (await response.json()) as CompilationAnswer;
    return { operatorOutputSchemas: outputSchemasOf(answer, workflow), operatorErrors: answer.operatorErrors ?? {} };
  } catch (error) {
    // A run stopped or deleted mid-compile aborts the request; that is not a compile failure.
    if (signal?.aborted) return null;
    log.warn({ err: error }, "compile workflow API error");
    return null;
  }
}
