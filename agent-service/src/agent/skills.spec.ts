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
import { MockLanguageModelV4 } from "ai/test";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { loadSkills, parseSkill, shippedSkills, shippedSkillsDirectory, skillsFor } from "./skills";
import { TexeraAgent } from "./texera-agent";
import { TEXERA_MCP_TOOLS } from "../mcp/texera-mcp";

/** The tools an agent in a chat has of its own, by name. */
function chatAgentTools(): string[] {
  const agent = new TexeraAgent({
    model: new MockLanguageModelV4(),
    modelType: "test-model",
    agentId: "skills",
    agentName: "Agent 1",
    userToken: "token",
    conversational: true,
  });
  agent.setDelegateConfig({ userToken: "token", workflowId: 1 });
  const tools = agent.getSystemInfo().tools.map(tool => tool.name);
  agent.destroy();
  return tools;
}

/** The tools of the server that searches the literature (bio-mcp-service), which a deployment may give the agent. */
const literatureTools = [
  "search_pubmed",
  "get_citation_network",
  "lookup_variant",
  "search_genes",
  "search_proteins",
  "interpret_clinical_variant",
];

/** What a skill writes like a tool's name and is none: a property of a tool's input. */
const notTools = new Set(["publication_date_start"]);

describe("the skills that ship with the service", () => {
  const skills = shippedSkills();

  test("are the thirteen that cover what the agent does", () => {
    expect(skills.map(skill => skill.name)).toEqual([
      "charts",
      "computing-units",
      "exploring-resources",
      "importing-data",
      "literature-review",
      "operator-feedback",
      "python-udf",
      "r-udf",
      "reading-results",
      "repositories",
      "sharing",
      "texera-workflows",
      "using-models",
    ]);
  });

  test("each say what they cover in one line, and hold instructions without the file's header", () => {
    for (const skill of skills) {
      expect(skill.description).not.toContain("\n");
      expect(skill.description.length).toBeGreaterThan(40);
      expect(skill.description.length).toBeLessThan(300);
      expect(skill.instructions).toStartWith("# ");
      expect(skill.instructions).not.toContain("Licensed to the Apache Software Foundation");
      expect(skill.instructions).not.toContain(`name: ${skill.name}`);
      expect(skill.instructions.length).toBeGreaterThan(800);
    }
  });

  test("are one Markdown file each, named after the skill, and nothing else is in their directory", () => {
    expect(readdirSync(shippedSkillsDirectory).sort()).toEqual(skills.map(skill => `${skill.name}.md`));
  });

  test("name only tools the agent has, by the names it has them under", () => {
    // Its own, those of the Texera MCP Server that it is offered, and those of a search of the literature.
    const tools = new Set([...chatAgentTools(), ...TEXERA_MCP_TOOLS, ...literatureTools]);
    for (const skill of skills) {
      for (const required of skill.requires) expect([skill.name, tools.has(required)]).toEqual([skill.name, true]);
      // What is written as code and reads like a tool's name: a word of lower-case parts joined by _.
      const named = [...skill.instructions.matchAll(/`([a-z]+(?:_[a-z]+)+)`/g)].map(match => match[1]);
      const unknown = named.filter(name => !tools.has(name) && !notTools.has(name));
      expect([skill.name, unknown]).toEqual([skill.name, []]);
    }
    // The names the tools had before, and those of the prototype the skills were first written for. The tools that
    // took one operator a call are among them: a batch is written with `edit_workflow`, and executed once.
    const text = skills.map(skill => skill.instructions).join("\n");
    for (const old of [
      "addOperator",
      "listResources",
      "askUser",
      "run_workflow",
      "search_resources",
      "add_operator",
      "modify_operator",
      "delete_operator",
      "execute_operator",
      "inputOperatorIds",
    ]) {
      expect(text).not.toContain(old);
    }
  });

  test("teach the workflow as operations and what they read, and a version by its rid and vno, never by a path", () => {
    const text = skills.map(skill => `${skill.description}\n${skill.instructions}`).join("\n");
    // The words of a workflow that held operators and links, with a path in a scan's settings.
    for (const old of [
      "operatorID",
      "operatorProperties",
      "derivedFrom",
      "operatorPositions",
      "/dataset/",
      "/model/",
    ]) {
      expect(text).not.toContain(old);
    }
    const of = (name: string) => skills.find(skill => skill.name === name)!.instructions;
    const readsAFile = '{"setting:fileName": [{"rid": 12, "vno": 3, "file": "sales.csv"}]}';
    expect(of("texera-workflows")).toContain(readsAFile);
    expect(of("exploring-resources")).toContain(readsAFile);
    expect(of("texera-workflows")).toContain("Never write a path into a setting or a parameter");
    expect(of("exploring-resources")).toContain("Never guess a rid, a vno or a file's name");
    expect(of("texera-workflows")).toContain("read it into `parameter:<the parameter's name>` by rid and vno");
  });

  test("say how the workflow is changed: in batches, executed once, with lookups written together", () => {
    const of = (name: string) => skills.find(skill => skill.name === name)!.instructions;
    const workflows = of("texera-workflows");
    expect(workflows).toContain("Change the workflow with `edit_workflow`, which takes a batch");
    expect(workflows).toContain("and not one operation per call");
    expect(workflows).toContain(
      "One with a mistake changes nothing, and its answer names each mistake by its operation"
    );
    expect(workflows).toContain("a batch that writes operations is followed by one execution");
    expect(workflows).toContain("Execute again with `execute_workflow`");
    expect(workflows).toContain("Calls that only look something up");
    expect(workflows).toContain("are then answered at the same time");
    expect(workflows).toContain("A call that changes something is made alone, in the place you wrote it");
    expect(workflows).toContain("A batch is as large as what you know");
    // What an execution's answer holds is said where results are read.
    const results = of("reading-results");
    expect(results).toContain("Executed 2 operations, up to Filter-operator-5c1e…:output-0:");
    expect(results).toContain(
      "- Filter-operator-5c1e… (Keep adults): 900 rows, 4 columns (patient_id, age, glucose, outcome)"
    );
    expect(results).toContain("Records of Filter-operator-5c1e…:");
    expect(results).toContain("`get_operator_result` gives the latest result of any operation the execution kept");
  });

  test("say execution, and never run", () => {
    for (const skill of skills) {
      const text = `${skill.description}\n${skill.instructions}`;
      // "Running" is what a computing unit's status is called.
      expect([skill.name, text.match(/\b(run|runs|running|ran|rerun)\b/g)]).toEqual([skill.name, null]);
    }
  });

  test("hold the guides that were in the system prompt: the code of a Python UDF and of an R UDF", () => {
    const of = (name: string) => skills.find(skill => skill.name === name)!.instructions;
    expect(of("python-udf")).toContain("class ProcessTupleOperator(UDFOperatorV2):");
    expect(of("python-udf")).toContain("class ProcessTableOperator(UDFTableOperator):");
    expect(of("python-udf")).toContain('A tuple is read by field name only: `tuple_["field"]`');
    expect(of("r-udf")).toContain("coro::generator(function(tuple, port) {");
    expect(of("r-udf")).toContain("function(table, port) {");
    expect(of("using-models")).toContain('joblib.load(io.BytesIO(table["model"].iloc[0]))');
    expect(of("computing-units")).toContain("Choose the Running unit you recommend with `use_computing_unit`");
    expect(of("exploring-resources")).toContain(
      "`read_file` reads the start of a file, by the resource's rid, the version's vno and the file's name in the version"
    );
    expect(of("texera-workflows")).toContain("### Operation `<operation id>` (<operator type>)");
  });

  test("say where Python executes: in Default, unless the operator's environment names one that has what it imports", () => {
    const of = (name: string) => skills.find(skill => skill.name === name)!.instructions;
    expect(of("python-udf")).toContain("Without one, it executes in Default");
    expect(of("python-udf")).toContain("`list_environments` gives the environments the person may use");
    expect(of("python-udf")).toContain("make one with `create_environment`");
    expect(of("python-udf")).toContain("ask `get_environment_version` until it says the build is ready");
    // A model saved with joblib is applied where joblib is.
    expect(of("using-models")).toContain("Set its `environment` to the id of the Scikit-learn environment");
  });

  test("say of sharing what the catalog does: by email through find_user, and a chat with what it made", () => {
    const sharing = skills.find(skill => skill.name === "sharing")!;
    expect(sharing.requires).toEqual(["share_resource"]);
    expect(sharing.instructions).toContain("`list_access` with the `kind` and the `rid` answers the owner");
    expect(sharing.instructions).toContain("`find_user` with their email address, in full, gives their `uid`");
    expect(sharing.instructions).toContain("`share_resource` with the `kind`, the `rid`, the `uid`, and `privilege`");
    expect(sharing.instructions).toContain("Sharing this chat shares what the chat made");
    expect(sharing.instructions).toContain(
      "What the chat only read, such as a dataset the person picked, is not shared with the chat."
    );
    // The kinds are named as the tools take them, in the plural.
    expect(sharing.instructions).toContain("`conversations`, `workflows`, `datasets`, `models`, `computing-units`");
  });

  test("say how a repository becomes a workflow: added, read, planned, built on the person's data with its lineage", () => {
    const repositories = skills.find(skill => skill.name === "repositories")!;
    expect(repositories.requires).toEqual(["add_external_resource"]);
    const text = repositories.instructions;
    for (const tool of ["add_external_resource", "list_external_resource_files", "read_external_resource_file"]) {
      expect(text).toContain(`\`${tool}\``);
    }
    expect(text).toContain("Before you build, plan the steps");
    expect(text).toContain("use a Texera operator when one does the same thing");
    expect(text).toContain("Otherwise use a Python UDF whose code is the repository's, adapted to the table it gets");
    expect(text).toContain("Use the person's data: the datasets they named or picked");
    expect(text).toContain("Keep the repository's names where they still fit");
    expect(text).toContain(
      '`{"code": [{"rid": <its rid>, "file": "<the file\'s path>", "symbol": "<the function>"}]}`'
    );
    expect(text).toContain("Write the operations in batches, as the `texera-workflows` skill says");
    expect(text).toContain("check them before you write on");
    expect(text).toContain("what could not be carried over, and why");
    expect(text).toContain("what was adapted");
  });

  test("say how to take feedback on one operation: that one and only what feeds it, the code it reads kept, executed again, said briefly", () => {
    const feedback = skills.find(skill => skill.name === "operator-feedback")!;
    // A message about an operation can come to any agent in a chat, whatever tools it has.
    expect(feedback.requires).toEqual([]);
    const text = feedback.instructions;
    expect(text).toContain("Change it with `edit_workflow`, written by its id, to do what was asked, and nothing else");
    // The operation stays: what it lacks comes from what feeds it, never from an operation put in its place.
    expect(text).toContain(
      "Keep the operation: never delete it or write another operation in its place, not even one of another type."
    );
    expect(text).toContain("When it needs a column that what it reads does not give, change what feeds it");
    // A port left out of a batch keeps its reads, so the code the operation was made from stays read.
    expect(text).toContain("leave its `code` port out of the batch's `reads`, and it keeps what it reads there");
    expect(text).toContain("Give `code` only when the change replaces the code the operation came from");
    expect(text).toContain("The batch executes the operation again, up to its result. Read its result");
    expect(text).toContain("Say in a sentence or two what changed");
    expect(text).toContain("When what was asked needs an operation that feeds this one to change as well");
    expect(text).toContain("then say which other operation changed and why");
    expect(text).toContain("Never change an operation that comes after this one, or one that does not lead to it.");
  });

  test("ship in the service's image: its Dockerfile copies the directory they are in, and nothing leaves them out", () => {
    const service = resolve(import.meta.dir, "../..");
    const repository = resolve(service, "..");
    const dockerfile = join(repository, "bin/dockerfiles/agent-service.dockerfile");
    // The image is built from the repository, with this Dockerfile.
    expect(existsSync(dockerfile)).toBe(true);
    const copied = [...readFileSync(dockerfile, "utf-8").matchAll(/^COPY agent-service\/(\S+) \.\/(\S+)$/gm)].map(
      ([, from, to]) => ({ from, to })
    );
    expect(relative(service, shippedSkillsDirectory)).toBe("src/skills");
    // The whole of src goes to ./src, and the service is started from src/server.ts beside it: the skills are found
    // where the code looks for them, beside the code.
    expect(copied).toContainEqual({ from: "src", to: "src" });

    // What a build leaves out of what it copies is said by the repository's .dockerignore, unless the Dockerfile has
    // one of its own: neither leaves out a skill's file.
    const ignoreFiles = [`${dockerfile}.dockerignore`, join(repository, ".dockerignore")].filter(file =>
      existsSync(file)
    );
    expect(ignoreFiles).toEqual([join(repository, ".dockerignore")]);
    const patterns = readFileSync(ignoreFiles[0], "utf-8")
      .split("\n")
      .map(line => line.trim().replace(/\/$/, ""))
      .filter(line => line && !line.startsWith("#") && !line.startsWith("!"));
    expect(patterns.length).toBeGreaterThan(10);
    for (const skill of skills) {
      const file = `agent-service/src/skills/${skill.name}.md`;
      const leftOutBy = patterns.filter(
        pattern => new Bun.Glob(pattern).match(file) || new Bun.Glob(`${pattern}/**`).match(file)
      );
      expect([file, leftOutBy]).toEqual([file, []]);
    }
    // The check does find a file that is left out.
    expect(
      patterns.some(pattern => new Bun.Glob(`${pattern}/**`).match("agent-service/node_modules/ai/index.js"))
    ).toBe(true);
  });
});

describe("skillsFor", () => {
  const skills = shippedSkills();

  test("offers an agent the skills it has the tools for", () => {
    // An agent that only builds a workflow.
    expect(skillsFor([]).map(skill => skill.name)).toEqual([
      "charts",
      "operator-feedback",
      "python-udf",
      "r-udf",
      "reading-results",
      "texera-workflows",
    ]);
    // An agent in a chat: it finds data and models, and chooses where to execute.
    expect(skillsFor(chatAgentTools()).map(skill => skill.name)).toEqual([
      "charts",
      "computing-units",
      "exploring-resources",
      "importing-data",
      "operator-feedback",
      "python-udf",
      "r-udf",
      "reading-results",
      "texera-workflows",
      "using-models",
    ]);
    // One that a deployment also gave a search of the literature: every skill but the two that need the tools of
    // the Texera MCP Server.
    expect(skillsFor([...chatAgentTools(), "search_pubmed"])).toEqual(
      skills.filter(skill => skill.name !== "sharing" && skill.name !== "repositories")
    );
    // And one in a deployment with that server too: all of them.
    expect(skillsFor([...chatAgentTools(), "search_pubmed", ...TEXERA_MCP_TOOLS])).toEqual(skills);
  });
});

describe("parseSkill", () => {
  const header = "<!--\n  ~ Licensed to someone\n-->\n";

  test("reads the name, the description and what the skill requires, after the file's license header", () => {
    const text = `${header}---\nname: sample\ndescription: What it covers: in one line.\nrequires: one_tool, another_tool\n---\n\n# Sample\n\nDo this.\n`;

    expect(parseSkill(text, "sample.md")).toEqual({
      name: "sample",
      description: "What it covers: in one line.",
      requires: ["one_tool", "another_tool"],
      instructions: "# Sample\n\nDo this.",
    });
    expect(parseSkill("---\nname: sample\ndescription: d\n---\nBody", "sample.md").requires).toEqual([]);
  });

  test("refuses a file that is not written as a skill, and names it", () => {
    const skill = (front: string, body = "Body") => `---\n${front}\n---\n${body}`;

    expect(() => parseSkill("# Just a page", "page.md")).toThrow("page.md is not a skill: it does not start with");
    expect(() => parseSkill(skill("name: other\ndescription: d"), "sample.md")).toThrow("is not its file's name");
    expect(() => parseSkill(skill("name: Sample Skill\ndescription: d"), "sample.md")).toThrow("lower-case words");
    expect(() => parseSkill(skill("name: sample"), "sample.md")).toThrow("it has no description");
    expect(() => parseSkill(skill("name: sample\ndescription: d", "  "), "sample.md")).toThrow("no instructions");
    expect(() => parseSkill(skill("name: sample\nno colon here"), "sample.md")).toThrow("key: value");
  });
});

describe("loadSkills", () => {
  test("reads every Markdown file of a directory as a skill, by name", () => {
    const directory = mkdtempSync(join(tmpdir(), "skills-"));
    try {
      writeFileSync(join(directory, "second.md"), "---\nname: second\ndescription: The second.\n---\nTwo");
      writeFileSync(join(directory, "first.md"), "---\nname: first\ndescription: The first.\n---\nOne");
      writeFileSync(join(directory, "notes.txt"), "not a skill");

      expect(loadSkills(directory).map(skill => [skill.name, skill.instructions])).toEqual([
        ["first", "One"],
        ["second", "Two"],
      ]);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
