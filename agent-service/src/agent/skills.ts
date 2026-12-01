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

// The agent's skills: how to do each kind of task, written as Markdown files that ship with the service, in
// src/skills. The system prompt names each skill with one line on what it covers, and the agent loads a skill's
// instructions with its `load_skill` tool before a task the skill covers. So the prompt stays short, and an agent
// reads only the instructions its task needs.
//
// A skill's file starts with what the prompt says of it, after the file's license header:
//
//   ---
//   name: python-udf
//   description: One line on what the skill covers.
//   requires: list_resources
//   ---
//
// `name` is the file's name without `.md`. `requires` is optional: the tools, separated by commas, that an agent must
// have for the skill to be of use to it. An agent that lacks one of them is not offered the skill.

import { readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";

export interface Skill {
  name: string;
  /** What the skill covers, in one line: what the system prompt says of it. */
  description: string;
  /** The tools an agent must have for the skill to be offered to it. */
  requires: string[];
  /** What `load_skill` returns: the file without its header. */
  instructions: string;
}

/** Where the skills that ship with the service are: beside the code, so that they are wherever the code is. */
export const shippedSkillsDirectory = fileURLToPath(new URL("../skills", import.meta.url));

const namePattern = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;

/** Reads a skill from its file's text. A file that is not written as a skill is an error that names the file. */
export function parseSkill(text: string, file: string): Skill {
  const wrong = (what: string): never => {
    throw new Error(`${file} is not a skill: ${what}.`);
  };
  // The license header, an HTML comment, comes before everything else and is not part of the skill.
  const body = text.replace(/^﻿?\s*<!--[\s\S]*?-->\s*/, "");
  const front = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(body);
  if (!front) return wrong("it does not start with its name and description between two lines of ---");
  const said = new Map<string, string>();
  for (const line of front[1].split(/\r?\n/)) {
    if (!line.trim()) continue;
    const at = line.indexOf(":");
    if (at < 0) return wrong(`"${line}" is not a line of the form key: value`);
    said.set(line.slice(0, at).trim(), line.slice(at + 1).trim());
  }
  const name = said.get("name") ?? "";
  const description = said.get("description") ?? "";
  if (!namePattern.test(name)) return wrong("its name is not lower-case words joined by -");
  if (name !== basename(file, ".md")) return wrong(`its name, ${name}, is not its file's name`);
  if (!description) return wrong("it has no description");
  const instructions = body.slice(front[0].length).trim();
  if (!instructions) return wrong("it has no instructions");
  return {
    name,
    description,
    requires: (said.get("requires") ?? "")
      .split(",")
      .map(tool => tool.trim())
      .filter(Boolean),
    instructions,
  };
}

/** The skills in a directory, by name. */
export function loadSkills(directory: string): Skill[] {
  return readdirSync(directory)
    .filter(file => file.endsWith(".md"))
    .sort()
    .map(file => parseSkill(readFileSync(join(directory, file), "utf-8"), file));
}

let shipped: Skill[] | undefined;

/** The skills that ship with the service, read once. */
export function shippedSkills(): Skill[] {
  return (shipped ??= loadSkills(shippedSkillsDirectory));
}

/** The skills of use to an agent that has these tools: those that require none it lacks. */
export function skillsFor(toolNames: Iterable<string>, skills: Skill[] = shippedSkills()): Skill[] {
  const has = new Set(toolNames);
  return skills.filter(skill => skill.requires.every(tool => has.has(tool)));
}
