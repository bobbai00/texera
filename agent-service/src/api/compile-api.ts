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
import type { WorkflowContent } from "../types/workflow";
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

/**
 * What a compile says, as the compiling service answers: the columns of each result, by the result's id, null where
 * they are not known, and the error of each operation that has one, by the operation's id.
 */
export interface WorkflowCompilationResponse {
  resultSchemas: Record<string, PortSchema | null>;
  operatorErrors: Record<string, WorkflowFatalError>;
}

/** A workflow the compiling service refused to compile, as one that breaks a rule of its shape: its message says why. */
export class CompileRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CompileRefused";
  }
}

/**
 * Compiles the workflow for the columns of its results and the errors of its operations.
 *
 * @returns null where the service gave no answer
 * @throws CompileRefused where the service refused the workflow, as one that reads a version that does not exist
 */
export async function compileWorkflowAsync(
  workflow: WorkflowContent,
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

    if (response.status === 400) throw new CompileRefused(await refusalOf(response));
    if (!response.ok) {
      const errorText = await response.text();
      log.warn({ status: response.status, statusText: response.statusText, body: errorText }, "compilation failed");
      return null;
    }

    const answer = (await response.json()) as Partial<WorkflowCompilationResponse>;
    return { resultSchemas: answer.resultSchemas ?? {}, operatorErrors: answer.operatorErrors ?? {} };
  } catch (error) {
    if (error instanceof CompileRefused) throw error;
    // A run stopped or deleted mid-compile aborts the request; that is not a compile failure.
    if (signal?.aborted) return null;
    log.warn({ err: error }, "compile workflow API error");
    return null;
  }
}

/** What the service said when it refused a workflow: the message of its `{code, message}`, or else its body. */
async function refusalOf(response: Response): Promise<string> {
  const text = await response.text();
  try {
    const { message } = JSON.parse(text) as { message?: unknown };
    if (typeof message === "string" && message) return message;
  } catch {
    // Not JSON: the body says it.
  }
  return text || "The workflow was refused.";
}
