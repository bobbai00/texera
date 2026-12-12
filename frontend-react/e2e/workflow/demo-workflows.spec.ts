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

import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { WorkflowEditor } from "../support/apps/workflow-editor.ts";
import { Backend } from "../support/backend.ts";
import { signedIn, test } from "../support/fixtures.ts";

// The workflows of the demos in bin/texera-2-0/examples, as their load.py made them: each one, opened in the editor
// and executed on its owner's unit, completes, with no model to ask. Their Python executes in the environment each
// operator names, or in Default: the UDF of Neuron-finder's workflow loads a model saved with joblib, which the
// Scikit-learn environment has and Default does not, and load.py gives that UDF Scikit-learn.
//
// It needs the demos, which examples/brain-imaging/load.py and examples/diabetes/load.py load; without them it is
// skipped.

const examples = fileURLToPath(new URL("../../../bin/texera-2-0/examples/", import.meta.url));

/** The names of a demo's workflows, as the files of its workflows/ folder hold them. */
function workflowNames(demo: string): string[] {
  const folder = `${examples}${demo}/workflows/`;
  return readdirSync(folder)
    .filter(file => file.endsWith(".json"))
    .sort()
    .map(file => (JSON.parse(readFileSync(folder + file, "utf8")) as { name: string }).name);
}

// On a deployment others can reach, they have passwords of its own (bin/texera-2-0/aws/deploy.sh demo).
const bob = { username: "bob", password: process.env.TEXERA_BOB_PASSWORD ?? "bob-password" };
const alice = { username: "alice", password: process.env.TEXERA_ALICE_PASSWORD ?? "alice-password" };

// Each demo's workflows are its owner's (OWNER in its load.py).
const demos = [
  { demo: "brain-imaging", owner: bob },
  { demo: "diabetes", owner: alice },
];

for (const { demo, owner } of demos) {
  test(`the ${demo} demo's workflows each execute to their end on their owner's unit`, async ({
    browser,
    playwright,
    baseURL,
  }) => {
    // A unit that is new fetches the builds of the environments first, and each workflow executes in turn.
    test.setTimeout(20 * 60_000);
    const names = workflowNames(demo);
    const theirs = await Backend.signIn(playwright.request, owner).catch(() => undefined);
    test.skip(!theirs, `The demo's people are not there: run bin/texera-2-0/examples/${demo}/load.py first`);
    const workflows = await theirs!.workflowsNamed(names);
    test.skip(
      workflows.length < names.length,
      `The demo's workflows are not there: run bin/texera-2-0/examples/${demo}/load.py first`
    );
    // load.py gives the owner a unit to execute on, and somewhere to keep results; a stack it has not gets them here.
    await theirs!.ensureComputingUnit({ unlessAny: true });
    await theirs!.ensureWarehouse();

    const context = await browser.newContext({
      baseURL,
      viewport: { width: 1600, height: 1000 },
      storageState: signedIn(baseURL!, theirs!.token),
    });
    try {
      const editor = new WorkflowEditor(await context.newPage());
      for (const workflow of workflows) {
        await test.step(workflow.name, async () => {
          await editor.open(workflow);
          await editor.execute();
        });
      }
    } finally {
      await context.close();
    }
  });
}
