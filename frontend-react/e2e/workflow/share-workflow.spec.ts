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

import { reader } from "../support/backend.ts";
import { expect, test } from "../support/fixtures.ts";

// Sharing a workflow by itself, from its row in the list of workflows: no chat is in it. A workflow that a chat made
// is shared by sharing the chat, which e2e/ai/brain-imaging-demo.spec.ts does.
test("user shares a workflow with another user, who finds it among their workflows and changes it, until it is taken back", async ({
  page,
  readerEditor,
  backend,
}) => {
  const workflow = await backend.createWorkflow(backend.workflowName("share"));
  const theirs = readerEditor.page;
  const listedFor = (who: typeof page) =>
    who.getByRole("list", { name: "Workflows" }).getByRole("link", { name: workflow.name, exact: true });

  // Before it is shared the other person does not have it.
  await theirs.goto("workflows");
  await expect(theirs.getByRole("heading", { level: 1, name: "Workflows" })).toBeVisible();
  await expect(listedFor(theirs)).toHaveCount(0);

  await page.goto("workflows");
  await page.getByRole("button", { name: `More actions for ${workflow.name}` }).click();
  await page.getByRole("menuitem", { name: "Share" }).click();
  const dialog = page.getByRole("dialog", { name: `Share ${workflow.name}` });
  const person = dialog.getByRole("list", { name: "People with access" }).getByRole("listitem");

  // An email that no account has is said to be one, and nothing is shared.
  await dialog.getByLabel("Email").fill("nobody-at-all@example.com");
  await dialog.getByRole("button", { name: "Share", exact: true }).click();
  await expect(dialog.getByRole("alert")).toHaveText("No Texera account has the email nobody-at-all@example.com.");

  await dialog.getByLabel("Email").fill(reader.email);
  await dialog.getByRole("combobox", { name: "Access" }).click();
  await page.getByRole("option", { name: "Can edit" }).click();
  await dialog.getByRole("button", { name: "Share", exact: true }).click();
  await expect(person.filter({ hasText: reader.email })).toContainText("Can edit");
  // It was made in no chat, so the dialog names none, and the catalog has the one person it is shared with.
  await expect(dialog).not.toContainText("chat");
  expect((await backend.access("workflows", workflow.wid)).entries).toEqual([
    expect.objectContaining({ privilege: "WRITE", user: expect.objectContaining({ email: reader.email }) }),
  ]);

  // The other person finds it in their list, with no chat it came through, opens it, and changes it.
  await theirs.goto("workflows");
  await expect(listedFor(theirs)).toBeVisible();
  await expect(theirs.getByRole("list", { name: "Workflows" })).not.toContainText("through the chat");
  await listedFor(theirs).click();
  await expect(readerEditor.canvas).toBeVisible({ timeout: 20_000 });
  await readerEditor.addOperator("Limit");
  await readerEditor.saved();
  expect((await backend.workflowContent(workflow)).operators.map(operator => operator.operatorType)).toContain("Limit");

  // The owner takes it back: it is gone from the other's list.
  await dialog.getByRole("button", { name: `Remove ${reader.email}` }).click();
  await expect(person.filter({ hasText: reader.email })).toHaveCount(0);
  await theirs.goto("workflows");
  await expect(theirs.getByRole("heading", { level: 1, name: "Workflows" })).toBeVisible();
  await expect(listedFor(theirs)).toHaveCount(0);
});
