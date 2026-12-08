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

test("user executes part of a workflow, and still sees what an earlier execution kept of the rest until it changes", async ({
  editor,
  backend,
}) => {
  test.setTimeout(240_000);
  const workflow = await backend.createWorkflow(backend.workflowName("earlier-results"));
  await editor.open(workflow);
  await editor.addOperator("Text Input");
  await (await editor.select("Text Input")).getByLabel("Text *").fill("ada\ngrace\nlinus");
  await editor.addOperator("Limit");
  await editor.link("Text Input", "Limit");
  await (await editor.select("Limit")).getByLabel("Limit *").fill("2");
  await editor.keepResult("Limit");
  await editor.execute();
  await expect(editor.resultChip("Limit", "2 rows")).toBeVisible();

  // Executed up to the text input, the next execution leaves the limit out. The limit and what it reads are as they
  // were, so the rows the earlier execution kept of it still hold: its chip stays, as an earlier execution's.
  await editor.select("Text Input");
  const upTo = editor.operator("Text Input").getByRole("button", { name: "Execute up to Text Input" });
  // It can be pressed once the execution before has ended.
  await expect(upTo).not.toHaveAttribute("aria-disabled", "true", { timeout: 60_000 });
  await upTo.click();
  const earlier = editor.earlierResultChip("Limit", "2 rows");
  await expect(earlier).toBeVisible({ timeout: 120_000 });
  await expect(editor.resultChip("Limit", "2 rows")).toBeHidden();

  // It shows the rows that execution kept.
  await earlier.click();
  await expect(editor.execution.getByRole("tab", { name: "Result" })).toHaveAttribute("aria-selected", "true");
  await expect(editor.resultCell("ada")).toBeVisible();
  await expect(editor.resultCell("grace")).toBeVisible();
  await expect(editor.resultCell("linus")).toBeHidden();

  // A change to the limit makes them no longer hold, and the chip goes.
  await (await editor.select("Limit")).getByLabel("Limit *").fill("1");
  await expect(earlier).toBeHidden({ timeout: 30_000 });
});
