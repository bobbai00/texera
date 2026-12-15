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

import type { WorkflowEditor } from "../support/apps/workflow-editor.ts";
import { expect, test } from "../support/fixtures.ts";

// A UDF that adds the version of a package that Default does not bring.
const tabulating = `from pytexera import *
import tabulate

class ProcessTupleOperator(UDFOperatorV2):
    @overrides
    def process_tuple(self, tuple_: Tuple, port: int) -> Iterator[Optional[TupleLike]]:
        tuple_["tabulate"] = tabulate.__version__
        yield tuple_
`;

// A UDF that adds how many letters each line has.
const counting = `from pytexera import *

class ProcessTupleOperator(UDFOperatorV2):
    @overrides
    def process_tuple(self, tuple_: Tuple, port: int) -> Iterator[Optional[TupleLike]]:
        tuple_["letters"] = len(tuple_["line"])
        yield tuple_
`;

// A UDF that tries to write where its unit has the builds of environments: at their root, and inside the build it
// runs in. It adds what came of each try, and whether its own Python is one of those builds.
const writing = `from pytexera import *
import errno
import os
import sys

class ProcessTupleOperator(UDFOperatorV2):
    @overrides
    def process_tuple(self, tuple_: Tuple, port: int) -> Iterator[Optional[TupleLike]]:
        builds = "/var/lib/texera/environments"
        tries = []
        for folder in (builds, sys.prefix):
            try:
                with open(os.path.join(folder, "written-by-a-udf"), "w") as file:
                    file.write("x")
                tries.append("written")
            except OSError as refused:
                tries.append(errno.errorcode.get(refused.errno, str(refused.errno)))
        runs_in_a_build = sys.prefix.startswith(builds + "/")
        tuple_["wrote"] = ", ".join(tries) + "; in a build: " + str(runs_in_a_build)
        yield tuple_
`;

/** Puts lines of text, then a Python UDF with `code` that adds `column` of `type`, on the canvas. */
async function addUdf(editor: WorkflowEditor, lines: string, code: string, column: string, type: string) {
  await editor.addOperator("Text Input");
  await (await editor.select("Text Input")).getByLabel("Text *").fill(lines);
  await editor.addOperator("Python UDF");
  await editor.link("Text Input", "Python UDF");
  const udf = await editor.select("Python UDF");
  await editor.openCode("Python UDF");
  await editor.replaceCode("Python UDF", code);
  await editor.closeCode("Python UDF");
  const columns = udf.getByRole("list", { name: "Extra output column(s)" });
  await columns.locator("xpath=..").getByRole("button", { name: "Add" }).click();
  await columns.getByLabel("Attribute Name *").fill(column);
  await editor.choose(columns.getByRole("combobox", { name: "Attribute Type *" }), type);
  return udf;
}

test.describe("Python environments", () => {
  // The computing unit has no Python of its own: it runs the builds of the environment each operator runs in, which
  // it has mounted from the file space, and the first run on a new stack waits for Default's build.
  test.describe.configure({ timeout: 10 * 60_000 });

  test("a Python UDF runs in the environment picked on its card, which brings the package it imports", async ({
    editor,
    backend,
    page,
  }) => {
    const environment = await backend.createBuiltEnvironment(backend.datasetName("tabulate"), ["tabulate==0.9.0"]);
    const workflow = await backend.createWorkflow(backend.workflowName("environment"));
    await editor.open(workflow);
    const udf = await addUdf(editor, "ada", tabulating, "tabulate", "string");

    // Without a pick it runs in Default, which has no tabulate.
    const picker = udf.getByRole("combobox", { name: "Environment" });
    await expect(picker).toHaveText("Default");
    await editor.execute("Failed");

    await editor.select("Python UDF");
    await editor.choose(picker, environment.name);
    await editor.keepResult("Python UDF");
    await editor.execute();
    await expect(editor.operator("Python UDF")).toContainText(/Completed1 → 1 row/);
    await editor.openResult("Python UDF", "1 row");
    await expect(editor.resultCell("0.9.0")).toBeVisible();

    // The next execution runs in the environment's newest version, which brings another tabulate. Its build is
    // another, so the result the last execution kept is not reused: the UDF takes its row again.
    await backend.addBuiltVersion(environment.rid, ["tabulate==0.8.10"]);
    await editor.execute();
    await expect(editor.operator("Python UDF")).toContainText(/Completed1 → 1 row/);
    await editor.openResult("Python UDF", "1 row");
    await expect(editor.resultCell("0.8.10")).toBeVisible();

    // Each execution says what the UDF ran in, newest first: the second version, the first, each linked to its page,
    // and Default.
    await editor.openHistory();
    await page.getByRole("tab", { name: "Executions" }).click();
    const executions = page.getByRole("list", { name: "Executions" }).getByRole("listitem");
    await expect(executions).toHaveCount(3);
    const ranIn = async (execution: number) => {
      await executions.nth(execution).getByRole("button", { name: "Statistics" }).click();
      return executions
        .nth(execution)
        .getByRole("table", { name: "Statistics" })
        .getByRole("row")
        .filter({ hasText: "Python UDF" });
    };
    for (const [execution, version] of [
      [0, 2],
      [1, 1],
    ]) {
      // The app may be served under a path of its own, such as /alpha/.
      await expect(
        (await ranIn(execution)).getByRole("link", { name: `${environment.name} v${version}` })
      ).toHaveAttribute("href", new RegExp(`/environments/${environment.rid}\\?version=${version}$`));
    }
    await expect(await ranIn(2)).toContainText(/Default v\d+/);
  });

  test("a Python UDF cannot change the builds its unit runs, which the unit has read-only", async ({
    editor,
    backend,
  }) => {
    const workflow = await backend.createWorkflow(backend.workflowName("read-only-builds"));
    await editor.open(workflow);
    await addUdf(editor, "ada", writing, "wrote", "string");
    await editor.keepResult("Python UDF");

    await editor.execute();
    await expect(editor.operator("Python UDF")).toContainText(/Completed1 → 1 row/);
    await editor.openResult("Python UDF", "1 row");
    // Refused by the mount itself, a read-only file system (EROFS), at the root of the builds and inside the build
    // the UDF runs in: not by a file's mode, which the account a unit runs as could change.
    await expect(editor.resultCell("EROFS, EROFS; in a build: True")).toBeVisible();
  });

  test("a bar chart runs in Plotting, the environment it needs", async ({ editor, backend }) => {
    const workflow = await backend.createWorkflow(backend.workflowName("plotting"));
    await editor.open(workflow);
    await addUdf(editor, "ada\ngrace", counting, "letters", "integer");
    await editor.addOperator("Bar Chart");
    await editor.link("Python UDF", "Bar Chart");

    const chart = await editor.select("Bar Chart");
    await editor.choose(chart.getByRole("combobox", { name: "Value Column *" }), "letters");
    await editor.choose(chart.getByRole("combobox", { name: "Fields *" }), "line");
    await expect(chart.getByRole("combobox", { name: "Environment" })).toHaveText("Plotting, which it needs");

    await editor.execute();
    await expect(editor.operator("Bar Chart")).toContainText(/Completed2 → 1 row/);
  });
});
