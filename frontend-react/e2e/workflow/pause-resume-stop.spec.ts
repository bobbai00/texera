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

// A UDF that takes half a second over each line, so that an execution of many lines is still going when it is stopped.
const slow = `from pytexera import *
import time

class ProcessTupleOperator(UDFOperatorV2):
    @overrides
    def process_tuple(self, tuple_: Tuple, port: int) -> Iterator[Optional[TupleLike]]:
        time.sleep(0.5)
        yield tuple_
`;

test("user pauses an execution, resumes it, and stops it before it ends", async ({ editor, backend }) => {
  const { page, toolbar, executionState } = editor;
  const workflow = await backend.createWorkflow(backend.workflowName("pause"));
  await editor.open(workflow);
  await editor.addOperator("Text Input");
  // Two hundred lines take the UDF far longer than the test.
  const lines = Array.from({ length: 200 }, (_, line) => `line ${line}`).join("\n");
  await (await editor.select("Text Input")).getByLabel("Text *").fill(lines);
  await editor.addOperator("Python UDF");
  await editor.link("Text Input", "Python UDF");
  await editor.select("Python UDF");
  await editor.openCode("Python UDF");
  await editor.replaceCode("Python UDF", slow);
  await editor.closeCode("Python UDF");
  await editor.saved();

  // Each command goes to the computing unit over its socket, which the gateway lets through for this user.
  await toolbar.getByRole("button", { name: "Execute" }).click();
  // A computing unit that has been idle takes a while to start its workers.
  await expect(executionState).toHaveText("Running", { timeout: 120_000 });
  await toolbar.getByRole("button", { name: "Pause" }).click();
  await expect(executionState).toHaveText("Paused");
  await toolbar.getByRole("button", { name: "Resume" }).click();
  await expect(executionState).toHaveText("Running");
  await toolbar.getByRole("button", { name: "Stop" }).click();
  await expect(executionState).toHaveText("Killed");
  await expect(toolbar.getByRole("button", { name: "Execute" })).toBeEnabled();

  // What the unit recorded of the execution says so too, and why, once the Dashboard Service has closed it.
  await editor.openHistory();
  await page.getByRole("tab", { name: "Executions" }).click();
  const execution = page.getByRole("list", { name: "Executions" }).getByRole("listitem").first();
  await expect(execution).toContainText(/Killed(: killed by the user)? · by texera/);
});
