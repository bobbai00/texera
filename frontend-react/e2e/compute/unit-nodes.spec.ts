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

// Each worker of the source says the name of the pod it runs in, which is its node's.
const hosts = `from pytexera import *
import socket

class GenerateOperator(UDFSourceOperator):
    @overrides
    def produce(self) -> Iterator[Optional[Union[TupleLike, TableLike]]]:
        yield {"host": socket.gethostname()}
`;

test.describe("a computing unit of several nodes", () => {
  test.skip(process.env.E2E_UNIT !== "kubernetes", "Only a deployment on Kubernetes makes a unit of several nodes.");
  // Three pods start, and each node runs Default's build, which every pod of the unit has mounted.
  test.describe.configure({ timeout: 10 * 60_000 });

  test("spreads the workers of an operator across its main node and its worker nodes", async ({
    editor,
    backend,
    page,
  }) => {
    const unit = await backend.startUnitWithWorkers(backend.workflowName("nodes"), 2);
    try {
      // The unit's list says how many nodes it has, and each one's pod runs.
      await page.goto("computing-units");
      const item = page
        .getByRole("list", { name: "Computing units" })
        .getByRole("listitem")
        .filter({ hasText: unit.name });
      await item.getByRole("button", { name: "3 nodes" }).click();
      const nodes = page.getByRole("table", { name: "Nodes" });
      await expect(nodes.getByRole("row")).toHaveCount(4);
      await expect(nodes.getByRole("row").filter({ hasText: "Running" })).toHaveCount(3);
      await page.keyboard.press("Escape");

      const workflow = await backend.createWorkflow(backend.workflowName("nodes"));
      await editor.open(workflow);
      await editor.addOperator("1-out Python UDF");
      const source = await editor.select("1-out Python UDF");
      await editor.openCode("1-out Python UDF");
      await editor.replaceCode("1-out Python UDF", hosts);
      await editor.closeCode("1-out Python UDF");
      await source.getByLabel("Worker count *").fill("3");
      const columns = source.getByRole("list", { name: "Columns" });
      await columns.locator("xpath=..").getByRole("button", { name: "Add" }).click();
      await columns.getByLabel("Attribute Name *").fill("host");
      await editor.choose(columns.getByRole("combobox", { name: "Attribute Type *" }), "string");
      await editor.keepResult("1-out Python UDF");
      await editor.choose(page.getByRole("combobox", { name: "Computing unit" }), unit.name);

      await editor.execute();

      await expect(editor.operator("1-out Python UDF")).toContainText(/Completed.*3 rows/);
      await editor.openResult("1-out Python UDF", "3 rows");
      // Worker i runs on node i of the three, in the order the cluster lists them: one on each.
      for (const host of [
        `computing-unit-${unit.cuid}`,
        `computing-unit-${unit.cuid}-worker-1`,
        `computing-unit-${unit.cuid}-worker-2`,
      ]) {
        await expect(editor.resultCell(host)).toBeVisible();
      }
    } finally {
      await backend.terminateUnit(unit.cuid);
    }
  });
});
