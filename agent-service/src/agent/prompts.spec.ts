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

import { describe, expect, test } from "bun:test";
import { buildSystemPrompt } from "./prompts";
import { shippedSkills, skillsFor } from "./skills";

const bytes = (text: string) => new TextEncoder().encode(text).length;

describe("buildSystemPrompt", () => {
  /** The prompt of an agent in a chat that has every skill and tools from outside: the longest there is. */
  const everything = buildSystemPrompt({
    skills: shippedSkills(),
    conversational: true,
    outsideTools: ["search_pubmed", "get_citation_network"],
  });
  /** The prompt of an agent that only builds a workflow. */
  const plain = buildSystemPrompt({ skills: skillsFor([]) });

  test("sends the model to the two operator tools, and describes no operator type itself", () => {
    for (const prompt of [everything, plain]) {
      expect(prompt).toContain("`list_operator_types` names every type");
      expect(prompt).toContain("`get_operator_schema` gives the settings of the types you choose");
      // Neither a section per type nor a schema: both used to be written here.
      expect(prompt).not.toMatch(/^## (CSVFileScan|Filter|Aggregate|PythonUDFV2|RUDF)$/m);
      expect(prompt).not.toContain("Available Operators");
      expect(prompt).not.toContain("Description:");
      expect(prompt).not.toContain("```json");
      expect(prompt).not.toContain("Schema:");
      expect(prompt).not.toContain("{{");
    }
  });

  test("holds no guide to writing code: the UDF guides are skills", () => {
    for (const prompt of [everything, plain]) {
      expect(prompt).not.toContain("UDF Guide");
      expect(prompt).not.toContain("ProcessTupleOperator");
      expect(prompt).not.toContain("ProcessTableOperator");
      expect(prompt).not.toContain("coro::generator");
      expect(prompt).not.toContain("```");
      // They are named, with what each covers, for the agent to load.
      expect(prompt).toContain("- python-udf: Write the code of a Python UDF operator");
      expect(prompt).toContain("- r-udf: Write the code of an R UDF operator");
    }
  });

  test("holds no how-to for a chat either: finding data, applying a model and choosing a unit are skills", () => {
    expect(everything).not.toContain("joblib");
    expect(everything).not.toContain("FileScan");
    expect(everything).not.toContain("/dataset/<owner email>");
    expect(everything).not.toContain("Small, Medium or Large");
    for (const skill of ["exploring-resources", "using-models", "computing-units", "importing-data"]) {
      expect(everything).toContain(`- ${skill}: `);
    }
  });

  test("lists every skill it is given by name with one line on what it covers, and says when to load one", () => {
    expect(everything).toContain("## Skills");
    expect(everything).toContain("Before a task a skill covers, call `load_skill` with the skill's name");
    const listed = everything
      .slice(everything.indexOf("## Skills"))
      .split("\n")
      .filter(line => line.startsWith("- "));
    expect(listed).toEqual(shippedSkills().map(skill => `- ${skill.name}: ${skill.description}`));
    expect(buildSystemPrompt()).not.toContain("## Skills");
  });

  test("tells the model to bring rows it was not shown into view, and never to answer from them", () => {
    for (const prompt of [everything, plain]) {
      expect(prompt).toContain("its line says how many rows it has, and the records shown leave rows out");
      expect(prompt).toContain("sort or filter in the workflow so that they are shown");
      expect(prompt).toContain("Never answer from rows you did not see.");
    }
  });

  test("sends the model to the read tools for the workflow, and gives no format for the conversation", () => {
    // The conversation reaches the model as native messages and nothing else is written into it.
    for (const prompt of [everything, plain]) {
      expect(prompt).toContain("Nothing in the conversation shows the workflow by itself. Call `get_workflow`");
      expect(prompt).toContain("`get_operator_result` returns it again");
      expect(prompt).not.toContain("Current Dataflow");
      expect(prompt).not.toContain("Context Format");
      expect(prompt).not.toContain("# Completed Tasks");
      expect(prompt).not.toContain("# Ongoing Task");
      expect(prompt).not.toContain("# Now");
      expect(prompt).not.toContain("### Turn");
    }
  });

  test("tells an agent in a chat the rules of a chat, and no other agent", () => {
    expect(everything).toContain("## In a Chat");
    expect(everything).toContain("Each message starts with the name of the person who wrote it, as `Name: message`");
    expect(everything).toContain("call `start_workflow` once, with a short name, before your first operation");
    expect(everything).toContain("Ask with `ask_user` only when a choice is the person's to make");
    // A card is a recommendation: the agent asks for one by a resource's link, alone on a line.
    expect(everything).toContain(
      "When your answer is about datasets, models or external resources, give the one or few that fit what the person asked as cards"
    );
    expect(everything).toContain(
      "each one's link alone on a line, with nothing else on that line, `[<its name>](<its link>)`"
    );
    expect(everything).toContain("never everything a search found");
    // What the agent added is shown the same way: the chat draws no card of a tool's answer by itself.
    expect(everything).toContain("Give each external resource you add the same line in your answer.");
    // What the people in the workflow's room see is each change, as a batch makes several at once.
    expect(everything).toContain("see each change the moment you make it");
    expect(plain).not.toContain("## In a Chat");
    expect(plain).not.toContain("start_workflow");
    expect(plain).not.toContain("ask_user");
  });

  test("tells an agent which conversation its chat is only when it is given the conversation, as one that can share is", () => {
    const sharing = buildSystemPrompt({ skills: shippedSkills(), conversational: true, conversation: 41 });

    expect(sharing).toContain(
      "- This chat is a resource of its own: the conversation with rid 41. Where a tool takes a conversation's `rid`"
    );
    // It is one more rule of a chat, after the others, and nothing else of the prompt changes with it.
    expect(sharing.replace(/\n- This chat is a resource of its own[^\n]*/, "")).toBe(
      buildSystemPrompt({ skills: shippedSkills(), conversational: true })
    );
    // Without it the prompt is the same for every chat, and names no conversation.
    expect(everything).not.toContain("conversation with rid");
    expect(buildSystemPrompt({ conversation: 41 })).not.toContain("rid 41");
  });

  test("names the tools an agent has from outside Texera, when it has some", () => {
    expect(everything).toContain("## Outside Texera");
    expect(everything).toContain("`search_pubmed`, `get_citation_network`");
    expect(everything).toContain("never cite from memory");
    expect(plain).not.toContain("Outside Texera");
  });

  test("tells the agent to change the workflow in batches, and to look things up together", () => {
    for (const prompt of [everything, plain]) {
      expect(prompt).toContain("one `edit_workflow` call writes every operation that belongs together");
      expect(prompt).toContain("what it wrote is executed once");
      expect(prompt).toContain("Write the calls that only look something up together in one step");
    }
  });

  test("says a version is named by its rid and vno, and that no path is ever written", () => {
    for (const prompt of [everything, plain]) {
      expect(prompt).toContain(
        "A version of a dataset or of a model is named by the resource's rid and the version's vno"
      );
      expect(prompt).toContain("Never write a path into a setting or a parameter.");
      expect(prompt).toContain("Never guess a name, an id, a column or a value.");
      expect(prompt).not.toContain("emulator");
    }
  });

  test("says execution, and never run", () => {
    // "Running" is what a computing unit's status is called, and the one such word here.
    expect(everything).not.toMatch(/\b(run|runs|running|ran)\b/);
    expect(everything.match(/\bRun\w*/g) ?? []).toEqual(["Running"]);
  });

  test("stays within its budget, so that neither operator types nor how-to text grow back into it", () => {
    // For a chat's agent it was 13 KB before any operator type was written into it, and 33 KB and more with the
    // schemas of the types the agent was allowed. Now it holds the rules, with how a version is named, and one line
    // for each skill.
    expect(bytes(everything)).toBeLessThan(7_500);
    expect(bytes(plain)).toBeLessThan(4_000);
  });
});
