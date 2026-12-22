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

test("user keeps a result: each change adds a version, its card shows any, a run reuses one, another workflow reads one", async ({
  editor,
  backend,
}) => {
  test.setTimeout(480_000);
  const workflow = await backend.createWorkflow(backend.workflowName("kept-results"));
  await editor.open(workflow);
  const text = await editor.addOperation("Text Input");
  await text.getByLabel("Text *").fill("ada\ngrace\nlinus");
  const limit = await editor.addOperation("Limit", { resultOf: "Text Input" });
  await limit.getByLabel("Limit *").fill("2");

  // Kept from its card before any execution, which has nothing of it yet.
  await editor.keepFromCard("Limit");
  await expect(editor.result).toContainText("Nothing of it is kept yet.");

  // Each execution that computes it anew adds a version of it, once the service has closed the execution.
  await editor.execute();
  await expect(editor.keptResult("Limit", "2 rows")).toContainText("v1", { timeout: 90_000 });
  await (await editor.openCard("Limit")).getByLabel("Limit *").fill("1");
  await editor.execute();
  await expect(editor.keptResult("Limit", "1 row")).toContainText("v2", { timeout: 90_000 });

  // Its card lists the versions, newest first, starting at the one it shows, and shows the rows of any of them.
  await editor.openResult("Limit", "1 row");
  await expect(editor.versionChoice).toHaveText(/^v2 · 1 row · /);
  await editor.versionChoice.click();
  await expect(editor.page.getByRole("option")).toHaveText([/^v2 · 1 row · /, /^v1 · 2 rows · /]);
  await editor.page.keyboard.press("Escape");
  await editor.chooseVersion("v1");
  await expect(editor.resultCell("grace")).toBeVisible();
  await expect(editor.resultCell("linus")).toBeHidden();

  // The limit as it was at the first version is not computed again: the execution reads that version, and adds none.
  await (await editor.openCard("Limit")).getByLabel("Limit *").fill("2");
  await editor.execute();
  await expect(editor.keptResult("Limit", "2 rows")).toContainText("v1", { timeout: 90_000 });
  await expect.poll(() => backend.executionsClosed(workflow), { timeout: 90_000 }).toBe(true);
  expect(await backend.keptVersions(workflow, "Limit")).toEqual([2, 1]);

  // Another workflow reads a version of it, as it reads a result of its own.
  const reader = await backend.createWorkflow(backend.workflowName("kept-results-reader"));
  await editor.open(reader);
  await editor.putResultVersion(workflow.name, "Limit", "v2");
  const reading = await editor.addOperation("Limit", { version: "Limit v2" });
  await reading.getByLabel("Limit *").fill("5");
  await editor.execute();
  await expect(editor.resultTile("Limit")).toContainText("1 row");
});
