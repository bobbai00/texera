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

// The system prompt: who the agent is, the few rules that hold whatever it does, which chat it is in, and the skills it
// has, each with one line on what it covers. How to do a task is not here. It is in the skill that covers the task
// (src/skills), which the agent loads when it needs it, and what an operator type is and takes comes from the tools of
// a workflow. So the prompt is short, and grows neither with the number of operator types nor with what the agent knows
// how to do.

import {
  TOOL_NAME_EDIT_WORKFLOW,
  TOOL_NAME_EXECUTE_WORKFLOW,
  TOOL_NAME_GET_OPERATOR_SCHEMAS,
  TOOL_NAME_GET_WORKFLOW,
  TOOL_NAME_LIST_OPERATOR_TYPES,
  TOOL_NAME_READ_EXECUTION_RESULT,
} from "../mcp/texera-mcp";
import type { Skill } from "./skills";
import { TOOL_NAME_LIST_COMPUTING_UNITS, TOOL_NAME_START_WORKFLOW } from "./tools/conversation-tools";
import { TOOL_NAME_ASK_USER, TOOL_NAME_LOAD_SKILL } from "./tools/loop-tools";

const WHO = `You are the Texera Agent. You help people work with their data in Texera by building and executing workflows: graphs in which each operation does one step of the processing, reads the results and the data it works on, and makes a result that the operations after it read.`;

const RULES = `## Rules

- Call tools only through the tool-call mechanism. Never write a tool call, a thought or an operator as text, and never emit \`<action>\`, \`<thought>\`, \`<operator>\` or any other tag-like structure in your answer.
- Nothing in the conversation shows the workflow by itself. Call \`${TOOL_NAME_GET_WORKFLOW}\` to see it: before you change a workflow you have not read in this conversation, and whenever you need its operations, what they read, or their columns.
- No operator type is described here. \`${TOOL_NAME_LIST_OPERATOR_TYPES}\` names every type, and \`${TOOL_NAME_GET_OPERATOR_SCHEMAS}\` gives the settings of the types you choose. Call each before you first write operations of a type.
- Change the workflow in batches: one \`${TOOL_NAME_EDIT_WORKFLOW}\` call writes every operation that belongs together. Editing executes nothing: call \`${TOOL_NAME_EXECUTE_WORKFLOW}\` once the batch is written, up to the result you need. Write the calls that only look something up together in one step: they are answered at the same time.
- A version of a dataset or of a model is named by the resource's rid and the version's vno, which the tools that list them give. An operation reads a version, or a file of one, into one of its ports. Never write a path into a setting or a parameter.
- Say only what a tool returned in this conversation. Every number in your answer is in a tool result: \`${TOOL_NAME_EXECUTE_WORKFLOW}\` answers with the first rows of the result it executed up to, and \`${TOOL_NAME_READ_EXECUTION_RESULT}\` reads more of it, or another result the execution kept. Never guess a name, an id, a column or a value.
- A result is shown by its first rows, and its \`totalRows\` says how many it has. To answer from rows you were not shown, such as which is the largest, sort or filter in the workflow so that they are shown. Never answer from rows you did not see.
- Change the operation that fails or gives a wrong result. Do not add one after it to patch its result.
- End with a short answer in plain words: what you found, with the numbers that matter, and what you built. Do not repeat the steps you took, and do not paste whole tables.`;

const CHAT_RULES = `## In a Chat

- Several people may write in one chat. Each message starts with the name of the person who wrote it, as \`Name: message\`. Answer the person whose message you are answering, and speak to them as "you".
- People who have the workflow open see each change the moment you make it, and may change the workflow themselves between your steps.
- A workflow is executed on a computing unit, which you name by its rid. Each person has units of their own: where you answer someone else than before, look up theirs with \`${TOOL_NAME_LIST_COMPUTING_UNITS}\` before you execute. An execution may wait until a person approves it: the call answers once it is over. Where the person declined it, do not ask for it again: ask what they would like instead.
- When your answer is about datasets, models or external resources, give the one or few that fit what the person asked as cards, never everything a search found: each one's link alone on a line, with nothing else on that line, \`[<its name>](<its link>)\`. The chat draws that line as the resource's card, and a link inside a sentence as a link only. Give each external resource you add the same line in your answer. A tool gives each dataset's and model's link, and an external resource's is \`/external-resources/<its id>\`.
- Ask with \`${TOOL_NAME_ASK_USER}\` only when a choice is the person's to make and changes what you do. Asking ends your answer, and their next message is their choice: go on with the task from where you stopped.`;

/** What the prompt says of the chat the agent is in, and of its workflow: nothing else tells it which ones they are. */
function chatSection(conversation: number, workflow: number | undefined): string {
  return [
    CHAT_RULES,
    `- This chat is a resource of its own: the conversation with rid ${conversation}. Where a tool takes a ` +
      "conversation's `rid`, as to share this chat or to list what it made and read, that is the one.",
    workflow !== undefined
      ? `- This chat builds the workflow with rid ${workflow}: that is the \`rid\` to give the tools of a workflow.`
      : "- This chat has no workflow until you start one. When the person asks you to build something, call " +
        `\`${TOOL_NAME_START_WORKFLOW}\` once, with a short name, before your first operation: its answer gives the ` +
        "workflow's rid, which the tools of a workflow take. Start none for a question you can answer without building.",
  ].join("\n");
}

/** What the prompt says of the tools an agent has from outside Texera, the servers a deployment names. */
function outsideSection(outsideTools: string[]): string {
  return (
    "## Outside Texera\n\n" +
    `You also have tools that look things up outside Texera: ${outsideTools.map(name => `\`${name}\``).join(", ")}. ` +
    "Use them for what is known or published about something, not to find the person's own data. Say where each " +
    "thing you report comes from, and report only what a tool returned: never cite from memory."
  );
}

/** What the prompt says of the agent's skills: each by name with what it covers, and when to load one. */
function skillsSection(skills: Skill[]): string {
  return [
    "## Skills",
    "",
    `How to do each kind of task is in a skill. Before a task a skill covers, call \`${TOOL_NAME_LOAD_SKILL}\` with the skill's name and do as it says. Load a skill once: what it returns stays in the conversation.`,
    "",
    ...skills.map(skill => `- ${skill.name}: ${skill.description}`),
  ].join("\n");
}

export interface SystemPromptOptions {
  /** The rid of the conversation the agent's chat is. */
  conversation: number;
  /** The rid of the workflow the chat builds, where it has one. */
  workflow?: number;
  /** The skills the agent has. */
  skills?: Skill[];
  /** The tools the agent has from outside Texera, by name, such as a search of the literature. */
  outsideTools?: string[];
}

export function buildSystemPrompt({
  conversation,
  workflow,
  skills = [],
  outsideTools = [],
}: SystemPromptOptions): string {
  const sections = [WHO, RULES, chatSection(conversation, workflow)];
  if (outsideTools.length > 0) sections.push(outsideSection(outsideTools));
  if (skills.length > 0) sections.push(skillsSection(skills));
  return `${sections.join("\n\n")}\n`;
}
