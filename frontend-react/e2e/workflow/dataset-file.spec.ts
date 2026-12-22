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

import { textFile } from "../support/backend.ts";
import { expect, test } from "../support/fixtures.ts";

test("user puts a version of a dataset on a workflow, has an operation read one of its files, and executes it", async ({
  editor,
  backend,
}) => {
  const dataset = await backend.createDataset(backend.datasetName("scan"));
  await backend.uploadFile(dataset, textFile("flowers.csv", "species,sepal_length\nsetosa,5.1\nvirginica,6.3\n"));
  await backend.uploadFile(dataset, textFile("trees.csv", "species,height\noak,20\n"));
  await backend.createVersion(dataset, "flowers");
  const workflow = await backend.createWorkflow(backend.workflowName("scan"));
  await editor.open(workflow);

  // The version is picked from the user's datasets, and stands on the canvas, where it opens what the catalog says of
  // it, with a link to the dataset at that version.
  await editor.putVersion(dataset.name, "v1 - flowers");
  await editor.showAll();
  await editor.version(dataset.name, "v1 - flowers").click();
  const about = editor.page.getByRole("dialog", { name: dataset.name });
  await expect(about.getByRole("link", { name: "Open" })).toHaveAttribute(
    "href",
    new RegExp(`/datasets/${dataset.did}\\?version=\\d+$`)
  );
  await editor.page.keyboard.press("Escape");
  await expect(about).toBeHidden();

  // An operation reads one of its files, chosen where the operation is added, and its card says which.
  const scan = await editor.addOperation("CSV File Scan", {
    version: `${dataset.name} v1 - flowers`,
    file: "flowers.csv",
  });
  await expect(scan.getByRole("region", { name: "Reads" })).toContainText("flowers.csv");

  // The operation after it is offered the columns of the file.
  const limit = await editor.addOperation("Limit", { resultOf: "CSV File Scan" });
  await limit.getByLabel("Limit *").fill("1");
  const projection = await editor.addOperation("Projection", { resultOf: "Limit" });
  await projection.getByRole("button", { name: "Add" }).click();
  const attribute = projection.getByRole("list", { name: "Attributes" }).getByRole("combobox", { name: "Attribute *" });
  await expect.poll(() => editor.options(attribute)).toEqual(["species", "sepal_length"]);
  await editor.choose(attribute, "species");
  await editor.keepResult("Projection");

  await editor.execute();

  await expect(editor.resultTile("CSV File Scan")).toContainText("2 rows");
  await editor.openResult("Projection", "1 row");
  await expect(editor.resultCell("setosa")).toBeVisible();
  await expect(editor.resultCell("virginica")).toBeHidden();

  // The scan reads the file from the version on the workflow.
  await editor.saved();
  const saved = await backend.workflowContent(workflow);
  const scanned = saved.operations.find(operation => operation.operatorType === "CSVFileScan");
  expect(saved.reads).toContainEqual(
    expect.objectContaining({
      resource: saved.versions[0]?.id,
      operation: scanned?.id,
      port: "setting:fileName",
      file: "flowers.csv",
    })
  );
});
