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

// What a tool answers with: words for the model to read, which say so where the call failed, and beside them, where a
// chat shows more than words, what it draws from.

export function createErrorResult(error: string): string {
  return `[ERROR] ${error}`;
}

/** Whether a tool's result says that the call failed: its words, whatever it carries beside them, start so. */
export function isErrorResult(output: unknown): boolean {
  return (typeof output === "string" || isRichToolResult(output)) && toolResultText(output).startsWith("[ERROR]");
}

/**
 * A tool's result that a chat shows as more than text, such as the datasets a search found, drawn as cards: `text` is
 * what the model reads, and the rest is what the app draws from.
 */
export interface RichToolResult {
  text: string;
  [key: string]: unknown;
}

export function isRichToolResult(output: unknown): output is RichToolResult {
  return typeof output === "object" && output !== null && typeof (output as RichToolResult).text === "string";
}

/** What the model reads of a tool's result. */
export function toolResultText(output: unknown): string {
  if (typeof output === "string") return output;
  if (isRichToolResult(output)) return output.text;
  return output === undefined ? "" : JSON.stringify(output);
}

/**
 * How a tool whose result is more than text gives it to the model: its words alone (a tool's `toModelOutput`). What
 * the app draws from, such as the cards' data, is in the result the chat is told, and is not the model's to read.
 */
export function wordsForModel({ output }: { output: unknown }): { type: "text"; value: string } {
  return { type: "text", value: toolResultText(output) };
}
