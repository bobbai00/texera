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

import { expect, test } from "../support/fixtures.ts";

/**
 * How long after the last socket on a workflow has closed its unit holds the workflow's execution no longer: half a
 * minute (workflow-state-cleanup-in-seconds), in which the Dashboard service has also closed an execution that has
 * ended (execution-closing.interval-seconds), and some more for a machine busy with the other tests.
 */
const unitLetsGoMs = 45_000;

test("user opens a workflow again later, and finds their last execution with its results", async ({
  editor,
  backend,
  page,
}) => {
  test.setTimeout(240_000);
  const workflow = await backend.createWorkflow(backend.workflowName("last-execution"));
  await editor.open(workflow);
  await editor.addOperator("Text Input");
  await (await editor.select("Text Input")).getByLabel("Text *").fill("ada\ngrace");
  await editor.saved();
  await editor.execute();
  await editor.openResult("Text Input", "2 rows");
  await expect(editor.resultCell("ada")).toBeVisible();
  // While its unit holds the execution, the unit's word is what is shown.
  const fromTheRecord = editor.result.getByText(/Your last execution/);
  await expect(fromTheRecord).toBeHidden();

  // Leaving the page closes its socket on the workflow, and the unit lets go of the execution half a minute later.
  await page.goto("about:blank");
  await page.waitForTimeout(unitLetsGoMs);
  await editor.open(workflow);

  // The execution is shown as the services recorded it: how it ended, what its operator did, and what it kept.
  await expect(editor.executionState).toHaveText("Completed", { timeout: 20_000 });
  await expect(editor.operator("Text Input")).toContainText(/Completed2 rows/);
  await editor.openResult("Text Input", "2 rows");
  await expect(fromTheRecord).toBeVisible();
  await expect(editor.resultCell("ada")).toBeVisible();
  await expect(editor.resultCell("grace")).toBeVisible();

  // The unit holds no execution, and executes the workflow again: what it then shows takes the record's place. A
  // new execution has no results yet, so the result that was open closed.
  await editor.execute();
  await editor.openResult("Text Input", "2 rows");
  await expect(fromTheRecord).toBeHidden();
  await expect(editor.resultCell("grace")).toBeVisible();
});
