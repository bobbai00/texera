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

import { z } from "zod";

export const EnvSchema = z.object({
  PORT: z.coerce.number().default(3001),
  API_PREFIX: z.string().default("/api"),
  TEXERA_SERVICE_LOG_LEVEL: z
    .enum(["ERROR", "WARN", "INFO", "DEBUG"])
    .transform(v => v.toLowerCase() as "error" | "warn" | "info" | "debug")
    .default("INFO"),
  LOG_PRETTY: z.coerce.boolean().default(false),

  TEXERA_DASHBOARD_SERVICE_ENDPOINT: z.string().url().default("http://localhost:8080"),
  LLM_ENDPOINT: z.string().url().default("http://localhost:9096"),
  WORKFLOW_EXECUTION_SERVICE_ENDPOINT: z.string().url().default("http://localhost:8085"),

  // The gateway, through which the agent finds datasets, models and computing units as the user. By default the
  // one the models are reached through, as in single-node.
  TEXERA_GATEWAY_ENDPOINT: z.string().url().optional(),
  // The Texera MCP Server, whose tools are generated from the contract of the Texera API: the agent reads, changes and
  // executes a workflow with them, and shares what the user has, each called with the token of whoever it is answering.
  TEXERA_MCP_ENDPOINT: z.string().url().default("http://localhost:9099/mcp"),
  // The MCP servers whose tools the agent has besides those, such as one that searches the literature, as JSON:
  // {"<name>": {"url": "http://...", "headers": {...}}}. None unless the deployment names some.
  AGENT_MCP_SERVERS: z.string().optional(),
  // Whether a chat's agent works with external resources, as a repository on GitHub it adds and reads. Off for now:
  // the apps do not show external resources either.
  AGENT_EXTERNAL_RESOURCES: z
    .enum(["true", "false"])
    .default("false")
    .transform(value => value === "true"),
});

const parsed = EnvSchema.parse(process.env);

export const env = {
  ...parsed,
  TEXERA_GATEWAY_ENDPOINT: parsed.TEXERA_GATEWAY_ENDPOINT ?? new URL(parsed.LLM_ENDPOINT).origin,
};
