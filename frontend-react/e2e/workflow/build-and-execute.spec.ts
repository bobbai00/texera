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

test("user builds a workflow, is offered each operation's input columns, and executes it", async ({
  editor,
  backend,
}) => {
  const workflow = await backend.createWorkflow(backend.workflowName("build"));
  await editor.open(workflow);
  const execute = editor.toolbar.getByRole("button", { name: "Execute" });

  // An operation that lacks something it needs cannot be executed.
  const text = await editor.addOperation("Text Input");
  await expect(execute).toBeDisabled();
  await text.getByLabel("Text *").fill("ada\ngrace\nlinus");
  await expect(execute).toBeEnabled();

  // The compiling service says which columns reach the filter, which reads the text input's result: the one it puts
  // out.
  const filter = await editor.addOperation("Filter", { resultOf: "Text Input" });
  await filter.getByRole("button", { name: "Add" }).click();
  const predicate = filter.getByRole("list", { name: "Predicates *" }).getByRole("listitem");
  const attribute = predicate.getByRole("combobox", { name: "Attribute *" });
  await expect.poll(() => editor.options(attribute)).toEqual(["line"]);
  await editor.choose(attribute, "line");
  await editor.choose(predicate.getByRole("combobox", { name: "Condition *" }), "!=");
  await predicate.getByLabel("Value").fill("linus");
  await editor.keepResult("Filter");

  // Renaming the column upstream reaches the filter: it is offered the new name, and told its own is gone.
  await (await editor.openCard("Text Input")).getByLabel("Attribute Name *").fill("name");
  await editor.openCard("Filter");
  await expect.poll(() => editor.options(attribute)).toEqual(["line", "name"]);
  await expect(filter.getByRole("alert")).toBeVisible();
  await expect(execute).toBeDisabled();
  await editor.choose(attribute, "name");
  await expect(filter.getByRole("alert")).toBeHidden();

  await editor.execute();

  // Each result's tile says how many rows it has; the filter's, which was kept, opens them.
  await expect(editor.resultTile("Text Input")).toContainText("3 rows");
  await editor.openResult("Filter", "2 rows");
  await expect(editor.resultCell("ada")).toBeVisible();
  await expect(editor.resultCell("grace")).toBeVisible();
  await expect(editor.resultCell("linus")).toBeHidden();

  // What was built is saved, by the shared editing service: the filter reads the text input's result.
  await editor.saved();
  const saved = await backend.workflowContent(workflow);
  const [textInput, filtered] = ["TextInput", "Filter"].map(type =>
    saved.operations.find(o => o.operatorType === type)
  );
  expect(saved.operations).toHaveLength(2);
  expect(saved.reads).toMatchObject([
    { resource: `${textInput?.id}:output-0`, operation: filtered?.id, port: "input-0" },
  ]);
});
