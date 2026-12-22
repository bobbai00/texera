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

test("user moves and widens the workspace panel, and finds it as they left it", async ({ editor, backend, page }) => {
  const workflow = await backend.createWorkflow(backend.workflowName("panels"));
  await editor.open(workflow);
  // The panel is named by the view it shows: first, what is on the workflow. It is as tall as the canvas, so it moves
  // across.
  const view = "On this workflow";
  const docked = await editor.panelBox(view);

  await editor.movePanel(view, 120, 0);
  await editor.widenPanel(view, 60);
  const moved = { x: docked.x + 120, y: docked.y, width: docked.width + 60 };
  await expect.poll(() => editor.panelBox(view)).toEqual(moved);

  // The browser keeps the panel as the user left it.
  await page.reload();
  await expect.poll(() => editor.panelBox(view)).toEqual(moved);

  // Docked again, the panel goes back to its place, as wide as the user made it.
  await editor
    .panel(view)
    .getByRole("button", { name: `Dock ${view}` })
    .click();
  await expect.poll(() => editor.panelBox(view)).toEqual({ ...docked, width: docked.width + 60 });
});

test("user drags the icons of the workspace rail into another order, and finds them so after reloading", async ({
  editor,
  backend,
  page,
}) => {
  const workflow = await backend.createWorkflow(backend.workflowName("rail"));
  await editor.open(workflow);
  expect(await editor.railOrder()).toEqual(["On this workflow", "Operators", "Versions", "Executions", "Settings"]);

  await editor.dragRailIcon("Settings", "Operators");
  const settingsSecond = ["On this workflow", "Settings", "Operators", "Versions", "Executions"];
  await expect.poll(() => editor.railOrder()).toEqual(settingsSecond);

  await page.reload();
  await expect(editor.canvas).toBeVisible();
  expect(await editor.railOrder()).toEqual(settingsSecond);

  // The rail of a minimized panel is dragged the same way, and the drag does not show the panel. The panel is named by
  // the view it shows, which the drags may have changed.
  await page
    .getByRole("button", { name: /^Minimize (On this workflow|Operators|Versions|Executions|Settings)$/ })
    .click();
  await editor.dragRailIcon("Versions", "Settings");
  await expect
    .poll(() => editor.railOrder())
    .toEqual(["On this workflow", "Versions", "Settings", "Operators", "Executions"]);
  await expect(page.getByRole("tabpanel")).toBeHidden();
});
