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

import { AngularApp } from "../support/apps/angular-app.ts";
import { type Backend, type Dataset, gateway, textFile, type Workflow } from "../support/backend.ts";
import { expect, test } from "../support/fixtures.ts";

// The agent answers through LiteLLM, which takes the model's key from ANTHROPIC_API_KEY when the stack starts.
// These tests read it too, to know that there is a model to ask.
test.skip(
  !process.env.ANTHROPIC_API_KEY,
  "The agent needs a model: start the stack and run the tests with ANTHROPIC_API_KEY"
);
// Only the Angular app has an agent's chat yet. It finds the user signed in on the React app's origin only.
test.skip(
  ({ baseURL }) => new URL(baseURL!).origin !== new URL(gateway).origin,
  "The React app runs on another origin than the Angular app, such as a dev server's"
);
// The agent calls its model several times, and executes the workflow on the computing unit, before it answers.
test.setTimeout(300_000);
// One test after another, each deleting its agent when it is done: the agents' panel lists the agents of other
// workflows as locked tabs, which can keep the panel from taking clicks.
test.describe.configure({ mode: "default" });
test.afterEach(async ({ backend }) => {
  await backend.deleteTestAgents();
});

/** The first model e2e/stack/litellm-config.yaml lists, by the name the agents' panel gives it. */
const model = "Claude Haiku 5.5";

/** An empty workflow, and a dataset whose first version has a CSV file of fruits and how many there are of each. */
async function fruits(backend: Backend): Promise<{ dataset: Dataset; file: string; workflow: Workflow }> {
  const dataset = await backend.createDataset(backend.datasetName("agent"));
  await backend.uploadFile(dataset, textFile("fruits.csv", "fruit,count\napple,3\nbanana,1\ncherry,5\n"));
  await backend.createVersion(dataset, "fruits");
  const file = `/dataset/${dataset.ownerEmail}/${dataset.name}/v1 - fruits/fruits.csv`;
  return { dataset, file, workflow: await backend.createWorkflow(backend.workflowName("agent")) };
}

/** What the user asks the agent to build: a scan of the file, and a filter of the rows after it. */
const buildRequest = (file: string) =>
  `Read the CSV file ${file} with a CSV File Scan, keep only the rows whose count is greater than 2, ` +
  "then run the workflow and tell me which fruits are left.";

test("user asks the agent to build a workflow and execute it, and finds both in the React app", async ({
  page,
  editor,
  backend,
}) => {
  const { dataset, file, workflow } = await fruits(backend);
  const angularApp = new AngularApp(page);
  await angularApp.openWorkflow(workflow);
  await angularApp.createAgent(model);
  await angularApp.askAgent(buildRequest(file));

  // It answers from the result of the workflow it built and executed: the fruits whose count is over 2.
  const answer = angularApp.agentMessages.last();
  await expect(answer).toContainText(/apple/i);
  await expect(answer).toContainText(/cherry/i);
  // What it built is saved as the workflow: a scan of the file, and a filter after it.
  const { operators, links } = await backend.workflowContent(workflow);
  expect(operators.map(({ operatorType }) => operatorType)).toEqual(expect.arrayContaining(["CSVFileScan", "Filter"]));
  expect(links.length).toBeGreaterThan(0);

  // The React app opens it with the agent's operators, under their types' pictures, and the version of the
  // dataset the scan reads.
  await editor.open(workflow);
  await expect(editor.canvas.getByTitle("CSV File Scan", { exact: true })).toBeVisible();
  await expect(editor.canvas.getByTitle("Filter", { exact: true })).toBeVisible();
  await expect(editor.resourceChip(dataset.name, "v1 - fruits")).toBeVisible();
  // Its history has the executions the agent started, as the user's own.
  await editor.openHistory();
  await page.getByRole("tab", { name: "Executions" }).click();
  const execution = page.getByRole("list", { name: "Executions" }).getByRole("listitem").first();
  await expect(execution).toContainText(/Completed · by texera/);
});

test("user tells the agent what to change about one of its operators, and the agent changes it", async ({
  page,
  backend,
}) => {
  const { file, workflow } = await fruits(backend);
  const angularApp = new AngularApp(page);
  await angularApp.openWorkflow(workflow);
  await angularApp.createAgent(model);
  await angularApp.askAgent(buildRequest(file));
  const filter = (await backend.workflowContent(workflow)).operators.find(
    ({ operatorType }) => operatorType === "Filter"
  );
  expect(filter, "the agent's workflow has a filter").toBeDefined();

  await angularApp.sendFeedback(
    filter!.operatorID,
    "Keep only the rows whose count is greater than 4 instead, then run the workflow again."
  );

  // The agent changed that operator, and answers from the new result.
  await expect(angularApp.agentMessages.last()).toContainText(/cherry/i);
  const changed = (await backend.workflowContent(workflow)).operators.find(
    ({ operatorID }) => operatorID === filter!.operatorID
  );
  expect(changed?.operatorProperties).toMatchObject({
    predicates: [expect.objectContaining({ attribute: "count", condition: ">", value: "4" })],
  });
});

test("user asks the agent for a column it can compute only in Python, and it writes and runs a UDF", async ({
  page,
  editor,
  backend,
}) => {
  const { file, workflow } = await fruits(backend);
  const angularApp = new AngularApp(page);
  await angularApp.openWorkflow(workflow);
  await angularApp.createAgent(model);
  await angularApp.askAgent(
    `Read the CSV file ${file} with a CSV File Scan. After it, add a Python UDF that adds a column "shout" ` +
      "with each fruit's name in upper case. Run the workflow and tell me the values of that column."
  );

  // The agent answers with what the UDF computed.
  const answer = angularApp.agentMessages.last();
  for (const shout of ["APPLE", "BANANA", "CHERRY"]) await expect(answer).toContainText(shout);
  const { operators } = await backend.workflowContent(workflow);
  expect(operators.map(({ operatorType }) => operatorType)).toContain("PythonUDFV2");
  // The UDF ran on the computing unit's Python workers, in an execution that completed.
  await editor.open(workflow);
  await editor.openHistory();
  await page.getByRole("tab", { name: "Executions" }).click();
  const execution = page.getByRole("list", { name: "Executions" }).getByRole("listitem").first();
  await expect(execution).toContainText(/Completed · by texera/);
});
