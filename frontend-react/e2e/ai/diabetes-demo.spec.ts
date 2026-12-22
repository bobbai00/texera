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
import { AgentChat } from "../support/apps/agent-chat.ts";
import { WorkflowEditor } from "../support/apps/workflow-editor.ts";
import { Backend } from "../support/backend.ts";
import { expect, signedIn, test } from "../support/fixtures.ts";
import { operationNames, resultReads, versionReadBy } from "../support/workflow-content.ts";

// The demo of bin/texera-2-0/examples/diabetes, in the workflow editor, through a real model and in two browsers.
// A research team keeps its data and its models in Texera. Alice opens a workflow and asks the agent what models
// there are for screening people for diabetes, and what data she could use one on. She picks one of each from the
// agent's cards and has it build the workflow that applies the model to the data: each operation arrives on her
// canvas as the agent adds it, with the versions of the dataset and of the model it reads, and its results. Bob, who
// is on the workflow, has it open too, and sees nothing of her chat until she shares the chat with him from its
// panel: then he finds it as she left it, asks the agent about the result, and adds an operation that she sees arrive.
//
// It needs the team's data, which examples/diabetes/load.py loads as alice with bob on the team, and a model to ask:
// ANTHROPIC_API_KEY, where the stack starts and where the tests run.

test.skip(
  !process.env.ANTHROPIC_API_KEY,
  "The agent needs a model: start the stack and run the tests with ANTHROPIC_API_KEY"
);
// The agent calls its model many times, and executes the workflow after each operator it adds.
test.setTimeout(2_400_000);
// One story after the other: both are Alice's, and execute on her one computing unit.
test.describe.configure({ mode: "default" });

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
  "Can you check what's in this data? I want to analyze it using the models in our project. Which model do you think " +
  "works best? Please go ahead and run it.";
const LITERATURE = "How does that compare with what has been published on models like this? Cite what you find.";
const KEEP = "Please keep this file as a dataset called Screening cohort.";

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

test("the demo: the agent finds the team's models and data, builds and executes the workflow that applies one to the other, and two people work on it together", async ({
  browser,
  playwright,
  baseURL,
}) => {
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
  // deployment allows it, and the agent executes for each person on a unit of theirs. The workflow is Alice's, and
  // Bob is on it.
  for (const person of [team, asBob]) {
    await person.ensureComputingUnit();
    await person.ensureWarehouse();
  }
  const workflow = await team.createWorkflow(team.workflowName("diabetes-screening"));
  await team.shareWorkflow(workflow, bob.email, "WRITE");

  const hers = await browserOf(browser, baseURL!, team.token);
  const his = await browserOf(browser, baseURL!, asBob.token);
  try {
    // Alice opens the workflow: an empty canvas, and the agent beside it.
    await hers.editor.open(workflow);
    await expect(hers.chat.panel).toBeVisible();
    // What the empty canvas says is drawn over it, not in it.
    await expect(hers.page.getByText(/^Nothing is on this workflow yet/)).toBeVisible();

    // She asks what models there are: the agent recommends the one that fits, as a card.
    await hers.chat.ask(MODELS);
    await expect(hers.chat.card("Model", model)).toBeVisible();
    await expect(hers.chat.answers.last()).toContainText(model);

    // Then the data: a card again.
    await hers.chat.ask(WHICH_DATA);
    await expect(hers.chat.card("Dataset", dataset)).toBeVisible();

    // One of each goes with the next message, marked on its card and standing in the box.
    await hers.chat.pick("Model", model);
    await hers.chat.pick("Dataset", dataset);
    await expect(hers.chat.picked).toHaveCount(2);
    await hers.chat.say(BUILD);
    await expect(hers.chat.picked).toHaveCount(0);
    await expect(hers.chat.messages.last().getByRole("list", { name: "Picked to go with this message" })).toContainText(
      model
    );

    // While it works, the agent is among the people on the workflow.
    await expect(hers.editor.alsoEditing.getByRole("button", { name: "Follow Texera Agent" })).toBeVisible({
      timeout: 120_000,
    });

    // Where it runs is hers to say when there is a choice: the agent asks before it builds, and she picks a unit.
    // With one unit there is none to make, and it builds at once.
    await hers.chat.answered();
    await hers.chat.answerQuestion(/unit/i);

    // The workflow is on her canvas as the agent built it: the scans read a version of the dataset and one of the
    // model, and what the code makes of both is read on.
    const built = await team.workflowContent(workflow);
    const readBy = async (type: string, kind: "dataset" | "model") => {
      const version = versionReadBy(built, type);
      return version && team.nameOf(kind, version.rid);
    };
    expect(await readBy("CSVFileScan", "dataset")).toBe(dataset);
    expect(await readBy("FileScan", "model")).toBe(model);
    expect(built.operations.map(operation => operation.operatorType)).toContain("DualInputPortsPythonUDFV2");
    expect(resultReads(built)).toBeGreaterThanOrEqual(3);
    // Each operation is on the canvas under the name the agent gave it, and so is each version read.
    const names = operationNames(built);
    for (const name of names) await expect(hers.editor.operation(name).first()).toBeVisible();
    await expect(hers.editor.canvas.getByTitle(new RegExp(`^${dataset} · v1`))).toBeVisible();
    await expect(hers.editor.canvas.getByTitle(new RegExp(`^${model} · v1`))).toBeVisible();
    // The last execution is the agent's, on the unit her page executes on too.
    await expect(hers.editor.executionState).toHaveText("Completed");
    // It answers from what the execution found: people counted.
    await expect(hers.chat.answers.last()).toContainText(/\d{2,}/);

    // Bob opens the same workflow, which is shared with him, and each sees the other. Her chat is not: a chat is its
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
    await expect(his.editor.alsoEditing.getByRole("button", { name: `Follow ${alice.name}` })).toBeVisible();
    await expect(hers.editor.alsoEditing.getByRole("button", { name: `Follow ${bob.name}` })).toBeVisible();

    // He asks the agent. She sees his words as his, and that the agent is answering him; the answer reaches both.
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

    // He adds an operation: it arrives on her canvas, and the workflow that is saved has it.
    await his.editor.addOperation("Limit");
    await expect(hers.editor.operation("Limit")).toBeVisible({ timeout: 30_000 });
    await his.editor.saved();
    expect((await team.workflowContent(workflow)).operations.map(operation => operation.operatorType)).toContain(
      "Limit"
    );

    // Each save of the room is a version of the workflow: his operation is the newest, over the agent's.
    const versions = await hers.editor.openHistory();
    await expect(versions.getByRole("button").first()).toContainText("Added Limit");
    expect(await versions.getByRole("button").count()).toBeGreaterThan(2);
  } finally {
    await hers.context.close();
    await his.context.close();
    await team.deleteChats(workflow);
    await team.deleteWorkflow(workflow);
    await team.dispose();
    await asBob.dispose();
  }
});

test("the demo, with a file: the agent reads a file brought to the chat, applies the team's model that fits it, says what is published, and keeps the file as a dataset", async ({
  browser,
  playwright,
  baseURL,
}) => {
  test.skip(!existsSync(cohortFile), `The demo's file is not there: run prepare.py first (no ${cohortFile})`);
  const { username, password } = alice;
  const team = await Backend.signIn(playwright.request, { username, password }).catch(() => undefined);
  test.skip(!team, "The demo's people are not there: run bin/texera-2-0/examples/diabetes/load.py first");
  test.skip(!(await team!.has("model", fitting)), "The demo's data is not loaded: run load.py first");
  const asAlice = team!;
  await asAlice.ensureComputingUnit();
  await asAlice.ensureWarehouse();
  // What an earlier run kept, and the files it brought, would be in the way of this one's names.
  const leftovers = (name: string) => name === kept || name.startsWith("screening_cohort-");
  await asAlice.deleteDatasets(leftovers);
  const workflow = await asAlice.createWorkflow(asAlice.workflowName("screening-cohort"));

  const hers = await browserOf(browser, baseURL!, asAlice.token);
  try {
    await hers.editor.open(workflow);

    // She brings the file with her question: it goes with the message, as a dataset of hers that the agent reads.
    await hers.chat.attach(cohortFile);
    await expect(hers.chat.picked).toContainText("screening_cohort");
    await hers.chat.ask(CHECK);
    // Where it runs is hers to say, and a model that stops at its recommendation is told to go on.
    await hers.chat.answerQuestion(/unit/i);
    // The names of the dataset and of the model whose versions the scans read, once the agent has added them.
    const scans = async () => {
      const content = await asAlice.workflowContent(workflow);
      const [data, weights] = [versionReadBy(content, "CSVFileScan"), versionReadBy(content, "FileScan")];
      return {
        data: data && (await asAlice.nameOf("dataset", data.rid)),
        model: weights && (await asAlice.nameOf("model", weights.rid)),
      };
    };
    if ((await scans()).model === undefined) {
      await hers.chat.ask("Go ahead and apply it to this file.");
      await hers.chat.answerQuestion(/unit/i);
    }

    // It picked the team's model for women's routine measurements, and ran it on the file she brought.
    await expect(hers.chat.panel).toContainText(/onset.?risk/i);
    expect((await scans()).data).toMatch(/^screening_cohort-/);
    expect((await scans()).model).toBe(fitting);
    await expect(hers.editor.executionState).toHaveText("Completed");
    await expect(hers.chat.answers.last()).toContainText(/\d/);

    // What is published comes from PubMed, with what identifies each paper.
    await hers.chat.ask(LITERATURE);
    await expect(hers.chat.answers.last()).toContainText(/PMID|PubMed/i);
    await expect(await hers.chat.steps()).toContainText("Searched PubMed");

    // The file is kept as a dataset under the name she gives, and the workflow reads it by that name from then on: it
    // is the same dataset, renamed, which the canvas names anew once the page is opened again.
    await hers.chat.ask(KEEP);
    await expect.poll(() => asAlice.has("dataset", kept), { timeout: 30_000 }).toBe(true);
    await expect.poll(async () => (await scans()).data, { timeout: 30_000 }).toBe(kept);
    await hers.editor.open(workflow);
    await expect(hers.editor.canvas.getByTitle(new RegExp(`^${kept} · v1`))).toBeVisible();
  } finally {
    await hers.context.close();
    await asAlice.deleteChats(workflow);
    await asAlice.deleteWorkflow(workflow);
    await asAlice.deleteDatasets(leftovers);
    await asAlice.dispose();
  }
});
