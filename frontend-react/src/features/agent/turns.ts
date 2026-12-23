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
// did, in a line each that opens to what the tool was given and what it answered, the question it asked, with its
// choices, and its answer in words. What a tool found is never drawn by itself: a resource is drawn as a card where a
// line of the answer begins with its link, from what the chat's tools said of it (resourcesOf, answerParts).

import {
  addExternalTool,
  askTool,
  type ChatStep,
  editTool,
  executeTool,
  linkedResource,
  resourceLink,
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
  /** Why it failed: what the tool said, or why the execution it asked for did not complete. */
  problem?: string;
  /** What the tool was given, as the agent wrote it: what the line opens to, above what it answered. */
  given?: string;
  /** What the tool answered, in the words the agent read: what the line opens to. None while it is under way. */
  answered?: string;
  /** The step of the chat it was done in, by its id: where a replay of the chat stops for it. */
  step: string;
}

/** An external resource the agent added, as its card says it, with the page it links to by its id. */
export interface AddedResource {
  kind: "external-resource";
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
  /** The question the answer ends on, if it ends on one. */
  question?: Question;
  /** What the agent said along the way, before its last step. */
  thoughts: string[];
  /** The agent's answer in words: what its last step said. Empty while it works, and for an answer that only asks. */
  answer: string;
  /** Whether the answer is over. */
  done: boolean;
}

/**
 * The turns of a chat, first to last.
 *
 * @param still whether nothing is under way in the chat, as in a replay of it: what no tool answered then did not go
 *   through, and is not waited for
 */
export function turnsOf(steps: ChatStep[], still = false): Turn[] {
  const byMessage = new Map<string, ChatStep[]>();
  for (const step of steps) {
    const of = byMessage.get(step.messageId);
    if (of) of.push(step);
    else byMessage.set(step.messageId, [step]);
  }
  const names = operationNames(steps);
  return [...byMessage].map(([id, of]) => turnOf(id, of, names, still));
}

function turnOf(id: string, steps: ChatStep[], names: OperationNames, still: boolean): Turn {
  const message = steps.find(step => step.role === "user");
  const answering = steps.filter(step => step.role === "agent");
  const last = answering.at(-1);
  const done = last?.isEnd === true;
  const calls = answering.flatMap(step =>
    (step.toolCalls ?? []).map(call => ({
      call,
      result: step.toolResults?.find(result => result.toolCallId === call.toolCallId),
      step: step.id,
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
      .map(({ call, result, step }) => activityOf(call, result, step, names, done || still)),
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

/** A resource a card can be drawn of: a dataset or a model a tool found, or an external resource the agent added. */
export type LinkedResource = ResourceReference | AddedResource;

/**
 * What the chat's tools said of each resource, by its link (resourceLink): the last word on each, whichever answer it
 * was said in, since an answer may link to what an earlier one found. A card is drawn from it where an answer links to
 * the resource.
 */
export function resourcesOf(steps: ChatStep[]): Map<string, LinkedResource> {
  const known = new Map<string, LinkedResource>();
  for (const step of steps) {
    for (const call of step.toolCalls ?? []) {
      const result = step.toolResults?.find(each => each.toolCallId === call.toolCallId);
      if (!result || result.isError) continue;
      if (call.toolName === addExternalTool) {
        const added = addedIn(result.output);
        if (added) known.set(resourceLink(added.kind, added.id), added);
        continue;
      }
      for (const resource of foundIn(result.output)) known.set(resourceLink(resource.kind, resource.id), resource);
    }
  }
  return known;
}

/** What the workflow's operations are called, by their ids. */
type OperationNames = ReadonlyMap<string, string>;

/**
 * What the chat says each operation is called: the last word on each, by the tools that read and changed the workflow,
 * or by a person whose message is about one. The agent gives a tool an operation's id, which says nothing to a person.
 */
function operationNames(steps: ChatStep[]): OperationNames {
  const names = new Map<string, string>();
  for (const { references = [], toolResults = [] } of steps) {
    for (const each of references) if (each.kind === "operator") names.set(each.operatorId, each.name);
    for (const { output } of toolResults) for (const { id, name } of operationsIn(output)) names.set(id, name);
  }
  return names;
}

/** The operations a tool's result names beside its words, as those that read and change the workflow do. */
function operationsIn(output: unknown): { id: string; name: string }[] {
  const { operations } = (output ?? {}) as { operations?: unknown };
  if (!Array.isArray(operations)) return [];
  return operations.filter((each): each is { id: string; name: string } => {
    const { id, name } = (each ?? {}) as Record<string, unknown>;
    return typeof id === "string" && typeof name === "string";
  });
}

/** Whether a tool's result lists resources beside its words, as the agent's own tools that find or make them do. */
function listsResources(output: unknown): output is { resources: unknown[] } {
  return Array.isArray((output as { resources?: unknown } | null | undefined)?.resources);
}

/** The datasets and models a tool's result names, as the agent's own tools give them beside their words. */
function foundIn(output: unknown): ResourceReference[] {
  if (!listsResources(output)) return [];
  return output.resources.filter((each): each is ResourceReference => {
    const { kind, id, name } = (each ?? {}) as Partial<ResourceReference>;
    return (kind === "dataset" || kind === "model") && Number.isInteger(id) && typeof name === "string";
  });
}

/** A part of an answer: words, or the resources that lines of it begin with a link to, which are drawn as cards. */
export type AnswerPart = { type: "words"; text: string } | { type: "cards"; links: string[] };

/**
 * A line that begins with a link, as a list's item, a heading or bold words do too: the link alone, or the link, a
 * colon or a dash, and what the line says of what it leads to. It gives where the link leads, and what is said. A link
 * that a sentence goes on from, as "[Pima](/datasets/7) is the best fit", is none of these.
 */
const linkFirst =
  /^\s*(?:(?:[-*+]|\d+[.)])\s+)?(?:#{1,6}\s+)?(?:\*\*|__)?\[[^\]]*\]\(([^()\s]+)\)(?:\*\*|__)?\s*(?:(?:[:：—–]|-(?=\s))(?:\*\*|__)?\s*(.*))?$/;
const fence = /^\s*(```|~~~)/;

/**
 * An answer in parts, in the order it was written: its words, and the cards it asks for. A line that begins with a
 * link to a resource the chat knows (`known`) is that resource's card: the link alone, or with what the line says of
 * the resource after a colon or a dash, which then follows the card as words of its own. Lines of links alone, one
 * after another, are one run of cards. Every other link stays among the words, as does a line of code that looks
 * like one.
 */
export function answerParts(text: string, known: (link: string) => boolean): AnswerPart[] {
  const parts: AnswerPart[] = [];
  let fenced = false;
  for (const line of text.split("\n")) {
    if (fence.test(line)) fenced = !fenced;
    const [, link, said] = (fenced ? undefined : linkFirst.exec(line)) ?? [];
    const last = parts.at(-1);
    if (link !== undefined && linkedResource(link) && known(link)) {
      if (last?.type === "cards") last.links.push(link);
      else parts.push({ type: "cards", links: [link] });
      // What the line says of the resource reads as a sentence under its card.
      const words = said?.trim();
      if (words) parts.push({ type: "words", text: words.charAt(0).toUpperCase() + words.slice(1) });
    } else if (line.trim() === "" && last?.type === "cards") {
      // An empty line between two cards keeps them one run; before words, it is theirs to lose.
    } else if (last?.type === "words") last.text += `\n${line}`;
    else parts.push({ type: "words", text: line });
  }
  return parts.flatMap((part): AnswerPart[] =>
    part.type === "cards" ? [{ ...part, links: [...new Set(part.links)] }] : part.text.trim() ? [part] : []
  );
}

/**
 * The external resource a result of add_external_resource gives beside its words, as the catalog answered it. Nothing,
 * of a result that holds no whole resource.
 */
function addedIn(output: unknown): AddedResource | undefined {
  const { resource } = (output ?? {}) as { resource?: unknown };
  const { rid, name, description, url, revision } = (resource ?? {}) as Record<string, unknown>;
  if (!Number.isInteger(rid) || typeof name !== "string" || typeof url !== "string" || typeof revision !== "string") {
    return undefined;
  }
  return {
    kind: "external-resource",
    id: rid as number,
    name,
    ...(typeof description === "string" && description && { description }),
    url,
    revision,
  };
}

/** What a tool was given, as a word: a name or an id. Nothing for what is neither text nor a number. */
const word = (value: unknown) => (typeof value === "string" || typeof value === "number" ? String(value) : "");

/** The last part of a path, which is a file's name. */
const fileOf = (path: unknown) => (typeof path === "string" ? (path.split("/").filter(Boolean).at(-1) ?? path) : "");

/** The names a tool was given, in a list: the operator types it asked about. */
const namesOf = (value: unknown) => (Array.isArray(value) ? value.map(word).filter(Boolean).join(", ") : word(value));

/** A list a tool was given, or none. */
const listOf = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

/**
 * What the operation is called whose id a tool was given, or the id of a result it makes, which is its own id and the
 * output's (resultIdOf). Nothing for one the chat has not named.
 */
const operationCalled = (id: unknown, names: OperationNames) => names.get(word(id).split(":")[0] ?? "") ?? "";

/** What an operation of a batch is called: by the name the batch gives it, the one it has, or else its type. */
function writtenAs(operation: unknown, names: OperationNames): string {
  const { id, name, operatorType } = (operation ?? {}) as Record<string, unknown>;
  return word(name) || operationCalled(id, names) || word(operatorType);
}

/** So many of something, in words: "1 operation", "4 operations". */
const counted = (count: number, one: string) => `${count} ${one}${count === 1 ? "" : "s"}`;

/**
 * What each tool's call is called in the chat, and what it was done to: from what the tool was given, what it found once
 * it answered, and what the workflow's operations are called.
 */
const labels: Record<
  string,
  (input: Record<string, unknown>, output: unknown, names: OperationNames) => { label: string; detail?: string }
> = {
  // A search is one line, with how many it found: what it found is the agent's to recommend from, in its answer.
  list_resources: (input, output) => {
    const asked = typeof input.query === "string" ? input.query.trim() : "";
    const found = listsResources(output) ? `${foundIn(output).length} found` : undefined;
    const detail = [asked, found].filter(Boolean).join(" · ");
    return { label: `Looked for ${input.kind === "model" ? "models" : "datasets"}`, ...(detail && { detail }) };
  },
  describe_resource: input => ({ label: `Read about the ${word(input.kind)}`, detail: word(input.name) }),
  list_versions: () => ({ label: "Looked up a resource's versions" }),
  // A file of a version, by its path in the version.
  read_file: input => ({ label: "Read a file", detail: fileOf(input.file) }),
  keep_as_dataset: input => ({ label: "Kept a dataset", detail: word(input.newName) }),
  start_workflow: input => ({ label: "Started a workflow", detail: word(input.name) }),
  get_workflow: () => ({ label: "Read the workflow" }),
  list_operator_types: () => ({ label: "Looked up the operator types" }),
  get_operator_schemas: input => ({ label: "Read about operator types", detail: namesOf(input.operatorTypes) }),
  // One batch: the operations it writes, new or changed, and what it deletes, which may be operations, versions and
  // external resources alike: only an operation has a name in the chat.
  [editTool]: (input, _, names) => {
    const [written, deleted] = [listOf(input.operations), listOf(input.delete)];
    const label = [
      written.length > 0 && `Wrote ${counted(written.length, "operation")}`,
      deleted.length > 0 && `${written.length > 0 ? "deleted" : "Deleted"} ${deleted.length} from the workflow`,
    ]
      .filter(Boolean)
      .join(", ");
    const called =
      written.length > 0
        ? written.map(each => writtenAs(each, names))
        : deleted.map(each => operationCalled(each, names));
    return { label: label || "Changed the workflow", detail: called.filter(Boolean).join(", ") };
  },
  // The whole workflow, or up to one result, by its id or by the id of the operation that makes it.
  [executeTool]: (input, _, names) => {
    const upTo = operationCalled(input.result, names);
    return { label: "Executed the workflow", ...(upTo && { detail: `up to ${upTo}` }) };
  },
  get_execution: input => ({ label: "Read an execution", detail: `#${word(input.eid)}` }),
  read_execution_result: (input, _, names) => ({
    label: "Read a result",
    detail: operationCalled(input.result, names),
  }),
  // What was recorded of an operation each time it was executed, and of all that a result was made from.
  list_operator_executions: (input, _, names) => ({
    label: "Read an operation's executions",
    detail: operationCalled(input.operatorId, names),
  }),
  get_operator_execution_history: (input, _, names) => ({
    label: "Read where a result came from",
    detail: operationCalled(input.operatorId, names),
  }),
  list_computing_units: () => ({ label: "Looked for computing units" }),
  use_computing_unit: () => ({ label: "Chose a computing unit" }),
  create_computing_unit: input => ({ label: "Made a computing unit", detail: word(input.name) }),
  // The Python environments, one of which a Python operator is executed in.
  list_environments: input => ({ label: "Looked for environments", detail: word(input.q) }),
  get_environment_version: () => ({ label: "Read about an environment" }),
  create_environment: input => ({ label: "Made an environment", detail: word(input.name) }),
  // Whom a chat or a resource is shared with. The agent gives the resource and the person by their ids.
  list_access: () => ({ label: "Looked up who can reach a resource" }),
  find_user: input => ({ label: "Looked for a person", detail: word(input.email) }),
  share_resource: () => ({ label: "Shared a resource" }),
  unshare_resource: () => ({ label: "Stopped sharing a resource" }),
  get_conversation_resources: () => ({ label: "Looked up what a chat made and read" }),
  // How to do a kind of task, which the agent reads before it does one.
  load_skill: input => ({ label: "Read how to do it", detail: word(input.name) }),
  // A repository on GitHub, which the agent adds at the commit it is at, and reads the code of.
  add_external_resource: input => ({ label: "Added an external resource", detail: word(input.url) }),
  list_external_resource_files: input => ({
    label: "Listed the files of an external resource",
    ...(word(input.prefix) && { detail: word(input.prefix) }),
  }),
  read_external_resource_file: input => ({
    label: "Read a file of an external resource",
    detail: fileOf(input.path),
  }),
  // What the agent looks up outside Texera, on a server the deployment gives it.
  search_pubmed: input => ({ label: "Searched PubMed", detail: word(input.query) }),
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

/** The most of what a tool was given or answered that a line opens to: a batch, a file or a result's rows run long. */
const mostShown = 6000;

/** Text as a line opens to it: whole, or cut where it runs long. */
const shown = (text: string) => (text.length > mostShown ? `${text.slice(0, mostShown)}\n…` : text);

/** What a tool was given, as the agent wrote it, laid out to be read. Nothing for a tool given nothing. */
function givenOf(input: unknown): string | undefined {
  if (input === undefined || input === null) return undefined;
  if (typeof input === "object" && Object.keys(input).length === 0) return undefined;
  return typeof input === "string" ? input : JSON.stringify(input, null, 2);
}

/** Why an execution the agent asked for did not complete, as its error says. Nothing for one that did, or goes on. */
function notCompleted(output: unknown): string | undefined {
  const { execution } = (output ?? {}) as { execution?: { state?: unknown; error?: unknown } };
  if (execution?.state !== "failed" && execution?.state !== "killed") return undefined;
  return word(execution.error) || "The execution did not complete.";
}

function activityOf(
  call: ToolCall,
  result: ToolResult | undefined,
  step: string,
  names: OperationNames,
  over: boolean
): Activity {
  const input = (call.input ?? {}) as Record<string, unknown>;
  const output = result && !result.isError ? result.output : undefined;
  const { label, detail } = labels[call.toolName]?.(input, output, names) ?? { label: readable(call.toolName) };
  const given = givenOf(call.input);
  const answered = result ? textOf(result.output).trim() : "";
  const problem = result?.isError
    ? answered.replace(/^\[ERROR\]\s*/, "")
    : call.toolName === executeTool
      ? notCompleted(output)
      : undefined;
  // A call that was never answered by the time the answer is over, or nothing is under way, did not go through.
  const state = result ? (problem === undefined ? "done" : "failed") : over ? "failed" : "running";
  return {
    id: call.toolCallId,
    label,
    ...(detail && { detail }),
    state,
    ...(problem !== undefined && { problem }),
    ...(given && { given: shown(given) }),
    ...(answered && { answered: shown(answered) }),
    step,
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
