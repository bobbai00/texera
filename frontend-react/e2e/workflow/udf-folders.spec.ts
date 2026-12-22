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
import { Backend, type Dataset, type Model, reader, textFile } from "../support/backend.ts";
import { expect, test } from "../support/fixtures.ts";

// A UDF that answers each line it is given with what it finds in the folders of the versions its parameters name:
// `data`, a version of a dataset, and `weights`, a version of a model. The engine hands each as the directory the
// version is in, in the computing unit's folder of the file space. `file` and `elsewhere` are plain text: the path of
// a file of the version `data` names, and of a file of a version that no parameter names.
const reading = `from pytexera import *
import errno
import os

class ProcessTupleOperator(UDFOperatorV2):
    @overrides
    def open(self) -> None:
        self.data = self.UiParameter(name="data", type=AttributeType.STRING, value=Resource.DATASET).value
        self.weights = self.UiParameter(name="weights", type=AttributeType.STRING, value=Resource.MODEL).value
        self.file = self.UiParameter(name="file", type=AttributeType.STRING).value
        self.elsewhere = self.UiParameter(name="elsewhere", type=AttributeType.STRING).value

    def text(self, *path) -> str:
        with open(os.path.join(*path)) as file:
            return file.read().strip()

    def add(self, folder: str) -> None:
        with open(os.path.join(folder, "added.txt"), "w") as file:
            file.write("added")

    def append(self, path: str) -> None:
        with open(path, "a") as file:
            file.write("added")

    def writes(self) -> str:
        labels = os.path.join(self.data, "labels.csv")
        tries = []
        for attempt in (
            lambda: self.add(self.data),
            lambda: self.add(self.weights),
            lambda: os.chmod(labels, 0o644),
            lambda: os.remove(labels),
            lambda: self.append(labels),
        ):
            try:
                attempt()
                tries.append("done")
            except OSError as refused:
                tries.append(errno.errorcode.get(refused.errno, str(refused.errno)))
        return ", ".join(tries)

    def document(self, path: str) -> str:
        try:
            return DatasetFileDocument(path).read_file().read().decode().strip()
        except ValueError as refused:
            # Said without the version's path, which is long: a cell of a result shows a hundred characters.
            said = str(refused).split(". ")[0]
            return "refused: " + said.replace("Dataset version " + os.path.dirname(path) + " ", "this version ")

    def answer(self, question: str) -> str:
        if question == "dataset folder":
            return self.data
        if question == "dataset files":
            return ", ".join(sorted(os.listdir(self.data)))
        if question == "dataset text":
            return self.text(self.data, "labels.csv")
        if question == "nested text":
            return self.text(self.data, "raw", "notes.txt")
        if question == "model folder":
            return self.weights
        if question == "model files":
            return ", ".join(sorted(os.listdir(self.weights)))
        if question == "model text":
            return self.text(self.weights, "weights.txt")
        if question == "write":
            return self.writes()
        if question == "document":
            return self.document(self.file)
        return self.document(self.elsewhere)

    @overrides
    def process_tuple(self, tuple_: Tuple, port: int) -> Iterator[Optional[TupleLike]]:
        tuple_["line"] = tuple_["line"] + ": " + self.answer(tuple_["line"])
        yield tuple_
`;

// A UDF that says where the model version its parameter names is, and what it finds there.
const readingWeights = `from pytexera import *
import os

class ProcessTupleOperator(UDFOperatorV2):
    @overrides
    def open(self) -> None:
        self.weights = self.UiParameter(name="weights", type=AttributeType.STRING, value=Resource.MODEL).value

    @overrides
    def process_tuple(self, tuple_: Tuple, port: int) -> Iterator[Optional[TupleLike]]:
        if tuple_["line"] == "folder":
            tuple_["line"] = "folder: " + self.weights
        else:
            with open(os.path.join(self.weights, "weights.txt")) as file:
                tuple_["line"] = "text: " + file.read().strip()
        yield tuple_
`;

// A UDF that says whether a folder it is told of is there. `attempt` only makes each execution a new one, which
// reuses no result an earlier one kept.
const probing = `from pytexera import *
import os

class ProcessTupleOperator(UDFOperatorV2):
    @overrides
    def open(self) -> None:
        self.folder = self.UiParameter(name="folder", type=AttributeType.STRING).value
        self.attempt = self.UiParameter(name="attempt", type=AttributeType.STRING).value

    @overrides
    def process_tuple(self, tuple_: Tuple, port: int) -> Iterator[Optional[TupleLike]]:
        tuple_["line"] = "attempt " + self.attempt + ": " + ("there" if os.path.isdir(self.folder) else "gone")
        yield tuple_
`;

// Each worker of the source says the name of the pod it runs in, which is its node's, and what it reads of the model
// version its parameter names.
const readingOnEachNode = `from pytexera import *
import os
import socket

class GenerateOperator(UDFSourceOperator):
    @overrides
    def open(self) -> None:
        self.weights = self.UiParameter(name="weights", type=AttributeType.STRING, value=Resource.MODEL).value

    @overrides
    def produce(self) -> Iterator[Optional[Union[TupleLike, TableLike]]]:
        with open(os.path.join(self.weights, "weights.txt")) as file:
            yield {"host": socket.gethostname() + " read " + file.read().strip()}
`;

/** Puts lines of text, then a Python UDF that reads them with `code`, on the canvas, and gives the UDF's card, open. */
async function addUdf(editor: WorkflowEditor, lines: string, code: string) {
  const text = await editor.addOperation("Text Input");
  await text.getByLabel("Text *").fill(lines);
  await editor.addOperation("Python UDF", { resultOf: "Text Input" });
  await editor.openCode("Python UDF");
  await editor.replaceCode("Python UDF", code);
  await editor.closeCode("Python UDF");
  return editor.openCard("Python UDF");
}

/** A model with one version, "v1 - weights", of two files. */
async function modelWithWeights(backend: Backend, task: string): Promise<Model> {
  const model = await backend.createModel(backend.datasetName(task));
  await backend.uploadModelFile(model, textFile("weights.txt", "0.25 0.5 0.25\n"));
  await backend.uploadModelFile(model, textFile("config.json", '{"classes": 3}\n'));
  await backend.createModelVersion(model, "weights");
  return model;
}

/** Why an execution of a workflow that reads a version its user may not read is refused. */
const mayNotRead = "which does not exist or which you may not read";

/** The path of a dataset's first version, which was made with `description`. */
function firstVersion(dataset: Dataset, description: string): string {
  return `/dataset/${dataset.ownerEmail}/${dataset.name}/v1 - ${description}`;
}

test.describe("the folders of the datasets and models a UDF reads", () => {
  // A unit that has been idle takes a while to start its workers, and a pod of a second person's takes a minute to
  // start; what a person may no longer read leaves their unit within about a minute.
  test.describe.configure({ timeout: 10 * 60_000 });

  test("a Python UDF lists and reads the files of the versions its parameters name, and cannot write there", async ({
    editor,
    backend,
  }) => {
    const dataset = await backend.createDataset(backend.datasetName("folders"));
    await backend.uploadFile(dataset, textFile("labels.csv", "setosa,versicolor,virginica\n"));
    await backend.uploadFile(dataset, textFile("raw/notes.txt", "measured in 1936\n"));
    await backend.createVersion(dataset, "flowers");
    const model = await modelWithWeights(backend, "folders");
    // A dataset the user may read as well, which no parameter of the UDF names.
    const other = await backend.createDataset(backend.datasetName("elsewhere"));
    await backend.uploadFile(other, textFile("labels.csv", "not for this operator\n"));
    await backend.createVersion(other, "other");
    const questions = [
      "dataset folder",
      "dataset files",
      "dataset text",
      "nested text",
      "model folder",
      "model files",
      "model text",
      "write",
      "document",
      "elsewhere",
    ];
    const workflow = await backend.createWorkflow(backend.workflowName("folders"));
    await editor.open(workflow);
    const udf = await addUdf(editor, questions.join("\n"), reading);
    await udf.getByRole("textbox", { name: "file string" }).fill(`${firstVersion(dataset, "flowers")}/labels.csv`);
    await udf.getByRole("textbox", { name: "elsewhere string" }).fill(`${firstVersion(other, "other")}/labels.csv`);

    // The version of the dataset and the version of the model are put on the workflow, and each is read into the
    // parameter that takes it: the first into the one picked of the two, the second into the one left.
    await editor.putVersion(dataset.name, "v1 - flowers");
    await editor.read(`${dataset.name} v1 - flowers`, "Python UDF", { port: "data" });
    await editor.putVersion(model.name, "v1 - weights", "Models");
    await editor.read(`${model.name} v1 - weights`, "Python UDF");
    const reads = (await editor.openCard("Python UDF")).getByRole("region", { name: "Reads" });
    await expect(reads).toContainText(dataset.name);
    await expect(reads).toContainText(model.name);
    await editor.keepResult("Python UDF");

    await editor.execute();

    await editor.openResult("Python UDF", "10 rows");
    const answer = (question: string) => editor.result.getByRole("cell", { name: new RegExp(`^${question}: `) });
    // Each version is a folder of the unit's own folder of the file space, at its place there: its kind, the id of
    // the dataset or of the model, and the version's number.
    await expect(answer("dataset folder")).toHaveText(new RegExp(`/mounts/\\d+/datasets/${dataset.did}/1$`));
    await expect(answer("model folder")).toHaveText(new RegExp(`/mounts/\\d+/models/${model.mid}/1$`));
    // The files are there as the version has them, folders included.
    await expect(editor.resultCell("dataset files: labels.csv, raw")).toBeVisible();
    await expect(editor.resultCell("dataset text: setosa,versicolor,virginica")).toBeVisible();
    await expect(editor.resultCell("nested text: measured in 1936")).toBeVisible();
    await expect(editor.resultCell("model files: config.json, weights.txt")).toBeVisible();
    await expect(editor.resultCell("model text: 0.25 0.5 0.25")).toBeVisible();
    // Nothing there can be changed. The mount itself refuses, as a read-only file system (EROFS), a new file in
    // either folder, making a file writable, and removing one: the worker runs as the user who owns the files, so
    // nothing but the mount keeps it from the second. Adding to a file is refused by the file's own mode first
    // (EACCES) where the mount is read-only by a flag, and as the others are where the file system itself is.
    await expect(editor.result.getByRole("cell", { name: /^write: / })).toHaveText(
      /^write: EROFS, EROFS, EROFS, EROFS, (EACCES|EROFS)$/
    );
    // A file of a version a parameter names is opened by its path too, and a file of any other version is refused,
    // whoever may read it: an operator reads what its parameters name.
    await expect(editor.resultCell("document: setosa,versicolor,virginica")).toBeVisible();
    await expect(
      editor.resultCell("elsewhere: refused: this version is not among the datasets and models this operator reads")
    ).toBeVisible();
  });

  test("a person who may not read a model cannot run code that reads it, and loses its folder once it is taken back", async ({
    backend,
    editor,
    readerEditor,
    playwright,
  }) => {
    const model = await modelWithWeights(backend, "shared-folder");
    const asReader = await Backend.signIn(playwright.request, reader);
    // A warehouse for the reader's results, kept as the tests' own is, and a unit of the reader's own, which this
    // test ends: the folder is the unit's.
    await asReader.ensureWarehouse();
    const unit = await asReader.testUnit();
    try {
      // A workflow of the owner's that reads the model, which the owner shares with the reader, but not the model.
      const workflow = await backend.createWorkflow(backend.workflowName("shared-folder"));
      await editor.open(workflow);
      await addUdf(editor, "folder\ntext", readingWeights);
      await editor.putVersion(model.name, "v1 - weights", "Models");
      await editor.read(`${model.name} v1 - weights`, "Python UDF");
      await editor.keepResult("Python UDF");
      await editor.saved();
      await backend.shareWorkflow(workflow, reader.email, "WRITE");
      await readerEditor.open(workflow);

      // The model is not the reader's to read: the execution is not created, and no unit is given the model.
      await readerEditor.execute("Failed");
      await expect(readerEditor.execution).toContainText(mayNotRead);

      // Once it is shared with them, the same workflow runs, and reads the model in the reader's unit.
      await backend.shareModel(model, reader.email, "READ");
      await readerEditor.execute();
      await readerEditor.openResult("Python UDF", "2 rows");
      await expect(readerEditor.resultCell("text: 0.25 0.5 0.25")).toBeVisible();
      const told = await readerEditor.result.getByRole("cell", { name: /^folder: / }).innerText();
      const folder = told.replace(/^folder: /, "");
      expect(folder).toMatch(new RegExp(`/mounts/${unit.cuid}/models/${model.mid}/1$`));

      // A second workflow of the reader's, which names no model: it only says whether that folder is there.
      await readerEditor.open(await asReader.createWorkflow(asReader.workflowName("folder-probe")));
      const probe = await addUdf(readerEditor, "probe", probing);
      await probe.getByRole("textbox", { name: "folder string" }).fill(folder);
      await readerEditor.keepResult("Python UDF");
      let attempt = 0;
      const probed = async (expected: "there" | "gone") => {
        attempt += 1;
        await (
          await readerEditor.openCard("Python UDF")
        )
          .getByRole("textbox", { name: "attempt string" })
          .fill(String(attempt));
        await readerEditor.execute();
        await readerEditor.openResult("Python UDF", "1 row");
        await expect(readerEditor.resultCell(`attempt ${attempt}: ${expected}`)).toBeVisible({ timeout: 5_000 });
      };
      await probed("there");

      // Taken back, the folder leaves the reader's unit within about a minute, and the model cannot be run again.
      await backend.unshareModel(model, reader.email);
      await expect(() => probed("gone")).toPass({ timeout: 3 * 60_000, intervals: [5_000] });
      await readerEditor.open(workflow);
      await readerEditor.execute("Failed");
      await expect(readerEditor.execution).toContainText(mayNotRead);
    } finally {
      await asReader.terminateUnit(unit.cuid);
      await asReader.dispose();
    }
  });

  test.describe("on a computing unit of several nodes", () => {
    test.skip(process.env.E2E_UNIT !== "kubernetes", "Only a deployment on Kubernetes makes a unit of several nodes.");

    test("every node of the unit has the folder: each worker of an operator reads the model where it runs", async ({
      editor,
      backend,
      page,
    }) => {
      const model = await modelWithWeights(backend, "node-folders");
      const unit = await backend.startUnitWithWorkers(backend.workflowName("node-folders"), 2);
      try {
        const workflow = await backend.createWorkflow(backend.workflowName("node-folders"));
        await editor.open(workflow);
        await editor.addOperation("1-out Python UDF");
        await editor.openCode("1-out Python UDF");
        await editor.replaceCode("1-out Python UDF", readingOnEachNode);
        await editor.closeCode("1-out Python UDF");
        const source = await editor.openCard("1-out Python UDF");
        await source.getByLabel("Worker count *").fill("3");
        const columns = source.getByRole("list", { name: "Columns" });
        await columns.locator("xpath=..").getByRole("button", { name: "Add" }).click();
        await columns.getByLabel("Attribute Name *").fill("host");
        await editor.choose(columns.getByRole("combobox", { name: "Attribute Type *" }), "string");
        await editor.putVersion(model.name, "v1 - weights", "Models");
        await editor.read(`${model.name} v1 - weights`, "1-out Python UDF");
        await editor.keepResult("1-out Python UDF");
        await editor.choose(page.getByRole("combobox", { name: "Computing unit" }), unit.name);

        await editor.execute();

        await editor.openResult("1-out Python UDF", "3 rows");
        // Worker i runs on node i of the three: the main node and both worker nodes read the same file.
        for (const host of [
          `computing-unit-${unit.cuid}`,
          `computing-unit-${unit.cuid}-worker-1`,
          `computing-unit-${unit.cuid}-worker-2`,
        ]) {
          await expect(editor.resultCell(`${host} read 0.25 0.5 0.25`)).toBeVisible();
        }
      } finally {
        await backend.terminateUnit(unit.cuid);
      }
    });
  });
});
