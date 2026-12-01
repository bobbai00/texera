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

// The two tools that are the loop's own. Every other tool acts on something in Texera, a workflow, a dataset, a
// computing unit, and these two act on nothing there: `load_skill` gives the agent the instructions of one of its
// skills, and `ask_user` ends its answer on a question to the person it is answering.

import { z } from "zod";
import { tool } from "ai";
import type { Skill } from "../skills";
import { createErrorResult } from "./tools-utility";

export const TOOL_NAME_LOAD_SKILL = "load_skill";
export const TOOL_NAME_ASK_USER = "ask_user";

/**
 * What a question's call is answered with in the conversation. The question itself is not executed: the chat shows
 * it, and what the person picks is their next message.
 */
export const ASKED = "The person was asked. Their answer is their next message.";

/** What the agent asks a person to choose between. */
export interface Question {
  question: string;
  options: { label: string; description?: string }[];
}

/**
 * The tool that gives the agent a skill's instructions.
 *
 * @param skills the skills the agent has, as its system prompt lists them
 */
export function createLoadSkillTool(skills: () => Skill[]) {
  return tool({
    description:
      "Load the instructions of one of your skills, by its name as your instructions list it. Call it before a task " +
      "the skill covers, once: what it returns stays in the conversation.",
    inputSchema: z.object({
      name: z.string().describe("The skill's name, such as python-udf"),
    }),
    execute: async ({ name }: { name: string }): Promise<string> => {
      const has = skills();
      const skill = has.find(each => each.name === name.trim());
      if (!skill) {
        return createErrorResult(
          `There is no skill named "${name}". Your skills are: ${has.map(each => each.name).join(", ") || "none"}.`
        );
      }
      return skill.instructions;
    },
  });
}

/** The tool with which the agent asks. It has no execute: a call ends the agent's answer. */
export function createAskUserTool() {
  return tool({
    description:
      "Ask the person a question whose answer is theirs to give, with two to four choices to pick from, and stop: " +
      "what they pick is their next message. Use it when a choice changes what you build or where it is executed, " +
      "such as which computing unit to execute on when there are several, or which of two readings of their request " +
      "they mean. Do not ask what you can find out yourself, and do not ask for permission to go on.",
    inputSchema: z.object({
      question: z.string().describe("The question, in one sentence"),
      options: z
        .array(
          z.object({
            label: z.string().describe("The choice, in a few words: it becomes the person's message"),
            description: z.string().optional().describe("What picking it means, in a few words"),
          })
        )
        .min(2)
        .max(4),
    }),
  });
}
