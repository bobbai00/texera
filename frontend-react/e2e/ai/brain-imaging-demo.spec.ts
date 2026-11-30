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

import type { Browser, Page } from "@playwright/test";
import { AgentChat } from "../support/apps/agent-chat.ts";
import { ReactApp } from "../support/apps/react-app.ts";
import { WorkflowEditor } from "../support/apps/workflow-editor.ts";
import { Backend } from "../support/backend.ts";
import { expect, signedIn, test } from "../support/fixtures.ts";

// The demo of bin/texera-2-0/examples/brain-imaging, through a real model and in two browsers. A lab that images
// whole mouse brains keeps its data and its models in Texera. Nora, a neuroscientist, looks at a dataset on its
// page: the candidate cells a detector found in a brain whose inputs to hippocampal CA1 are labelled. She opens a
// workflow, asks the agent what the lab has on that brain and which model tells its neurons from artifacts, picks the
// model and the dataset from the agent's cards, and has it count the neurons in each brain region: each operator
// arrives on her canvas as the agent adds it, with what it reads above it and what it found under it. Then she shares
// the workflow with Dan, a data scientist, in the app. He opens it, finds the chat as she left it, asks the agent for
// a plot of those neurons, which the agent adds to the workflow on both canvases, opens the plot, and adds an operator
// that she sees arrive.
//
// It needs the lab's project, which examples/brain-imaging/load.py loads as nora with dan on the team, and a model to
// ask: ANTHROPIC_API_KEY, where the stack starts and where the tests run.

test.skip(
  !process.env.ANTHROPIC_API_KEY,
  "The agent needs a model: start the stack and run the tests with ANTHROPIC_API_KEY"
);
// The agent calls its model many times, and executes the workflow after each operator it adds.
test.setTimeout(2_400_000);

const nora = { username: "nora", password: "nora-password", name: "Nora Reyes", email: "nora@example.com" };
const dan = { username: "dan", password: "dan-password", name: "Dan Okafor", email: "dan@example.com" };
const model = "Labeled-neuron-classifier";
const dataset = "SIM-B0039-cell-candidates";
const file = "SIM-B0039_cell_candidates.csv";

const WHAT_IS_THERE =
  "What data do we have on brain SIM-B0039, and which of our models tells its labeled neurons from artifacts?";
const BUILD =
  "Apply this model to these candidates and count the neurons in each brain region. " +
  "Which regions send the most input to CA1?";
const DAN_ASKS = "Plot where those neurons are, seen from the front of the brain, with the top of the brain up.";

/** Someone's own browser, signed in, with the app, the workflow's editor and its chat. */
async function browserOf(browser: Browser, baseURL: string, token: string) {
  const context = await browser.newContext({
    baseURL,
    viewport: { width: 1600, height: 1000 },
    storageState: signedIn(baseURL, token),
  });
  const page: Page = await context.newPage();
  return { context, page, app: new ReactApp(page), editor: new WorkflowEditor(page), chat: new AgentChat(page) };
}

test("the brain-imaging demo: someone checks a dataset, has the agent apply a model to it and count neurons by brain region, and shares the workflow with a teammate who joins the same chat", async ({
  browser,
  playwright,
  baseURL,
}) => {
  const signIn = ({ username, password }: typeof nora) => Backend.signIn(playwright.request, { username, password });
  const asNora = await signIn(nora).catch(() => undefined);
  test.skip(!asNora, "The demo's people are not there: run bin/texera-2-0/examples/brain-imaging/load.py first");
  const asDan = await signIn(dan);
  const candidates = await asNora!.datasetNamed(dataset);
  test.skip(
    !candidates || !(await asDan.has("model", model)),
    "The demo's project is not loaded: run bin/texera-2-0/examples/brain-imaging/load.py first"
  );
  const lab = asNora!;

  // Each has one unit of their own to execute on, and somewhere to keep results: load.py gives them both, and a
  // stack it has not given them to gets them here. The workflow is Nora's alone, until she shares it.
  for (const person of [lab, asDan]) {
    await person.ensureComputingUnit({ unlessAny: true });
    await person.ensureWarehouse();
  }
  const workflow = await lab.createWorkflow(lab.workflowName("brain-imaging"));

  const hers = await browserOf(browser, baseURL!, lab.token);
  const his = await browserOf(browser, baseURL!, asDan.token);
  try {
    // Nora checks the dataset on its page: what it is, and the first rows of its file.
    await hers.app.openDataset(candidates!);
    await expect(hers.app.datasetHeading(dataset)).toBeVisible();
    await expect(hers.page.getByText(/^Simulated: the [\d,]+ candidate cells/)).toBeVisible();
    const preview = await hers.app.previewFile(file);
    await expect(preview.getByRole("columnheader", { name: "region", exact: true })).toBeVisible();
    await expect(preview.getByRole("cell", { name: "SIM-B0039-000001" })).toBeVisible();

    // She opens the workflow: an empty canvas, and the agent beside it.
    await hers.editor.open(workflow);
    await expect(hers.chat.panel).toBeVisible();
    await expect(hers.editor.canvas.getByRole("group")).toHaveCount(0);

    // She asks what the lab has on the brain, and which model fits: both come back as cards.
    await hers.chat.ask(WHAT_IS_THERE);
    await expect(hers.chat.card("Dataset", dataset)).toBeVisible();
    await expect(hers.chat.card("Model", model)).toBeVisible();

    // One of each goes with the next message, marked on its card and standing in the box.
    await hers.chat.pick("Model", model);
    await hers.chat.pick("Dataset", dataset);
    await expect(hers.chat.picked).toHaveCount(2);
    await hers.chat.say(BUILD);
    await expect(hers.chat.picked).toHaveCount(0);

    // While it works, the agent is among the people on the workflow.
    await expect(hers.editor.alsoEditing.getByRole("button", { name: "Follow Texera Agent" })).toBeVisible({
      timeout: 120_000,
    });
    await hers.chat.answered();
    // With one unit there is no choice of where to execute; with several, she picks one.
    await hers.chat.answerQuestion(/unit/i);

    // The workflow is on her canvas as the agent built it, with what each scan reads above it.
    const built = await lab.workflowContent(workflow);
    const fileOf = (type: string) =>
      built.operators.find(operator => operator.operatorType === type)?.operatorProperties.fileName;
    expect(fileOf("CSVFileScan")).toEqual(expect.stringContaining(`/dataset/${nora.email}/${dataset}/`));
    expect(fileOf("FileScan")).toEqual(expect.stringContaining(`/model/${nora.email}/${model}/`));
    expect(built.operators.map(operator => operator.operatorType)).toContain("DualInputPortsPythonUDFV2");
    expect(built.links.length).toBeGreaterThanOrEqual(3);
    const names = built.operators.map(operator => operator.customDisplayName ?? operator.operatorType);
    for (const name of names) await expect(hers.editor.operator(name).first()).toBeVisible();
    await expect(hers.editor.canvas.getByRole("button", { name: new RegExp(`^${dataset} v1`) })).toBeVisible();
    await expect(hers.editor.canvas.getByRole("button", { name: new RegExp(`^${model} v1`) })).toBeVisible();
    await expect(hers.editor.executionState).toHaveText("Completed");
    // It answers from what the execution found: CA3 holds the most neurons, in the thousands.
    const map = hers.chat.answers.last();
    await expect(map).toContainText("CA3");
    await expect(map).toContainText(/\d,?\d{3}/);

    // She shares the workflow with Dan from her list of workflows, to change as well as to look at.
    await hers.page.goto("workflows");
    await hers.page.getByRole("button", { name: `More actions for ${workflow.name}` }).click();
    await hers.page.getByRole("menuitem", { name: "Share" }).click();
    const sharing = hers.page.getByRole("dialog", { name: `Share ${workflow.name}` });
    await sharing.getByLabel("Email").fill(dan.email);
    await sharing.getByRole("combobox", { name: "Access" }).click();
    await hers.page.getByRole("option", { name: "Can edit" }).click();
    await sharing.getByRole("button", { name: "Share", exact: true }).click();
    await expect(hers.app.personWithAccess(dan.email)).toContainText("Can edit");
    await hers.page.keyboard.press("Escape");
    await hers.editor.open(workflow);

    // Dan opens the same workflow: the whole chat is there, hers as hers, and each sees the other.
    await his.editor.open(workflow);
    await expect(his.chat.messages.first()).toHaveAccessibleName(`${nora.name} said`);
    await expect(his.chat.messages.filter({ hasText: BUILD })).toBeVisible();
    await expect(his.chat.card("Model", model)).toBeVisible();
    for (const name of names) await expect(his.editor.operator(name).first()).toBeVisible();
    await expect(his.editor.alsoEditing.getByRole("button", { name: `Follow ${nora.name}` })).toBeVisible();
    await expect(hers.editor.alsoEditing.getByRole("button", { name: `Follow ${dan.name}` })).toBeVisible();

    // He asks the agent. She sees his words as his, and that the agent is answering him; the answer reaches both.
    await his.chat.say(DAN_ASKS);
    const hisWords = hers.chat.messages.filter({ hasText: DAN_ASKS });
    await expect(hisWords).toBeVisible({ timeout: 30_000 });
    await expect(hisWords).toHaveAccessibleName(`${dan.name} said`);
    await expect(hers.chat.panel.getByText(`The agent is answering ${dan.name}.`)).toBeVisible({ timeout: 30_000 });
    await his.chat.answered();
    await his.chat.answerQuestion(/unit/i);
    const answer = his.chat.answers.last();
    const words = ((await answer.innerText()).match(/[^\n]{30,}/) ?? [""])[0];
    expect(words).not.toBe("");
    await expect(hers.chat.answers.last()).toContainText(words, { timeout: 30_000 });

    // What the agent added for him is on both canvases: the workflow is one, whoever asks.
    const withPlot = await lab.workflowContent(workflow);
    const added = withPlot.operators.filter(
      operator => !built.operators.some(before => before.operatorID === operator.operatorID)
    );
    expect(added.length).toBeGreaterThan(0);
    for (const operator of added) {
      const name = operator.customDisplayName ?? operator.operatorType;
      await expect(his.editor.operator(name).first()).toBeVisible();
      await expect(hers.editor.operator(name).first()).toBeVisible();
    }
    // The plot is the result under the last of them. It was executed on his unit, so it is his to open.
    await his.editor.canvas
      .getByRole("button", { name: /^Result of .+: Visualization$/ })
      .last()
      .click();
    await expect(his.editor.execution.getByTitle("Visualization")).toBeVisible({ timeout: 30_000 });

    // He adds an operator: it arrives on her canvas, and the workflow that is saved has it.
    await his.editor.addOperator("Limit");
    await expect(hers.editor.operator("Limit")).toBeVisible({ timeout: 30_000 });
    await his.editor.saved();
    expect((await lab.workflowContent(workflow)).operators.map(operator => operator.operatorType)).toContain("Limit");
  } finally {
    await hers.context.close();
    await his.context.close();
    await lab.deleteChats(workflow);
    await lab.deleteWorkflow(workflow);
    await lab.dispose();
    await asDan.dispose();
  }
});
