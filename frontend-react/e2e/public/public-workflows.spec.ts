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

import type { Page } from "@playwright/test";
import { Backend, reader } from "../support/backend.ts";
import { expect, test } from "../support/fixtures.ts";

/** The row of a workflow on the Workflows page, in either view. */
const rowOf = (page: Page, name: string) =>
  page.getByRole("list", { name: "Workflows" }).getByRole("listitem").filter({ hasText: name });

/** What the page of a public workflow says to whoever it is not shared with. */
const publicCopy = "The public copy, as its owner shows it to everyone.";

// A public workflow is on everyone's Workflows page, beside what is theirs, and the filter above the list narrows it
// to the public ones or to the others. Whoever it is not shared with opens its public copy at its one address: a user
// to look at and to copy, a guest to look at.
test("user makes a workflow public, after which another user finds it under Public and copies it, and a guest looks inside it", async ({
  editor,
  readerEditor,
  backend,
  browser,
  baseURL,
  viewport,
  playwright,
}) => {
  const { page } = editor;
  const workflow = await backend.createWorkflow(backend.workflowName("public"));
  await editor.open(workflow);
  await editor.addOperator("Text Input");
  await (await editor.select("Text Input")).getByLabel("Text *").fill("ada");
  await editor.saved();

  // Made public from its sharing, it says so in the list, and is under "Public", not under "Private".
  await page.goto("workflows");
  const row = rowOf(page, workflow.name);
  await expect(row).toContainText("Private");
  await row.getByRole("button", { name: `More actions for ${workflow.name}` }).click();
  await page.getByRole("menuitem", { name: "Share" }).click();
  const visibility = page.getByRole("dialog").getByRole("checkbox", { name: /Public/ });
  await visibility.click();
  // The box shows what was asked for at once, and takes no click until the server has made it so.
  await expect(visibility).toBeChecked();
  await expect(visibility).toBeEnabled();
  await page.keyboard.press("Escape");
  await expect(row).toContainText("Public");
  await page.getByRole("radio", { name: "Private" }).click();
  await expect(row).toHaveCount(0);
  await page.getByRole("radio", { name: "Public" }).click();
  await expect(row).toContainText("Public");

  // The same list as cards, with the same menu on each.
  await page.getByRole("radio", { name: "Cards" }).click();
  await expect(row).toContainText("Public");
  await expect(row.getByRole("button", { name: `More actions for ${workflow.name}` })).toBeVisible();

  // Another user finds it under "Public", the newest there, and opens its public copy, whose operators open to read.
  const theirs = readerEditor.page;
  await theirs.goto("workflows");
  await theirs.getByRole("radio", { name: "Public" }).click();
  await rowOf(theirs, workflow.name).getByRole("link", { name: workflow.name, exact: true }).click();
  await expect(theirs.getByRole("heading", { level: 1, name: workflow.name })).toBeVisible({ timeout: 20_000 });
  await expect(theirs.getByText(publicCopy)).toBeVisible();
  const text = (await readerEditor.select("Text Input")).getByLabel("Text *");
  await expect(text).toHaveValue("ada");
  await expect(text).toBeDisabled();

  // They copy it into a workflow of their own, which opens in its editor.
  await theirs.getByRole("button", { name: "Make a copy" }).click();
  await expect(theirs).not.toHaveURL(new RegExp(`/workflows/${workflow.wid}$`));
  await expect(readerEditor.toolbar).toBeVisible({ timeout: 20_000 });
  await expect(readerEditor.operator("Text Input")).toBeVisible();
  const copy = Number(/\/workflows\/(\d+)$/.exec(theirs.url())![1]);
  const asReader = await Backend.signIn(playwright.request, reader);
  try {
    await asReader.deleteWorkflow({ wid: copy, name: "" });
  } finally {
    await asReader.dispose();
  }

  // A guest finds it on the same page, looks inside it, and is offered to sign in to copy it. A new context starts
  // with what the tests' contexts do, the admin signed in, unless it is told to start signed out.
  const guest = await browser.newContext({ baseURL, viewport, storageState: { cookies: [], origins: [] } });
  try {
    const anyone = await guest.newPage();
    await anyone.goto("workflows");
    await expect(anyone.getByRole("link", { name: "Sign in", exact: true })).toBeVisible();
    await expect(anyone.getByRole("radio", { name: "Private" })).toHaveCount(0);
    await rowOf(anyone, workflow.name).getByRole("link", { name: workflow.name, exact: true }).click();
    await expect(anyone.getByRole("heading", { level: 1, name: workflow.name })).toBeVisible({ timeout: 20_000 });
    await expect(anyone.getByText(publicCopy)).toBeVisible();
    await expect(anyone.getByRole("link", { name: "Sign in to make a copy" })).toBeVisible();
  } finally {
    await guest.close();
  }
});
