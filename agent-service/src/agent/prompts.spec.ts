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
import { shippedSkills } from "./skills";

const bytes = (text: string) => new TextEncoder().encode(text).length;

describe("buildSystemPrompt", () => {
  /** The prompt of an agent that has every skill and tools from outside, in a chat with no workflow: the longest. */
  const everything = buildSystemPrompt({
    conversation: 41,
    skills: shippedSkills(),
    outsideTools: ["search_pubmed", "get_citation_network"],
  });

  test("sends the model to the two tools of operator types, and describes no type itself", () => {
    expect(everything).toContain("`list_operator_types` names every type");
    expect(everything).toContain("`get_operator_schemas` gives the settings of the types you choose");
    // Neither a section per type nor a schema: both used to be written here.
    expect(everything).not.toMatch(/^## (CSVFileScan|Filter|Aggregate|PythonUDFV2|RUDF)$/m);
    expect(everything).not.toContain("```json");
    expect(everything).not.toContain("Schema:");
    expect(everything).not.toContain("{{");
  });

  test("holds no guide to writing code: the UDF guides are skills", () => {
    expect(everything).not.toContain("ProcessTupleOperator");
    expect(everything).not.toContain("ProcessTableOperator");
    expect(everything).not.toContain("coro::generator");
    expect(everything).not.toContain("```");
    // They are named, with what each covers, for the agent to load.
    expect(everything).toContain("- python-udf: Write the code of a Python UDF operator");
    expect(everything).toContain("- r-udf: Write the code of an R UDF operator");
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
    expect(buildSystemPrompt({ conversation: 41 })).not.toContain("## Skills");
  });

  test("tells the model to bring rows it was not shown into view, and never to answer from them", () => {
    expect(everything).toContain("A result is shown by its first rows, and its `totalRows` says how many it has.");
    expect(everything).toContain("sort or filter in the workflow so that they are shown");
    expect(everything).toContain("Never answer from rows you did not see.");
  });

  test("sends the model to the tools for the workflow and what its executions gave", () => {
    // The conversation reaches the model as native messages, and nothing else is written into it.
    expect(everything).toContain("Nothing in the conversation shows the workflow by itself. Call `get_workflow`");
    expect(everything).toContain("`read_execution_result` reads more of it, or another result the execution kept");
  });

  test("tells the agent the rules of a chat", () => {
    expect(everything).toContain("## In a Chat");
    expect(everything).toContain("Each message starts with the name of the person who wrote it, as `Name: message`");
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
    // The unit of whoever wrote before is not the next person's.
    expect(everything).toContain(
      "where you answer someone else than before, look up theirs with `list_computing_units`"
    );
    // An execution that waits for a person is waited for by the call, and one they declined is not asked for again.
    expect(everything).toContain("An execution may wait until a person approves it: the call answers once it is over.");
    expect(everything).toContain("Where the person declined it, do not ask for it again");
  });

  test("tells the agent which conversation its chat is, and which workflow it builds, or that it has none yet", () => {
    const building = buildSystemPrompt({ conversation: 41, workflow: 7, skills: shippedSkills() });

    expect(building).toContain(
      "- This chat is a resource of its own: the conversation with rid 41. Where a tool takes a conversation's `rid`"
    );
    expect(building).toContain(
      "- This chat builds the workflow with rid 7: that is the `rid` to give the tools of a workflow."
    );
    expect(building).not.toContain("start_workflow");

    expect(everything).toContain("- This chat has no workflow until you start one.");
    expect(everything).toContain("call `start_workflow` once, with a short name, before your first operation");
  });

  test("names the tools an agent has from outside Texera, when it has some", () => {
    expect(everything).toContain("## Outside Texera");
    expect(everything).toContain("`search_pubmed`, `get_citation_network`");
    expect(everything).toContain("never cite from memory");
    expect(buildSystemPrompt({ conversation: 41, skills: shippedSkills() })).not.toContain("Outside Texera");
  });

  test("tells the agent to change the workflow in batches, and to look things up together", () => {
    expect(everything).toContain("one `edit_workflow` call writes every operation that belongs together");
    expect(everything).toContain("Editing executes nothing: call `execute_workflow` once the batch is written");
    expect(everything).toContain("Write the calls that only look something up together in one step");
  });

  test("says a version is named by its rid and vno, and that no path is ever written", () => {
    expect(everything).toContain(
      "A version of a dataset or of a model is named by the resource's rid and the version's vno"
    );
    expect(everything).toContain("Never write a path into a setting or a parameter.");
    expect(everything).toContain("Never guess a name, an id, a column or a value.");
  });

  test("says execution, and never run", () => {
    // "Running" is what a computing unit's status is called, and the one such word here.
    expect(everything).not.toMatch(/\b(run|runs|running|ran)\b/);
    expect(everything.match(/\bRun\w*/g) ?? []).toEqual(["Running"]);
  });

  test("stays within its budget, so that neither operator types nor how-to text grow back into it", () => {
    // It was 13 KB before any operator type was written into it, and 33 KB and more with the schemas of the types the
    // agent was allowed. Now it holds the rules, with how a version is named, and one line for each skill.
    expect(bytes(everything)).toBeLessThan(8_000);
  });
});
