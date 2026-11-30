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
import { Backend, type Workflow } from "../support/backend.ts";
import { expect, signedIn, test } from "../support/fixtures.ts";

// The demo of bin/texera-2-0/examples/brain-imaging, through a real model and in two browsers. A lab that scans
// whole mouse brains keeps its data and its model in Texera: the bright spots a scan found in one brain, most of them
// junk, and a model that finds the neurons among them. Nora, a neuroscientist, signs in and lands in a chat with the
// agent. She asks what the lab has, picks the spots and the model from the agent's cards, and asks how many neurons
// there are and which brain region has the most. The agent starts a workflow, and the page moves to it: the canvas
// takes the page and the chat moves to the right, where each operator arrives as the agent adds it. Then she shares
// the workflow with Dan, a data scientist, in the app. He opens it, finds the chat as she left it, asks the agent for
// a bar chart, which the agent adds to the workflow on both canvases, opens the chart, and adds an operator that she
// sees arrive.
//
// It needs the lab's demo, which examples/brain-imaging/load.py loads as nora with dan on the team, and a model to
// ask: ANTHROPIC_API_KEY, where the stack starts and where the tests run.

test.skip(
  !process.env.ANTHROPIC_API_KEY,
  "The agent needs a model: start the stack and run the tests with ANTHROPIC_API_KEY"
);
// The agent calls its model many times, and executes the workflow after each operator it adds.
test.setTimeout(2_400_000);

const nora = { username: "nora", password: "nora-password", name: "Nora Reyes", email: "nora@example.com" };
const dan = { username: "dan", password: "dan-password", name: "Dan Okafor", email: "dan@example.com" };
const model = "Neuron-finder";
const dataset = "Mouse-brain-spots";
const checked = "Checked-spots";

const WHAT_WE_HAVE = "What data and models do we have?";
const BUILD =
  "Use this model to find the real neurons among these spots. How many are there, and which brain region has the most?";
const DAN_ASKS = "Show the ten regions with the most neurons as a bar chart.";

/** Someone's own browser, signed in, with the app, the start page's chat, then the workflow's editor and its chat. */
async function browserOf(browser: Browser, baseURL: string, token: string) {
  const context = await browser.newContext({
    baseURL,
    viewport: { width: 1600, height: 1000 },
    storageState: signedIn(baseURL, token),
  });
  const page: Page = await context.newPage();
  return { context, page, app: new ReactApp(page), editor: new WorkflowEditor(page), chat: new AgentChat(page) };
}

/**
 * Waits until the page has moved to the workflow that the chat's agent started, with the chat beside its canvas on the
 * right, and returns that workflow.
 */
async function movedToWorkflow(you: Awaited<ReturnType<typeof browserOf>>, as: Backend): Promise<Workflow> {
  await expect(you.page).toHaveURL(/\/workflows\/\d+\?chat=/, { timeout: 600_000 });
  await expect(you.editor.canvas).toBeVisible({ timeout: 20_000 });
  const chat = await you.chat.panel.boundingBox();
  const canvas = await you.editor.canvas.boundingBox();
  expect(chat!.x).toBeGreaterThan(canvas!.x + canvas!.width / 2);
  return as.workflow(Number(/workflows\/(\d+)/.exec(you.page.url())![1]));
}

test("the brain-imaging demo: in a chat, the agent finds the lab's spots and model, starts the workflow that counts the neurons by brain region, the page moves to it, and a teammate joins the same chat", async ({
  browser,
  playwright,
  baseURL,
}) => {
  const signIn = ({ username, password }: typeof nora) => Backend.signIn(playwright.request, { username, password });
  const asNora = await signIn(nora).catch(() => undefined);
  test.skip(!asNora, "The demo's people are not there: run bin/texera-2-0/examples/brain-imaging/load.py first");
  const asDan = await signIn(dan);
  test.skip(
    !(await asNora!.has("model", model)) || !(await asDan.has("dataset", dataset)),
    "The demo is not loaded: run bin/texera-2-0/examples/brain-imaging/load.py first"
  );
  const lab = asNora!;

  // Each has one unit of their own to execute on, and somewhere to keep results: load.py gives them both, and a
  // stack it has not given them to gets them here.
  for (const person of [lab, asDan]) {
    await person.ensureComputingUnit({ unlessAny: true });
    await person.ensureWarehouse();
  }

  const hers = await browserOf(browser, baseURL!, lab.token);
  const his = await browserOf(browser, baseURL!, asDan.token);
  let workflow: Workflow | undefined;
  try {
    // Nora lands in a chat with the agent: what she has rolls on four cards over the box.
    await hers.page.goto("./");
    await expect(hers.chat.panel).toBeVisible();
    await expect(hers.chat.panel.getByRole("region", { name: "Models" })).toContainText(model);

    // She asks what there is: the lab's spots and its model come back as cards. The chat is hers alone so far, and its
    // address names it.
    await hers.chat.ask(WHAT_WE_HAVE);
    await expect(hers.chat.card("Dataset", dataset)).toBeVisible();
    await expect(hers.chat.card("Dataset", checked)).toBeVisible();
    await expect(hers.chat.card("Model", model)).toBeVisible();
    await expect(hers.page).toHaveURL(/\/alpha\/\?chat=/);

    // One of each goes with the next message, which asks for the count.
    await hers.chat.pick("Dataset", dataset);
    await hers.chat.pick("Model", model);
    await expect(hers.chat.picked).toHaveCount(2);
    await hers.chat.say(BUILD);

    // The agent starts the workflow, and the page moves to it, the chat with it, on the right of the canvas. While it
    // works, the agent is among the people on the workflow. With one unit there is no choice of where to execute;
    // with several, she picks one.
    workflow = await movedToWorkflow(hers, lab);
    await expect(hers.chat.messages.filter({ hasText: BUILD })).toBeVisible();
    await expect(hers.editor.alsoEditing.getByRole("button", { name: "Follow Texera Agent" })).toBeVisible({
      timeout: 120_000,
    });
    await hers.chat.answered();
    await hers.chat.answerQuestion(/unit/i);

    // The workflow is on her canvas as the agent built it, with what each scan reads above it.
    const built = await lab.workflowContent(workflow);
    const fileOf = (type: string) =>
      built.operators.find(operator => operator.operatorType === type)?.operatorProperties.fileName;
    expect(fileOf("CSVFileScan")).toEqual(expect.stringContaining(`/dataset/${nora.email}/${dataset}/`));
    expect(fileOf("FileScan")).toEqual(expect.stringContaining(`/model/${nora.email}/${model}/`));
    expect(built.operators.map(operator => operator.operatorType)).toContain("DualInputPortsPythonUDFV2");
    const names = built.operators.map(operator => operator.customDisplayName ?? operator.operatorType);
    for (const name of names) await expect(hers.editor.operator(name).first()).toBeVisible();
    await expect(hers.editor.canvas.getByRole("button", { name: new RegExp(`^${dataset} v1`) })).toBeVisible();
    await expect(hers.editor.canvas.getByRole("button", { name: new RegExp(`^${model} v1`) })).toBeVisible();
    await expect(hers.editor.executionState).toHaveText("Completed");
    // It answers from what the execution found: CA3 holds the most neurons, of thousands.
    const count = hers.chat.answers.last();
    await expect(count).toContainText("CA3");
    await expect(count).toContainText(/\d,?\d{3}/);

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
    const withChart = await lab.workflowContent(workflow);
    const added = withChart.operators.filter(
      operator => !built.operators.some(before => before.operatorID === operator.operatorID)
    );
    expect(added.length).toBeGreaterThan(0);
    for (const operator of added) {
      const name = operator.customDisplayName ?? operator.operatorType;
      await expect(his.editor.operator(name).first()).toBeVisible();
      await expect(hers.editor.operator(name).first()).toBeVisible();
    }
    // He executes the whole workflow himself, on his unit, and opens the chart, the result under the last operator.
    // The canvas shows the last execution, and the agent's may have stopped before the chart, at the numbers it read
    // for its answer.
    await his.editor.execute();
    await his.editor.canvas
      .getByRole("button", { name: /^Result of .+: Visualization$/ })
      .last()
      .click({ timeout: 30_000 });
    await expect(his.editor.execution.getByTitle("Visualization")).toBeVisible({ timeout: 30_000 });

    // He adds an operator: it arrives on her canvas, and the workflow that is saved has it.
    await his.editor.addOperator("Limit");
    await expect(hers.editor.operator("Limit")).toBeVisible({ timeout: 30_000 });
    await his.editor.saved();
    expect((await lab.workflowContent(workflow)).operators.map(operator => operator.operatorType)).toContain("Limit");
  } finally {
    await hers.context.close();
    await his.context.close();
    if (workflow) {
      await lab.deleteChats(workflow);
      await lab.deleteWorkflow(workflow);
    }
    await lab.deleteChats();
    await lab.dispose();
    await asDan.dispose();
  }
});
