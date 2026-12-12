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
// junk, and a model that finds the neurons among them. Bob signs in and lands in a chat with the agent. He asks which
// models and data are related to brain imaging, and the agent searches for them; he picks the spots and the model from
// its cards, and asks how many neurons there are and which brain region has the most. The agent starts a workflow,
// and the page moves to it: the canvas takes the page and the chat moves to the right, where each operator arrives as
// the agent adds it. Then he shares the chat with Alice, from the chat itself, and nothing else: the workflow the chat
// made goes with it. She finds the chat among her chats, marked as his, and the workflow among her workflows, opens
// it, finds the chat as he left it, asks the agent for a bar chart, which the agent adds to the workflow on both
// canvases, executes the workflow and opens the chart, and adds an operator that he sees arrive.
//
// It needs the lab's demo, which examples/brain-imaging/load.py loads as bob with alice on the team, and a model to
// ask: ANTHROPIC_API_KEY, where the stack starts and where the tests run.

test.skip(
  !process.env.ANTHROPIC_API_KEY,
  "The agent needs a model: start the stack and run the tests with ANTHROPIC_API_KEY"
);
// The agent calls its model many times, and executes the workflow after each operator it adds.
test.setTimeout(2_400_000);

// On a deployment others can reach, they have passwords of its own (bin/texera-2-0/aws/deploy.sh demo).
const bob = {
  username: "bob",
  password: process.env.TEXERA_BOB_PASSWORD ?? "bob-password",
  name: "Bob Builder",
  email: "bob@example.com",
};
const alice = {
  username: "alice",
  password: process.env.TEXERA_ALICE_PASSWORD ?? "alice-password",
  name: "Alice Liddell",
  email: "alice@example.com",
};
const model = "Neuron-finder";
const dataset = "Mouse-brain-spots";

const RELATED = "Which models and data are related to brain imaging?";
const BUILD =
  "Use this model to find the real neurons among these spots. How many are there, and which brain region has the most?";
const ALICE_ASKS = "Show the ten regions with the most neurons as a bar chart.";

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

test("the brain-imaging demo: in a chat, the agent finds what is related to brain imaging, starts the workflow that counts the neurons by brain region, the page moves to it, and a teammate the chat is shared with has the chat and the workflow", async ({
  browser,
  playwright,
  baseURL,
}) => {
  const signIn = ({ username, password }: typeof bob) => Backend.signIn(playwright.request, { username, password });
  const asBob = await signIn(bob).catch(() => undefined);
  test.skip(!asBob, "The demo's people are not there: run bin/texera-2-0/examples/brain-imaging/load.py first");
  const asAlice = await signIn(alice);
  test.skip(
    !(await asBob!.has("model", model)) || !(await asAlice.has("dataset", dataset)),
    "The demo is not loaded: run bin/texera-2-0/examples/brain-imaging/load.py first"
  );
  const lab = asBob!;

  // Each has one unit of their own to execute on, and somewhere to keep results: load.py gives them both, and a
  // stack it has not given them to gets them here.
  for (const person of [lab, asAlice]) {
    await person.ensureComputingUnit({ unlessAny: true });
    await person.ensureWarehouse();
  }

  const his = await browserOf(browser, baseURL!, lab.token);
  const hers = await browserOf(browser, baseURL!, asAlice.token);
  let workflow: Workflow | undefined;
  /** The chat Bob starts, by the id its address names it by: a conversation of the catalog's. */
  let chatId: number | undefined;
  try {
    // Bob lands in a chat with the agent: what he has rolls on four cards over the box.
    await his.page.goto("./");
    await expect(his.chat.panel).toBeVisible();
    await expect(his.chat.panel.getByRole("region", { name: "Models" })).toBeVisible();

    // He asks what is related to a domain: the agent searches the lab's data and models, and recommends the spots and
    // the model, each as a card. The chat is his alone so far, and its address names it.
    await his.chat.ask(RELATED);
    await expect(his.chat.card("Dataset", dataset)).toBeVisible();
    await expect(his.chat.card("Model", model)).toBeVisible();
    const searched = await his.chat.steps();
    await expect(searched).toContainText("Looked for datasets");
    await expect(searched).toContainText("Looked for models");
    await expect(his.page).toHaveURL(/\/alpha\/\?chat=\d+$/);
    chatId = Number(new URL(his.page.url()).searchParams.get("chat"));
    // The chat is among his chats, named by what he first asked.
    await expect(his.app.chat(RELATED).first()).toBeVisible();

    // One of each goes with the next message, which asks for the count.
    await his.chat.pick("Dataset", dataset);
    await his.chat.pick("Model", model);
    await expect(his.chat.picked).toHaveCount(2);
    await his.chat.say(BUILD);

    // The agent starts the workflow, and the page moves to it, the chat with it, on the right of the canvas. While it
    // works, the agent is among the people on the workflow. With one unit there is no choice of where to execute;
    // with several, he picks one.
    workflow = await movedToWorkflow(his, lab);
    await expect(his.chat.messages.filter({ hasText: BUILD })).toBeVisible();
    await expect(his.editor.alsoEditing.getByRole("button", { name: "Follow Texera Agent" })).toBeVisible({
      timeout: 120_000,
    });
    await his.chat.answered();
    await his.chat.answerQuestion(/unit/i);

    // The workflow is on his canvas as the agent built it, with what each scan reads above it.
    const built = await lab.workflowContent(workflow);
    const fileOf = (type: string) =>
      built.operators.find(operator => operator.operatorType === type)?.operatorProperties.fileName;
    expect(fileOf("CSVFileScan")).toEqual(expect.stringContaining(`/dataset/${bob.email}/${dataset}/`));
    expect(fileOf("FileScan")).toEqual(expect.stringContaining(`/model/${bob.email}/${model}/`));
    expect(built.operators.map(operator => operator.operatorType)).toContain("DualInputPortsPythonUDFV2");
    // The model loads with joblib and scikit-learn, which Default does not hold: the agent gives the code the
    // Scikit-learn environment, or it fails with ModuleNotFoundError.
    const python = built.operators.find(operator => operator.operatorType === "DualInputPortsPythonUDFV2");
    expect(Number(python?.operatorProperties.environment)).toBe(await lab.builtinEnvironment("scikit-learn"));
    const names = built.operators.map(operator => operator.customDisplayName ?? operator.operatorType);
    for (const name of names) await expect(his.editor.operator(name).first()).toBeVisible();
    await expect(his.editor.canvas.getByRole("button", { name: new RegExp(`^${dataset} v1`) })).toBeVisible();
    await expect(his.editor.canvas.getByRole("button", { name: new RegExp(`^${model} v1`) })).toBeVisible();
    await expect(his.editor.executionState).toHaveText("Completed");
    // It answers from what the execution found: CA3 holds the most neurons, of thousands.
    const count = his.chat.answers.last();
    await expect(count).toContainText("CA3");
    await expect(count).toContainText(/\d,?\d{3}/);

    // So far both are his alone: Alice has neither the chat nor the workflow.
    expect((await asAlice.chats()).map(chat => chat.rid)).not.toContain(chatId);

    // He shares the chat with Alice from the chat itself, to write in as well as to read, and shares nothing else by
    // hand: the dialog says that the workflow the chat made goes with it.
    const sharing = await his.chat.share(alice.email, "Can edit");
    await expect(sharing).toContainText(`Also shared: the workflow ${workflow.name}`);
    await his.page.keyboard.press("Escape");
    // The workflow is shared with no one itself: whoever the chat is shared with has it through the chat.
    const itsAccess = await lab.access("workflows", workflow.wid);
    expect(itsAccess.entries).toEqual([]);
    expect(itsAccess.through?.rid).toBe(chatId);

    // In Alice's browser the chat is among her chats, marked as Bob's, and the workflow it made is among her
    // workflows, marked with the chat it reached her through.
    await hers.page.goto("./");
    // The one written in last comes first, should an earlier run have left her another of that name.
    await expect(hers.app.chat(RELATED).first()).toContainText(`by ${bob.name}`);
    await hers.page.goto("workflows");
    const listed = hers.app.workflow(workflow.name).first();
    await expect(listed).toContainText(`Shared by ${bob.name} through the chat ${RELATED}`);

    // She opens the workflow from her list: the chat is there as Bob left it, his messages under his name, with the
    // cards, and each sees the other.
    await listed.getByRole("link", { name: workflow.name, exact: true }).click();
    await expect(hers.page).toHaveURL(new RegExp(`/workflows/${workflow.wid}$`));
    await expect(hers.editor.canvas).toBeVisible({ timeout: 20_000 });
    await expect(hers.editor.toolbar).toContainText(`Shared with you through the chat ${RELATED}`);
    await expect(hers.chat.messages.first()).toHaveAccessibleName(`${bob.name} said`);
    await expect(hers.chat.messages.filter({ hasText: RELATED })).toBeVisible();
    await expect(hers.chat.messages.filter({ hasText: BUILD })).toBeVisible();
    await expect(hers.chat.card("Model", model)).toBeVisible();
    for (const name of names) await expect(hers.editor.operator(name).first()).toBeVisible();
    await expect(hers.editor.alsoEditing.getByRole("button", { name: `Follow ${bob.name}` })).toBeVisible();
    await expect(his.editor.alsoEditing.getByRole("button", { name: `Follow ${alice.name}` })).toBeVisible();

    // She asks the agent. He sees her words as hers, and that the agent is answering her; the answer reaches both.
    await hers.chat.say(ALICE_ASKS);
    const herWords = his.chat.messages.filter({ hasText: ALICE_ASKS });
    await expect(herWords).toBeVisible({ timeout: 30_000 });
    await expect(herWords).toHaveAccessibleName(`${alice.name} said`);
    await expect(his.chat.panel.getByText(`The agent is answering ${alice.name}.`)).toBeVisible({ timeout: 30_000 });
    await hers.chat.answered();
    await hers.chat.answerQuestion(/unit/i);
    const answer = hers.chat.answers.last();
    const words = ((await answer.innerText()).match(/[^\n]{30,}/) ?? [""])[0];
    expect(words).not.toBe("");
    await expect(his.chat.answers.last()).toContainText(words, { timeout: 30_000 });

    // What the agent added for her is on both canvases: the workflow is one, whoever asks.
    const withChart = await lab.workflowContent(workflow);
    const added = withChart.operators.filter(
      operator => !built.operators.some(before => before.operatorID === operator.operatorID)
    );
    expect(added.length).toBeGreaterThan(0);
    for (const operator of added) {
      const name = operator.customDisplayName ?? operator.operatorType;
      await expect(hers.editor.operator(name).first()).toBeVisible();
      await expect(his.editor.operator(name).first()).toBeVisible();
    }
    // She executes the whole workflow herself, on her unit, and opens the chart, the result under the last operator.
    // The canvas shows the last execution, and the agent's may have stopped before the chart, at the numbers it read
    // for its answer.
    await hers.editor.execute();
    // What the agent added for her may lie under the chat, beside the canvas: she brings the whole workflow into view.
    await hers.editor.showAll();
    await hers.editor.canvas
      .getByRole("button", { name: /^Result of .+: Visualization$/ })
      .last()
      .click({ timeout: 30_000 });
    await expect(hers.editor.result.getByTitle("Visualization")).toBeVisible({ timeout: 30_000 });
    // The chart was drawn: one that could not be is a page that says it is not available, and why.
    await expect(hers.editor.result.frameLocator('iframe[title="Visualization"]').locator("body")).not.toContainText(
      "not available"
    );

    // She adds an operator: it arrives on his canvas, and the workflow that is saved has it.
    await hers.editor.addOperator("Limit");
    await expect(his.editor.operator("Limit")).toBeVisible({ timeout: 30_000 });
    await hers.editor.saved();
    expect((await lab.workflowContent(workflow)).operators.map(operator => operator.operatorType)).toContain("Limit");
  } finally {
    await his.context.close();
    await hers.context.close();
    // The chat he started and the workflow it made, and nothing else of his: the catalog keeps his other chats.
    if (workflow) {
      await lab.deleteChats(workflow);
      await lab.deleteWorkflow(workflow);
    }
    if (chatId !== undefined) await lab.deleteChat(chatId);
    await lab.dispose();
    await asAlice.dispose();
  }
});
