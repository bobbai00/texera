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

/** What comes with Texera: Default, which brings Python, and the environments operators need, each based on it. */
const builtins = ["Default", "Plotting", "Scikit-learn", "Hugging Face", "Reddit"];

test.describe("environments", () => {
  test("someone makes an environment on Default, which the builder builds, adds a version and deletes it", async ({
    page,
    backend,
    appKind,
  }) => {
    test.skip(appKind !== "react", "The Angular app's page shows no versions or builds: the next scenario is its own.");
    // The first environment based on Default waits for Default's build, minutes on a new stack; then seconds.
    test.setTimeout(8 * 60_000);
    const name = backend.datasetName("environment");
    // Built-ins are in no project, and a list in a project holds only what is in it.
    await backend.workInNoProject();

    await page.goto("environments");
    const list = page.getByRole("list", { name: "Environments" });
    for (const builtin of builtins) await expect(list.getByRole("link", { name: builtin, exact: true })).toBeVisible();

    await page.getByRole("button", { name: "New environment" }).click();
    const dialog = page.getByRole("dialog", { name: "New environment" });
    await dialog.getByRole("textbox", { name: "Name" }).fill(name);
    await dialog.getByRole("textbox", { name: "Packages it adds" }).fill("tabulate==0.9.0");
    await dialog.getByRole("button", { name: "Create" }).click();

    await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
    await expect(page.getByRole("link", { name: /^Default, version \d+$/ })).toBeVisible();
    const cpu = page.getByRole("list", { name: "Builds" }).getByRole("listitem", { name: /^CPU · / });
    await expect(cpu).toContainText("Ready", { timeout: 6 * 60_000 });
    await cpu.getByText(/^Python 3\.\d+\.\d+, \d+ packages/).click();
    const runsWith = cpu.getByRole("list", { name: "Packages it runs with" });
    await expect(runsWith.getByText("tabulate==0.9.0", { exact: true })).toBeVisible();
    // What Default brings comes with it.
    await expect(runsWith.getByText(/^pandas==/)).toBeVisible();

    await page.getByRole("button", { name: "New version" }).click();
    const newVersion = page.getByRole("dialog", { name: `New version of ${name}` });
    await newVersion.getByRole("textbox", { name: "Packages it adds" }).fill("tabulate==0.9.0\nwcwidth==0.2.13");
    await newVersion.getByRole("button", { name: "Add version" }).click();
    await expect(page.getByRole("heading", { name: "Version 2, the newest" })).toBeVisible();
    await expect(page.getByRole("list", { name: "Packages it adds" }).getByText("wcwidth==0.2.13")).toBeVisible();
    await expect(cpu).toContainText("Ready", { timeout: 2 * 60_000 });
    expect((await backend.environmentNamed(name))?.latest).toMatchObject({
      vno: 2,
      requirements: ["tabulate==0.9.0", "wcwidth==0.2.13"],
    });

    await page.getByRole("button", { name: `More actions for ${name}` }).click();
    await page.getByRole("menuitem", { name: "Delete" }).click();
    await page
      .getByRole("dialog", { name: `Delete ${name}?` })
      .getByRole("button", { name: "Delete" })
      .click();
    await expect(page.getByRole("heading", { level: 1, name: "Environments" })).toBeVisible();
    await expect(list.getByRole("link", { name, exact: true })).toBeHidden();
    expect(await backend.environmentNamed(name)).toBeUndefined();
  });

  test("someone keeps an environment on the Environments page of the Angular app, in the catalog", async ({
    page,
    backend,
    appKind,
  }) => {
    test.skip(appKind !== "angular", "The React app's pages are the scenario before.");
    const name = backend.datasetName("environment");

    await page.goto("/user/python-venv");
    await page.getByRole("button", { name: "Create Environment" }).click();
    // ng-zorro's dialogs have no accessible name, so they are told apart by their text.
    const dialog = page.getByRole("dialog").filter({ hasText: "Python Environment" });
    await dialog.getByPlaceholder("Environment Name").fill(name);
    // The button that adds a package shows only an icon.
    await dialog.locator(".add-btn button").click();
    await dialog.getByPlaceholder("Package Name").fill("tabulate");
    await dialog.getByPlaceholder("Package Version").fill("0.9.0");
    await dialog.getByRole("button", { name: "Save" }).click();

    // The page lists the user's own environments, not those that come with Texera.
    const names = page.locator(".python-env-name");
    const item = page.locator("li.python-env-page-item").filter({ hasText: name });
    await expect(item).toBeVisible();
    for (const builtin of builtins) await expect(names.getByText(builtin, { exact: true })).toHaveCount(0);
    await expect
      .poll(async () => (await backend.environmentNamed(name))?.latest)
      .toMatchObject({ vno: 1, requirements: ["tabulate==0.9.0"] });

    // Changing its packages makes a version of it.
    await item.click();
    await dialog.getByPlaceholder("Package Version").fill("0.8.10");
    await dialog.getByRole("button", { name: "Save" }).click();
    await expect
      .poll(async () => (await backend.environmentNamed(name))?.latest)
      .toMatchObject({ vno: 2, requirements: ["tabulate==0.8.10"] });

    // ng-zorro's icon names itself by its type, over the label the page gives it.
    await item.getByRole("button", { name: "delete", exact: true }).click();
    await page
      .getByRole("dialog")
      .filter({ hasText: `Delete environment "${name}"?` })
      .getByRole("button", { name: "Delete" })
      .click();
    await expect(item).toBeHidden();
    expect(await backend.environmentNamed(name)).toBeUndefined();
  });
});
