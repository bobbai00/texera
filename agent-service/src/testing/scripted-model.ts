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

// A language model that does what a test tells it, step after step, and what it was asked with: for the tests in which
// an agent answers for real.

import { MockLanguageModelV4 } from "ai/test";

/** A tool call a scripted model writes. */
export interface Call {
  tool: string;
  input: unknown;
}
/** What a scripted model does in a step: call a tool, several at once, or say its last words. */
export type Scripted = Call | Call[] | string;
/** What a model answers a request with. */
export type Generated = Awaited<ReturnType<MockLanguageModelV4["doGenerate"]>>;
type FinishReason = Generated["finishReason"]["unified"];

/** What a model that does this in its step answers with. Its calls are named by the step's number. */
export function generated(step: number, does: Scripted, finishReason?: FinishReason): Generated {
  const calls = typeof does === "string" ? [] : [does].flat();
  return {
    content:
      typeof does === "string"
        ? [{ type: "text", text: does }]
        : calls.map(({ tool, input }, at) => ({
            type: "tool-call",
            toolCallId: calls.length > 1 ? `call-${step}-${at + 1}` : `call-${step}`,
            toolName: tool,
            input: JSON.stringify(input),
          })),
    finishReason: { unified: finishReason ?? (calls.length > 0 ? "tool-calls" : "stop"), raw: undefined },
    usage: {
      inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
      outputTokens: { total: 1, text: 1, reasoning: 0 },
    },
    warnings: [],
  };
}

/** A model whose every step is what this function gives for the step's number. */
export function modelOf(stepOf: (step: number) => Generated | Promise<Generated>): MockLanguageModelV4 {
  let step = 0;
  return new MockLanguageModelV4({ doGenerate: async () => stepOf(++step) });
}

/** A model that does this in its steps, one after another, and the last of it from then on. */
export const scripted = (...steps: Scripted[]): MockLanguageModelV4 =>
  modelOf(step => generated(step, steps[Math.min(step, steps.length) - 1]));

/** A message of a request to the model, reduced to what the tests compare: one of these, by who says it. */
export interface Said {
  user?: string;
  assistant?: (string | { call: string; input: unknown })[];
  /** Each tool's result, as the model reads it. */
  tool?: { result: string; output: string }[];
}

/**
 * What the model was asked with, in each of its requests, without the system prompt: each person's message, what the
 * agent said and called, and each tool's result.
 */
export function requestsTo(model: MockLanguageModelV4): Said[][] {
  return model.doGenerateCalls.map(({ prompt }) =>
    prompt.flatMap((message): Said[] => {
      switch (message.role) {
        case "system":
          return [];
        case "user":
          return [{ user: message.content.map(part => (part.type === "text" ? part.text : "")).join("") }];
        case "assistant":
          return [
            {
              assistant: message.content.map(part =>
                part.type === "tool-call"
                  ? { call: part.toolName, input: part.input }
                  : part.type === "text"
                    ? part.text
                    : part.type
              ),
            },
          ];
        case "tool":
          return [
            {
              tool: message.content.flatMap(part =>
                part.type === "tool-result"
                  ? [{ result: part.toolName, output: "value" in part.output ? String(part.output.value) : "" }]
                  : []
              ),
            },
          ];
      }
    })
  );
}

/** The system prompt the model was given, in each of its requests. */
export const promptsTo = (model: MockLanguageModelV4): string[] =>
  model.doGenerateCalls.map(({ prompt }) => String(prompt.find(({ role }) => role === "system")?.content));

/** The tools the model was given, by name, in each of its requests. */
export const toolsTo = (model: MockLanguageModelV4): string[][] =>
  model.doGenerateCalls.map(({ tools = [] }) => tools.map(({ name }) => name));
