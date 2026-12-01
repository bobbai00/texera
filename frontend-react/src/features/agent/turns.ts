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

// A chat as it is read: turn by turn, each a person's message with the agent's answer to it. An answer is told as
// steps, each with what the agent said and the tools it called; here they become what the chat draws: what the agent
// did, in a line each, the datasets and models it found and the external resources it added, as cards, the question
// it asked, with its choices, and its answer in words.

import {
  addExternalTool,
  askTool,
  type ChatStep,
  keepTool,
  listTool,
  type ResourceReference,
  type ToolCall,
  type ToolResult,
} from "./protocol";

/** One thing the agent did while it answered, as a line says it. */
export interface Activity {
  id: string;
  /** What it did, in a few words, such as "Added CSV File Scan". */
  label: string;
  /** What it did it to, where a few words do not say: a file's name, what was searched for. */
  detail?: string;
  /** How it went: under way until the tool answered, then done or failed. */
  state: "running" | "done" | "failed";
  /** What the tool said when it failed. */
  problem?: string;
}

/** An external resource the agent added, as its card says it, with the page it links to by its id. */
export interface AddedResource {
  id: number;
  name: string;
  description?: string;
  /** Its address, as a person opens it: https://github.com/<owner>/<repository>. */
  url: string;
  /** The commit Texera refers to it at. */
  revision: string;
}

/** What the agent asks the person to choose between. */
export interface Question {
  question: string;
  options: { label: string; description?: string }[];
}

/** A person's message with the agent's answer to it. */
export interface Turn {
  id: string;
  /** The person's message. None for an answer whose message is not told, which the service never does. */
  message?: ChatStep;
  /** What the agent did, first to last. */
  activities: Activity[];
  /** The datasets and models to show as cards: those the agent found and names in its answer, or all it found. */
  cards: ResourceReference[];
  /** The external resources the agent added, each once, as cards that open their pages. */
  added: AddedResource[];
  /** The question the answer ends on, if it ends on one. */
  question?: Question;
  /** What the agent said along the way, before its last step. */
  thoughts: string[];
  /** The agent's answer in words: what its last step said. Empty while it works, and for an answer that only asks. */
  answer: string;
  /** Whether the answer is over. */
  done: boolean;
}

/** The most cards one answer shows: a search may find every dataset there is. */
const mostCards = 12;
/** The tools whose results the chat shows as cards: what a search found, and a dataset that was kept. */
const cardTools = new Set([listTool, keepTool]);

/** The turns of a chat, first to last. */
export function turnsOf(steps: ChatStep[]): Turn[] {
  const byMessage = new Map<string, ChatStep[]>();
  for (const step of steps) {
    const of = byMessage.get(step.messageId);
    if (of) of.push(step);
    else byMessage.set(step.messageId, [step]);
  }
  return [...byMessage].map(([id, of]) => turnOf(id, of));
}

function turnOf(id: string, steps: ChatStep[]): Turn {
  const message = steps.find(step => step.role === "user");
  const answering = steps.filter(step => step.role === "agent");
  const last = answering.at(-1);
  const done = last?.isEnd === true;
  const calls = answering.flatMap(step =>
    (step.toolCalls ?? []).map(call => ({
      call,
      result: step.toolResults?.find(result => result.toolCallId === call.toolCallId),
    }))
  );
  const asked = calls.findLast(({ call }) => call.toolName === askTool);
  // What the last step says is the answer once the answer is over; until then it is one more thing said on the way.
  const answer = done ? (last.content ?? "").trim() : "";
  const said = answering.map(step => step.content.trim()).filter(Boolean);
  return {
    id,
    ...(message && { message }),
    activities: calls
      .filter(({ call }) => call.toolName !== askTool)
      .map(({ call, result }) => activityOf(call, result, done)),
    cards: cardsOf(calls, answer),
    added: addedOf(calls),
    ...(asked && isQuestion(asked.call.input) && { question: asked.call.input }),
    thoughts: done && answer ? said.slice(0, -1) : said,
    answer,
    done,
  };
}

function isQuestion(input: unknown): input is Question {
  const { question, options } = (input ?? {}) as Partial<Question>;
  return (
    typeof question === "string" && Array.isArray(options) && options.every(each => typeof each?.label === "string")
  );
}

/** The words a tool's result gives the model, whether it is text or text with more. */
function textOf(output: unknown): string {
  if (typeof output === "string") return output;
  const text = (output as { text?: unknown } | null)?.text;
  return typeof text === "string" ? text : "";
}

function cardsOf(calls: { call: ToolCall; result?: ToolResult }[], answer: string): ReferenceList {
  const found = new Map<string, ResourceReference>();
  for (const { call, result } of calls) {
    if (!cardTools.has(call.toolName) || result?.isError) continue;
    const { resources } = (result?.output ?? {}) as { resources?: ResourceReference[] };
    for (const resource of Array.isArray(resources) ? resources : []) {
      found.set(`${resource.kind}/${resource.id}`, resource);
    }
  }
  const all = [...found.values()];
  // The ones the answer names are the ones it is about; an answer that names none is about all it found.
  const named = all.filter(resource => answer.includes(resource.name));
  return (named.length > 0 ? named : all).slice(0, mostCards);
}

type ReferenceList = ResourceReference[];

/** The external resources the agent added in an answer, each once, in the order it added them. */
function addedOf(calls: { call: ToolCall; result?: ToolResult }[]): AddedResource[] {
  const added = new Map<number, AddedResource>();
  for (const { call, result } of calls) {
    if (call.toolName !== addExternalTool || !result || result.isError) continue;
    const resource = addedIn(result.output);
    if (resource && !added.has(resource.id)) added.set(resource.id, resource);
  }
  return [...added.values()];
}

/**
 * The external resource a result of add_external_resource gives: the catalog's answer, which the Texera MCP Server
 * gives as its text, as JSON, or the same with what the app draws from, as the agent's own tools give it. Nothing, of
 * a result that holds no whole resource.
 */
function addedIn(output: unknown): AddedResource | undefined {
  const given = typeof output === "string" ? jsonOf(output) : output;
  if (typeof given !== "object" || given === null) return undefined;
  const { resource, text } = given as { resource?: unknown; text?: unknown };
  const answer = (typeof resource === "object" && resource) || (typeof text === "string" ? jsonOf(text) : given);
  const { rid, name, description, url, revision } = (answer ?? {}) as Record<string, unknown>;
  if (!Number.isInteger(rid) || typeof name !== "string" || typeof url !== "string" || typeof revision !== "string") {
    return undefined;
  }
  return {
    id: rid as number,
    name,
    ...(typeof description === "string" && description && { description }),
    url,
    revision,
  };
}

/** What text says as JSON, or nothing for text that is not JSON. */
function jsonOf(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

/** What a tool was given, as a word: a name or an id. Nothing for what is neither text nor a number. */
const word = (value: unknown) => (typeof value === "string" || typeof value === "number" ? String(value) : "");

/** The last part of a path, which is a file's name. */
const fileOf = (path: unknown) => (typeof path === "string" ? (path.split("/").filter(Boolean).at(-1) ?? path) : "");

/** The names a tool was given, in a list: the operator types it asked about. */
const namesOf = (value: unknown) => (Array.isArray(value) ? value.map(word).filter(Boolean).join(", ") : word(value));

/** What each tool's call is called in the chat, and what it was done to. */
const labels: Record<string, (input: Record<string, unknown>) => { label: string; detail?: string }> = {
  list_resources: input => ({
    label: `Looked for ${input.kind === "model" ? "models" : "datasets"}`,
    ...(typeof input.query === "string" && input.query && { detail: input.query }),
  }),
  describe_resource: input => ({ label: `Read about the ${word(input.kind)}`, detail: word(input.name) }),
  read_file: input => ({ label: "Read a file", detail: fileOf(input.path) }),
  keep_as_dataset: input => ({ label: "Kept a dataset", detail: word(input.newName) }),
  start_workflow: input => ({ label: "Started a workflow", detail: word(input.name) }),
  get_workflow: () => ({ label: "Read the workflow" }),
  list_operator_types: () => ({ label: "Looked up the operator types" }),
  get_operator_schema: input => ({ label: "Read about operator types", detail: namesOf(input.operatorTypes) }),
  add_operator: input => ({ label: "Added an operator", detail: summaryOf(input) }),
  modify_operator: input => ({ label: "Changed an operator", detail: summaryOf(input) }),
  delete_operator: input => ({ label: "Removed an operator", detail: word(input.operatorId) }),
  execute_operator: input => ({ label: "Executed the workflow", detail: `up to ${word(input.operatorId)}` }),
  get_operator_result: input => ({ label: "Read a result", detail: `of ${word(input.operatorId)}` }),
  list_computing_units: () => ({ label: "Looked for computing units" }),
  use_computing_unit: () => ({ label: "Chose a computing unit" }),
  create_computing_unit: input => ({ label: "Made a computing unit", detail: word(input.name) }),
  // How to do a kind of task, which the agent reads before it does one.
  load_skill: input => ({ label: "Read how to do it", detail: word(input.name) }),
  // A repository on GitHub, which the agent adds at the commit it is at, and reads the code of.
  add_external_resource: input => ({ label: "Added an external resource", detail: word(input.url) }),
  list_external_resource_files: input => ({
    label: "Listed the files of an external resource",
    ...(word(input.prefix) && { detail: word(input.prefix) }),
  }),
  read_external_resource_file: input => ({ label: "Read a file of an external resource", detail: fileOf(input.path) }),
  // What the agent looks up outside Texera, on a server the deployment gives it.
  search_pubmed: input => ({ label: "Searched PubMed", detail: word(input.query) }),
  get_publication_details: input => ({ label: "Read a publication", detail: word(input.pmid) }),
};

/** A tool the chat has no words for, by its own name made readable: "get_gene_info" is "Get gene info". */
function readable(toolName: string): string {
  const words = toolName
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/[_-]+/g, " ")
    .trim()
    .toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** What an operator is for, as the agent said when it added or changed it, with its id. */
function summaryOf({ summary, operatorId, operatorType }: Record<string, unknown>): string {
  const what = word(summary) || word(operatorType);
  return [what, word(operatorId) && `(${word(operatorId)})`].filter(Boolean).join(" ");
}

function activityOf(call: ToolCall, result: ToolResult | undefined, done: boolean): Activity {
  const input = (call.input ?? {}) as Record<string, unknown>;
  const { label, detail } = labels[call.toolName]?.(input) ?? { label: readable(call.toolName) };
  // A call that was never answered by the time the answer is over did not go through.
  const state = result ? (result.isError ? "failed" : "done") : done ? "failed" : "running";
  return {
    id: call.toolCallId,
    label,
    ...(detail && { detail }),
    state,
    ...(result?.isError && { problem: textOf(result.output).replace(/^\[ERROR\]\s*/, "") }),
  };
}

/**
 * The choice a person made of a question's, if their message is one of its choices: the turn after a question
 * starts with the label of the choice that was picked.
 */
export function chosenOf(question: Question, next: Turn | undefined): string | undefined {
  const said = next?.message?.content.trim();
  return question.options.find(option => option.label === said)?.label;
}
