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

import { AngularApp } from "../support/apps/angular-app.ts";
import { type FilePayload, gateway, type Workflow } from "../support/backend.ts";
import { expect, test } from "../support/fixtures.ts";

// The notebook migration tool asks a model through LiteLLM, which takes the model's key from ANTHROPIC_API_KEY when
// the stack starts. This test reads it too, to know that there is a model to ask.
test.skip(
  !process.env.ANTHROPIC_API_KEY,
  "The tool needs a model: start the stack and run the tests with ANTHROPIC_API_KEY"
);
// Only the Angular app has the tool. It finds the user signed in on the React app's origin only.
test.skip(
  ({ baseURL }) => new URL(baseURL!).origin !== new URL(gateway).origin,
  "The React app runs on another origin than the Angular app, such as a dev server's"
);
// The model turns every cell into operators in one long answer.
test.setTimeout(300_000);

/** The model bin/single-node/litellm-config.yaml lists, by the id the tool names it by. */
const model = "claude-haiku-4.5";

/** A Python notebook of code cells, as Jupyter saves one. */
function notebook(name: string, cells: string[]): FilePayload {
  const content = {
    cells: cells.map(source => ({ cell_type: "code", execution_count: null, metadata: {}, outputs: [], source })),
    metadata: {
      kernelspec: { display_name: "Python 3", language: "python", name: "python3" },
      language_info: { name: "python" },
    },
    nbformat: 4,
    nbformat_minor: 5,
  };
  return { name, mimeType: "application/x-ipynb+json", buffer: Buffer.from(JSON.stringify(content)) };
}

test("user has the AI make a workflow of a Jupyter notebook, and opens the notebook beside it", async ({
  page,
  backend,
}) => {
  // Cells that read no data, each a step of its own.
  const cells = ["numbers = list(range(10))", "evens = [n for n in numbers if n % 2 == 0]", "print(sum(evens))"];
  const name = backend.workflowName("notebook");
  const angularApp = new AngularApp(page);
  await angularApp.generateWorkflowFromNotebook(notebook(`${name}.ipynb`, cells), model);

  // Once the model has made it, the workflow is saved under the notebook's name and opens in the workspace.
  await expect(page).toHaveURL(/\/user\/workflow\/\d+/, { timeout: 240_000 });
  const workflow: Workflow = {
    wid: Number(new URL(page.url()).pathname.split("/").at(-1)),
    name: `${name}_GENERATED_BY_LLM`,
  };
  const { operators } = await backend.workflowContent(workflow);
  expect(operators.length).toBeGreaterThan(0);
  // The notebook is kept with it, with which cells each operator came from.
  const kept = await backend.notebookOf(workflow);
  expect(kept.exists).toBe(true);
  expect(JSON.stringify(kept.notebook)).toContain(cells[1]);

  // Jupyter, which the browser reaches on its own port, shows the notebook beside the workflow.
  const jupyter = await angularApp.openNotebook();
  await expect(jupyter.getByText(cells[1]).first()).toBeVisible({ timeout: 60_000 });
});
