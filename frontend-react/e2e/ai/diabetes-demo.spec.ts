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

import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Browser, Page } from "@playwright/test";
import type {
  EditedWorkflow,
  Execution,
  ResourcePage,
  WorkflowContent,
  WorkflowGraph,
} from "../../src/lib/contract/gen/types.gen.ts";
import { AgentChat } from "../support/apps/agent-chat.ts";
import { OutsideAgent } from "../support/apps/outside-agent.ts";
import { WorkflowEditor } from "../support/apps/workflow-editor.ts";
import { Backend } from "../support/backend.ts";
import { expect, signedIn, test } from "../support/fixtures.ts";
import { operationNames, resultReads, versionsScannedBy } from "../support/workflow-content.ts";

// The demo of bin/texera-2-0/examples/diabetes, from end to end in one workflow, through a real model and in two
// browsers. A research team keeps its data and its models in Texera. Alice asks the agent what models there are for
// screening people for diabetes, and what data she could use one on. She picks one of each from the agent's cards and
// has it build the workflow that applies the model to the data: each operation arrives on her canvas as the agent adds
// it, and what it asks to execute waits until she approves it. Bob, who is on the workflow, sees nothing of her chat
// until she shares it with him: then he asks the agent about the result, and adds an operation that she sees arrive.
// She brings a file, which the agent applies another of the team's models to beside the first. Then an agent of hers
// outside Texera joins over MCP: both see it add a chart, whose execution Bob approves, and the chart's history says who
// did what.
//
// It needs the team's data, which examples/diabetes/load.py loads as alice with bob on the team, and a model to ask:
// ANTHROPIC_API_KEY, where the stack starts and where the tests run.

test.skip(
  !process.env.ANTHROPIC_API_KEY,
  "The agent needs a model: start the stack and run the tests with ANTHROPIC_API_KEY"
);
// The agent calls its model many times, and executes the workflow for each question.
test.setTimeout(2_400_000);

// On a deployment others can reach, they have passwords of its own (bin/texera-2-0/aws/deploy.sh demo).
const alice = {
  username: "alice",
  password: process.env.TEXERA_ALICE_PASSWORD ?? "alice-password",
  name: "Alice Liddell",
  email: "alice@example.com",
};
const bob = {
  username: "bob",
  password: process.env.TEXERA_BOB_PASSWORD ?? "bob-password",
  name: "Bob Builder",
  email: "bob@example.com",
};
const model = "Undiagnosed-diabetes-risk";
const dataset = "NHANES-2017-18-metabolic-panel";

const MODELS = "What models do we have for screening people for diabetes?";
const WHICH_DATA = "What data do we have on US adults that I could use one of them on?";
const BUILD =
  "Build a workflow that applies this model to this dataset. I want to know how many people it flags as high risk, " +
  "and whether that agrees with their HbA1c.";
const BOB_ASKS = "What share of these people does it put above a 20% risk? Work it out and tell me the number.";

/** The file someone brings: women screened at a clinic, whom the team's onset-risk model never saw (prepare.py). */
const cohortFile = join(
  process.env.TEXERA_DIABETES_DATA ?? join(homedir(), "texera-diabetes"),
  "uploads",
  "screening_cohort.csv"
);
/** The team's model that fits such a file: six routine measurements of adult women. */
const fitting = "Diabetes-onset-risk";
/** What the file is kept as: the name she says, in the characters a dataset's name may have. */
const kept = "Screening-cohort";
const CHECK =
  "Can you check what's in this data? I want to analyze it using the models in our project, on this workflow, beside " +
  "what is there. Which model do you think works best? Please go ahead and run it.";
const LITERATURE = "How does that compare with what has been published on models like this? Cite what you find.";
const KEEP = "Please keep this file as a dataset called Screening cohort.";

/** What the outside agent calls the chart it adds. */
const chart = "Spread of the risks";

/** Someone's own browser, signed in, with the workflow's editor and its chat. */
async function browserOf(browser: Browser, baseURL: string, token: string) {
  const context = await browser.newContext({
    baseURL,
    viewport: { width: 1600, height: 1000 },
    storageState: signedIn(baseURL, token),
  });
  const page: Page = await context.newPage();
  return { context, page, editor: new WorkflowEditor(page), chat: new AgentChat(page) };
}

test("the demo, in one workflow: the agent finds the team's models and data and builds what applies one to the other, a person approves what it executes, two people work on it together, a file is brought to it, and an agent outside Texera adds a chart", async ({
  browser,
  playwright,
  baseURL,
}) => {
  test.skip(!existsSync(cohortFile), `The demo's file is not there: run prepare.py first (no ${cohortFile})`);
  const signIn = ({ username, password }: typeof alice) => Backend.signIn(playwright.request, { username, password });
  const asAlice = await signIn(alice).catch(() => undefined);
  test.skip(!asAlice, "The demo's people are not there: run bin/texera-2-0/examples/diabetes/load.py first");
  const asBob = await signIn(bob);
  test.skip(
    !(await asAlice!.has("model", model)) || !(await asBob.has("dataset", dataset)),
    "The demo's data is not loaded: run bin/texera-2-0/examples/diabetes/load.py first"
  );
  const team = asAlice!;

  // Each has a unit of their own to execute on, and somewhere to keep results: a unit is shared only where the
  // deployment allows it, and the agent executes for each person on a unit of theirs.
  for (const person of [team, asBob]) {
    await person.ensureComputingUnit({ unlessAny: true });
    await person.ensureWarehouse();
  }
  // What an earlier run kept, and the files it brought, would be in the way of this one's names.
  const leftovers = (name: string) => name === kept || name.startsWith("screening_cohort-");
  await team.deleteDatasets(leftovers);
  // The workflow is Alice's, and Bob is on it.
  const workflow = await team.createWorkflow(team.workflowName("diabetes-screening"));
  await team.shareWorkflow(workflow, bob.email, "WRITE");
  /** The names of the datasets, or of the models, that the workflow's scans read. */
  const scanned = async (content: WorkflowContent, type: string, kind: "dataset" | "model") =>
    Promise.all(versionsScannedBy(content, type).map(({ rid }) => team.nameOf(kind, rid)));

  const hers = await browserOf(browser, baseURL!, team.token);
  const his = await browserOf(browser, baseURL!, asBob.token);
  try {
    await test.step("the agent finds the models and the data there are", async () => {
      // Alice opens the workflow: an empty canvas, and the agent beside it.
      await hers.editor.open(workflow);
      await expect(hers.chat.panel).toBeVisible();
      // What the empty canvas says is drawn over it, not in it.
      await expect(hers.page.getByText(/^Nothing is on this workflow yet/)).toBeVisible();

      // She asks what models there are: the agent recommends the one that fits, as a card. Then the data.
      await hers.chat.askFor(MODELS, "Model", model);
      await hers.chat.askFor(WHICH_DATA, "Dataset", dataset);
    });

    await test.step("it builds what applies one to the other, and she approves what it executes", async () => {
      // One of each goes with the next message, marked on its card and standing in the box.
      await hers.chat.pick("Model", model);
      await hers.chat.pick("Dataset", dataset);
      await expect(hers.chat.picked).toHaveCount(2);
      await hers.chat.setMode("Manual");
      await hers.chat.say(BUILD);
      await expect(hers.chat.picked).toHaveCount(0);
      await expect(
        hers.chat.messages.last().getByRole("list", { name: "Picked to go with this message" })
      ).toContainText(model);
      await hers.chat.approveUntilAnswered();

      // The agent is among those at work on the workflow, a while after its last step too.
      await expect(hers.editor.follow(`Texera Agent, for ${alice.name}`)).toBeVisible();
      // The workflow is on her canvas as the agent built it: the scans read a version of the dataset and one of the
      // model, and what the code makes of both is read on.
      const built = await team.workflowContent(workflow);
      expect(await scanned(built, "CSVFileScan", "dataset")).toContain(dataset);
      expect(await scanned(built, "FileScan", "model")).toContain(model);
      expect(built.operations.map(operation => operation.operatorType)).toContain("DualInputPortsPythonUDFV2");
      expect(resultReads(built)).toBeGreaterThanOrEqual(3);
      // Each operation is on the canvas under the name the agent gave it, and so is each version read.
      for (const name of operationNames(built)) await expect(hers.editor.operation(name).first()).toBeVisible();
      await expect(hers.editor.canvas.getByTitle(new RegExp(`^${dataset} · v1`))).toBeVisible();
      await expect(hers.editor.canvas.getByTitle(new RegExp(`^${model} · v1`))).toBeVisible();
      // The last execution is the agent's, on the unit her page executes on too, and it answers from what it found.
      await expect(hers.editor.executionState).toHaveText("Completed");
      await expect(hers.chat.answers.last()).toContainText(/\d{2,}/);
    });

    await test.step("Bob joins her, asks the agent, and adds an operation", async () => {
      const names = operationNames(await team.workflowContent(workflow));
      // Bob opens the workflow, which is shared with him, and each sees the other. Her chat is not: a chat is its
      // starter's own, whoever else is on the workflow it is about.
      await his.editor.open(workflow);
      await expect(his.chat.panel).toContainText("Ask the agent about this workflow");
      await expect(his.chat.messages).toHaveCount(0);

      // She shares the chat with him from its panel, to write in as well as to read. The workflow was not made in the
      // chat, so nothing goes with it: he has the workflow because it is shared with him itself.
      const sharing = await hers.chat.share(bob.email, "Can edit");
      await expect(sharing).not.toContainText("Also shared");
      await hers.page.keyboard.press("Escape");

      // His panel finds the chat within a moment, the whole of it, hers as hers.
      await expect(his.chat.messages.first()).toHaveAccessibleName(`${alice.name} said`, { timeout: 30_000 });
      await expect(his.chat.messages.filter({ hasText: BUILD })).toBeVisible();
      await expect(his.chat.card("Model", model)).toBeVisible();
      for (const name of names) await expect(his.editor.operation(name).first()).toBeVisible();
      await expect(his.editor.follow(alice.name)).toBeVisible();
      await expect(hers.editor.follow(bob.name)).toBeVisible();

      // He asks the agent, and lets it go ahead: the mode is his own. She sees his words as his, and that the agent is
      // answering him; the answer reaches both.
      await his.chat.say(BOB_ASKS);
      const hisWords = hers.chat.messages.filter({ hasText: BOB_ASKS });
      await expect(hisWords).toBeVisible({ timeout: 30_000 });
      await expect(hisWords).toHaveAccessibleName(`${bob.name} said`);
      await expect(hers.chat.panel.getByText(`The agent is answering ${bob.name}.`)).toBeVisible({ timeout: 30_000 });
      await his.chat.answered();
      // The agent executes for him on a unit of his: it asks which only if he has several.
      await his.chat.answerQuestion(/unit/i);
      const answer = his.chat.answers.last();
      await expect(answer).toContainText(/\d/);
      const words = ((await answer.innerText()).match(/[^\n]{30,}/) ?? [""])[0];
      expect(words).not.toBe("");
      await expect(hers.chat.answers.last()).toContainText(words, { timeout: 30_000 });

      // He adds an operation: it arrives on her canvas, and the workflow that is saved has it. Each save of the room is
      // a version of the workflow: his operation is the newest, over the agent's.
      await his.editor.addOperation("Limit");
      await expect(hers.editor.operation("Limit")).toBeVisible({ timeout: 30_000 });
      await his.editor.saved();
      expect((await team.workflowContent(workflow)).operations.map(operation => operation.operatorType)).toContain(
        "Limit"
      );
      const versions = await hers.editor.openHistory();
      await expect(versions.getByRole("button").first()).toContainText("Added Limit");
      expect(await versions.getByRole("button").count()).toBeGreaterThan(2);
    });

    await test.step("she brings a file, which the agent applies another of the team's models to", async () => {
      // The file goes with her question, as a dataset of hers that the agent reads. She lets the agent go ahead now.
      await hers.chat.setMode("Auto");
      await hers.chat.attach(cohortFile);
      await expect(hers.chat.picked).toContainText("screening_cohort");
      await hers.chat.ask(CHECK);
      const models = async () => scanned(await team.workflowContent(workflow), "FileScan", "model");
      // A model that stops at its recommendation is told to go on.
      if (!(await models()).includes(fitting)) await hers.chat.ask("Go ahead and apply it to this file.");

      // It picked the team's model for women's routine measurements, and ran it on the file she brought, beside what
      // was on the workflow.
      expect(await models()).toEqual(expect.arrayContaining([model, fitting]));
      const data = async () => scanned(await team.workflowContent(workflow), "CSVFileScan", "dataset");
      expect(await data()).toEqual(expect.arrayContaining([dataset, expect.stringMatching(/^screening_cohort-/)]));
      await expect(hers.editor.executionState).toHaveText("Completed");
      await expect(hers.chat.answers.last()).toContainText(/\d/);

      // What is published comes from PubMed, with what identifies each paper.
      await hers.chat.ask(LITERATURE);
      await expect(hers.chat.answers.last()).toContainText(/PMID|PubMed/i);
      await expect(await hers.chat.steps()).toContainText("Searched PubMed");

      // The file is kept as a dataset under the name she gives, and the workflow reads it by that name from then on: it
      // is the same dataset, renamed, which the canvas names anew once the page is opened again.
      await hers.chat.ask(KEEP);
      await expect.poll(() => team.has("dataset", kept), { timeout: 30_000 }).toBe(true);
      await expect.poll(data, { timeout: 30_000 }).toContain(kept);
      await hers.editor.open(workflow);
      await expect(hers.editor.canvas.getByTitle(new RegExp(`^${kept} · v1`))).toBeVisible();
    });

    await test.step("an agent of hers outside Texera adds a chart, whose execution Bob approves", async () => {
      const agent = await OutsideAgent.connect(playwright.request, "Claude Code", team.token);
      // It finds the risks that one of the two models gave, and draws them.
      const { operations } = await agent.call<WorkflowGraph>("get_workflow", { rid: workflow.wid });
      const risks = operations
        .flatMap(operation => operation.results)
        .flatMap(({ id, columns = [] }) =>
          columns
            .filter(({ name, type }) => type === "double" && /risk|prob/i.test(name))
            .map(({ name }) => ({ id, name }))
        );
      expect(risks, "a result with the risks the model gave").not.toHaveLength(0);
      const edited = await agent.call<EditedWorkflow>("edit_workflow", {
        rid: workflow.wid,
        operations: [
          {
            id: "new1",
            operatorType: "Histogram",
            name: chart,
            settings: { value: risks[0].name },
            reads: { "input-0": [{ result: risks[0].id }] },
          },
        ],
      });

      // Both see it, by its name and whose it is, and its chart arrive.
      for (const { editor } of [hers, his]) {
        await expect(editor.operation(chart)).toBeVisible();
        await expect(editor.follow(`Claude Code, for ${alice.name}`)).toBeVisible();
      }

      // What it executes, on her unit, waits over the canvas of both: Bob approves it.
      const units = await agent.call<ResourcePage>("search_resources", { kind: "computing-unit" });
      const asked = agent.call<Execution>("execute_workflow", {
        rid: workflow.wid,
        computingUnit: units.items.find(({ accessLevel }) => accessLevel === "OWN")!.rid,
        result: edited.operations[0].results[0].id,
        waitSeconds: 50,
      });
      await expect(hers.editor.approval).toContainText("Claude Code asks to execute this workflow");
      await his.editor.approval.getByRole("button", { name: "Approve" }).click();
      expect(await agent.ended(await asked)).toMatchObject({ state: "completed", result: { chart: true } });
      await agent.dispose();
    });

    await test.step("the chart's history says who did what", async () => {
      await hers.editor.openResult(chart, "Visualization");
      await expect(hers.editor.result.getByTitle("Visualization")).toBeVisible({ timeout: 30_000 });
      await hers.editor.result.getByRole("tab", { name: "History" }).click();
      const history = hers.editor.result.getByRole("list", { name: "History" }).getByRole("listitem");
      await expect(history.first()).toContainText(chart);
      await expect(history.first()).toContainText(`Claude Code, for ${alice.name}`);
      await expect(history.first()).toContainText(`Approved by ${bob.name}`);
      // It goes back to what the risks came from: a version of the data, and one of the model that was applied to it.
      await expect(history.filter({ hasText: new RegExp(`(${dataset}|${kept}) v1`) })).toHaveCount(1);
      await expect(history.filter({ hasText: new RegExp(`(${model}|${fitting}) v1`) })).toHaveCount(1);
    });
  } finally {
    await hers.context.close();
    await his.context.close();
    await team.deleteChats(workflow);
    await team.deleteWorkflow(workflow);
    await team.deleteDatasets(leftovers);
    await team.dispose();
    await asBob.dispose();
  }
});
