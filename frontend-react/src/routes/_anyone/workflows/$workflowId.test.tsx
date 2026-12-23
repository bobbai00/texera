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

import { EditorView } from "@codemirror/view";
import type { QueryClient } from "@tanstack/react-query";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import type { UserEvent } from "@testing-library/user-event";
import { http, HttpResponse, ws } from "msw";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import type { AgentMode, Reference } from "@/features/agent/protocol";
import { signOut } from "@/lib/sign-in";
import { readPiece } from "@/lib/workflow/clipboard";
import { codeProperty } from "@/lib/workflow/code";
import { applyChanges, WorkflowDocument, writeContent } from "@/lib/workflow/document";
import { holderOf } from "@/lib/workflow/holds";
import { emptyContent, type WorkflowContent } from "@/lib/workflow/model";
import { WorkflowRoom } from "@/lib/workflow/room";
import { clickOnCanvas, dragOnCanvas } from "@/testing/canvas";
import { admin, newcomer, reader } from "@/testing/fixtures";
import { db } from "@/testing/mock-api";
import { addDataset } from "@/testing/mock-api/dataset";
import { addBuiltinEnvironments, addEnvironment, systemUid } from "@/testing/mock-api/environment";
import {
  addComputingUnit,
  addExecutionRecord,
  closeEndedExecutions,
  forgetExecution,
} from "@/testing/mock-api/execution";
import { addExternalResource } from "@/testing/mock-api/external-resource";
import { addModel } from "@/testing/mock-api/model";
import { askSharedEditing, cutSharedEditing } from "@/testing/mock-api/shared-editing";
import { addWorkflow } from "@/testing/mock-api/workflow";
import { renderApp } from "@/testing/render";
import { server } from "@/testing/server";
import { signedInUserFor, signInAs } from "@/testing/sign-in";
import {
  externalResource,
  note,
  operation,
  piece,
  read,
  readCode,
  readFile,
  readParameter,
  version,
  workflowContent,
} from "@/testing/workflow";

const penguins = {
  columns: [
    { attributeName: "species", attributeType: "string" },
    { attributeName: "mass", attributeType: "integer" },
  ],
  rows: [
    { species: "Adelie", mass: 3750 },
    { species: "Gentoo", mass: 5000 },
    { species: "Chinstrap", mass: 3500 },
  ],
};

/** Where the admin's dataset "penguins" keeps the file the scan reads, which the stand-in engine reads by that path. */
const penguinsFile = "/dataset/texera/penguins/v1/penguins.csv";

/** The admin's dataset "penguins", whose version v1 holds the file the scan reads. */
function addPenguins() {
  const dataset = addDataset(db, {
    name: "penguins",
    description: "Palmer Archipelago penguins",
    versions: [{ name: "v1", files: { "penguins.csv": "species,mass\n" } }],
  });
  db.files[penguinsFile] = penguins;
  return dataset;
}

const scan = operation("CSVFileScan", "scan");
const filter = operation("Filter", "filter", { predicates: [{ attribute: "mass", condition: ">", value: "3600" }] });
const limit = operation("Limit", "limit", { limit: 5 });

/** The heavy penguins: version v1 of the penguins, read by a scan -> filter (mass > 3600) -> limit. */
const penguinContent = (did: number) =>
  workflowContent(
    [scan, filter, limit],
    [readFile("penguins", "scan", "penguins.csv"), read("scan", "filter"), read("filter", "limit")],
    [version("penguins", did, 1)]
  );

/** The admin's workflow "Heavy penguins", on the penguins, on a backend with a running unit. */
function addPenguinWorkflow(seed: { grants?: { uid: number; privilege: "READ" | "WRITE" }[]; unit?: boolean } = {}) {
  const { did } = addPenguins();
  if (seed.unit !== false) addComputingUnit(db, { name: "Small unit" });
  return addWorkflow(db, { name: "Heavy penguins", grants: seed.grants, content: penguinContent(did) });
}

/** A workflow whose operation after the scan is written as code. */
function addCodeWorkflow() {
  const { did } = addPenguins();
  addComputingUnit(db, { name: "Small unit" });
  return addWorkflow(db, {
    name: "Heavy penguins",
    content: workflowContent(
      [scan, operation("PythonUDFV2", "udf", { [codeProperty]: "yield tuple_\n" })],
      [readFile("penguins", "scan", "penguins.csv"), read("scan", "udf")],
      [version("penguins", did, 1)]
    ),
  });
}

/** What is saved of a workflow on the fake backend. */
const savedContent = (wid: number) =>
  JSON.parse(db.workflows.find(workflow => workflow.wid === wid)!.content) as WorkflowContent;
const savedOperation = (wid: number, id: string) => savedContent(wid).operations.find(each => each.id === id);

const canvas = () => screen.getByLabelText("Workflow canvas");

/** A node of the canvas, by its id on the workflow. */
const nodeOf = (id: string) => canvas().querySelector<HTMLElement>(`.react-flow__node[data-id="${id}"]`)!;

/** The mark of an operation on the canvas, by the name it goes by. */
const markOf = (name: string) => within(canvas()).getByRole("button", { name });

/** The operations on the canvas, by the names their marks go by, from A to Z. */
const operationsOnCanvas = () =>
  [...canvas().querySelectorAll(".react-flow__node-mark")]
    .map(node => node.querySelector("button[aria-label]")?.getAttribute("aria-label"))
    .sort();

/** The tile of a result on the canvas, by the name of the operation that makes it. */
const tileOf = (name: string) => within(canvas()).getByText(new RegExp(`^Result of ${name}[,:]`)).parentElement!;

/** The tile of a result that an execution kept, which opens it, by the name of its operation and what it says. */
const keptTile = (name: string, says: string) =>
  within(canvas()).findByRole("button", { name: new RegExp(`^Result of ${name}, kept: ${says}`) });

/** Opens what an execution kept of a result, by its tile, and gives the card it opens under the tile. */
async function openResult(name: string, says: string) {
  clickOnCanvas(await keptTile(name, says));
  return screen.findByRole("region", { name: `Result of ${name}` });
}

/**
 * How the execution stands, as its panel says it while it is minimized to a button, as it is until the user shows it
 * or an execution fails. Waits for it.
 */
const standing = (state: string) => screen.findByRole("button", { name: `Execution ${state}` });

/** Opens an operation's card from its mark on the canvas, and gives the card. */
async function openCard(name: string) {
  clickOnCanvas(markOf(name));
  return screen.findByRole("region", { name });
}

/** Opens the canvas's menu on a node, by its id, or on the empty canvas, as a right-click does. */
async function openMenu(on?: string) {
  fireEvent.contextMenu(on ? nodeOf(on) : canvas().querySelector(".react-flow__pane")!);
  return screen.findByRole("menu");
}

/** Drags a node of the canvas to the right on the screen: a little first, which starts the drag, then by `by`. */
function dragRight(id: string, by: number) {
  const at = (clientX: number) => ({ clientX, clientY: 10 });
  dragOnCanvas(nodeOf(id), [at(10), at(20), at(20 + by)]);
}

/** Opens a workflow's page, its editor for whoever may edit it, once the canvas is drawn. */
async function openEditor(wid: number, signedIn = signedInUserFor(admin)) {
  const rendered = renderApp(`/workflows/${wid}`, { signedIn });
  // The editor is loaded on demand and enters the workflow's room first, which takes the first test a moment. Its
  // canvas is drawn once the panels over it are measured.
  await screen.findByRole("heading", { level: 1, name: "Heavy penguins" }, { timeout: 5000 });
  await screen.findByLabelText("Workflow canvas");
  return rendered;
}

/** Someone else who has the workflow open, in a browser of their own. They leave when the test ends. */
async function coEditor(wid: number, name: string) {
  const document = new WorkflowDocument();
  const room = new WorkflowRoom(document, wid, name);
  onTestFinished(() => room.leave());
  room.enter();
  await waitFor(() => expect(room.state().entry).toBe("entered"));
  return { document, room };
}

/** What a co-editor is told this user is editing in a card: the first person they see is this user. */
const toldBy = (coEditor: { room: WorkflowRoom }) => coEditor.room.state().collaborators[0]?.editing;

/** Opens the code of the operation whose card is open, and returns its panel and the editor in it. */
async function openCode(user: UserEvent, name: string) {
  await user.click(screen.getByRole("button", { name: "Edit the Python code" }));
  const panel = await screen.findByRole("region", { name: `Code of ${name}` });
  // The panel opens at once, and the code's editor in it once it is loaded.
  return { panel, editor: await within(panel).findByRole("textbox", { name: `Code of ${name}` }) };
}

/** Types at the start of the code. jsdom has no way to type into the editor, so CodeMirror is told directly. */
function typeAtStart(editor: HTMLElement, text: string) {
  EditorView.findFromDOM(editor.closest<HTMLElement>(".cm-editor")!)!.dispatch({ changes: { from: 0, insert: text } });
}

/**
 * What pressing ⌘C or Ctrl+C on the canvas puts on the clipboard, or ⌘X or Ctrl+X with `cut`. jsdom has no
 * clipboard, and user-event copies only selected text, so the event is sent as the browser sends it, with a stand-in
 * for the clipboard's data.
 */
function copyFromCanvas(event: "copy" | "cut" = "copy"): string {
  const data = new Map<string, string>();
  const clipboardData = {
    setData: (type: string, value: string) => data.set(type, value),
    getData: (type: string) => data.get(type) ?? "",
  };
  fireEvent[event](document.activeElement!, { clipboardData });
  return data.get("text/plain") ?? "";
}

/**
 * Makes of the workflow what `change` makes of it, as a co-editor whose canvas did not check the change: it reaches
 * the room as it is.
 */
function changeUnchecked(
  { document }: { document: WorkflowDocument },
  change: (content: WorkflowContent) => WorkflowContent
) {
  const before = document.content();
  applyChanges(document.doc, before, change(before));
}

/** The filter reads what the limit makes too, which reads what the filter makes: a cycle, which rule 5 refuses. */
const closingACycle = (content: WorkflowContent): WorkflowContent => ({
  ...content,
  reads: [...content.reads, read("limit", "filter")],
});

/** The filter reads the version of the penguins into its input, which takes only results: rule 4 refuses it. */
const versionIntoInput = (content: WorkflowContent): WorkflowContent => ({
  ...content,
  reads: [...content.reads, { id: "penguins->filter:0", resource: "penguins", operation: "filter", port: "input-0" }],
});

describe("the workflow editor", () => {
  it("shows the workflow on the canvas, what it reads and makes listed beside it, and the way back to the workflows", async () => {
    const { wid } = addPenguinWorkflow();

    await openEditor(wid);

    expect(operationsOnCanvas()).toEqual(["CSV File Scan", "Filter", "Limit"]);
    expect(await within(canvas()).findByTitle("penguins · v1")).toHaveTextContent("penguinsDataset · v1");
    expect(tileOf("Limit")).toHaveTextContent("Result of Limit, not executed yet:");
    const contents = screen.getByRole("region", { name: "On this workflow" });
    expect(within(contents).getByRole("region", { name: "Resources" })).toHaveTextContent("penguins");
    expect(
      within(within(contents).getByRole("region", { name: "Results" }))
        .getAllByRole("listitem")
        .map(item => item.textContent)
    ).toEqual([
      expect.stringContaining("CSV File Scan"),
      expect.stringContaining("Filter"),
      expect.stringContaining("Limit"),
    ]);
    expect(
      within(screen.getByRole("toolbar", { name: "Workflow" })).getByRole("link", { name: "Workflows" })
    ).toHaveAttribute("href", "/workflows");
  });

  it("opens an operation's card with its settings, and saves a change made in it", async () => {
    const { wid } = addPenguinWorkflow();
    const { user } = await openEditor(wid);

    const card = await openCard("Limit");
    const field = within(card).getByLabelText("Limit *");
    expect(field).toHaveValue(5);
    await user.clear(field);
    await user.type(field, "2");

    await waitFor(() => expect(savedOperation(wid, "limit")?.settings.limit).toBe(2), { timeout: 4000 });
    expect(screen.getByRole("toolbar", { name: "Workflow" })).toHaveTextContent("Saved");
  });

  it("offers the columns of what an operation reads where a setting names a column", async () => {
    const { wid } = addPenguinWorkflow();
    const { user } = await openEditor(wid);

    const card = await openCard("Filter");
    await user.click(await within(card).findByRole("combobox", { name: "Attribute *" }));

    const options = await screen.findAllByRole("option");
    expect(options.map(option => option.textContent)).toEqual(["species", "mass"]);
  });

  it("renames an operation in its card, and leaves it out of executions from the menu on it", async () => {
    const { wid } = addPenguinWorkflow();
    const { user } = await openEditor(wid);

    const card = await openCard("Limit");
    await user.type(within(card).getByLabelText("Name"), " to five");
    await user.click(
      within(await openMenu("limit")).getByRole("menuitemcheckbox", { name: "Leave out of executions" })
    );

    expect(operationsOnCanvas()).toContain("Limit to five");
    await waitFor(() => expect(savedOperation(wid, "limit")).toMatchObject({ name: "Limit to five", disabled: true }), {
      timeout: 4000,
    });
    expect(markOf("Limit to five")).toHaveAttribute("title", "Limit to five · Limit · left out of executions");
  });

  it("names an operation after its type once its name is cleared, and saves it with no name", async () => {
    const { wid } = addPenguinWorkflow();
    const { user } = await openEditor(wid);
    const card = await openCard("CSV File Scan");

    await user.clear(within(card).getByLabelText("Name"));

    expect(operationsOnCanvas()).toEqual(["CSV File Scan", "Filter", "Limit"]);
    expect(within(card).getByLabelText("Name")).toHaveValue("");
    expect(within(card).getByLabelText("Name")).toHaveAttribute("placeholder", "CSV File Scan");
    await waitFor(() => expect(savedOperation(wid, "scan")).not.toHaveProperty("name"), { timeout: 4000 });
    expect(savedOperation(wid, "scan")?.operatorType).toBe("CSVFileScan");
  });

  it("adds an operation from the menu of operators, opens its card, and undoes and redoes it", async () => {
    const { wid } = addPenguinWorkflow();
    const { user } = await openEditor(wid);

    await user.click(screen.getByRole("tab", { name: "Operators" }));
    await user.type(screen.getByRole("searchbox", { name: "Search operators" }), "dist");
    await user.click(screen.getByRole("button", { name: "Distinct" }));

    expect(operationsOnCanvas()).toEqual(["CSV File Scan", "Distinct", "Filter", "Limit"]);
    expect(await screen.findByRole("region", { name: "Distinct" })).toBeVisible();
    await waitFor(() => expect(savedContent(wid).operations.map(each => each.operatorType)).toContain("Distinct"));

    await user.click(screen.getByRole("button", { name: "Undo" }));
    expect(operationsOnCanvas()).toEqual(["CSV File Scan", "Filter", "Limit"]);
    expect(screen.queryByRole("region", { name: "Distinct" })).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Redo" }));
    expect(operationsOnCanvas()).toContain("Distinct");
    // Its card went with it, and does not come back: it would take the keyboard from nothing this user does.
    expect(screen.queryByRole("region", { name: "Distinct" })).not.toBeInTheDocument();
  });

  it("greys out an operator type that needs an environment this Texera does not have, and does not add it", async () => {
    // Texera comes with Plotting, which the bar chart needs, but an administrator removed it: Default is left.
    addEnvironment(db, { name: "Default", builtinKey: "default", ownerUid: systemUid, isPublic: true });
    const { wid } = addPenguinWorkflow();
    const { user } = await openEditor(wid);

    await user.click(screen.getByRole("tab", { name: "Operators" }));
    await user.type(screen.getByRole("searchbox", { name: "Search operators" }), "bar");
    const barChart = screen.getByRole("button", { name: "Bar Chart" });
    await waitFor(() => expect(barChart).toHaveAttribute("aria-disabled", "true"));
    expect(barChart).toHaveAccessibleDescription(
      "This operator needs the Plotting environment, which this Texera does not have: an administrator removed it."
    );
    expect(barChart).toHaveAttribute("draggable", "false");

    await user.click(barChart);
    expect(operationsOnCanvas()).toEqual(["CSV File Scan", "Filter", "Limit"]);
  });

  it("runs a Python operator in an environment picked on its card among those based on the one it needs", async () => {
    const { plotting } = addBuiltinEnvironments(db);
    const nlp = addEnvironment(db, { name: "nlp", base: plotting.rid, requirements: ["nltk==3.9.1"] });
    addEnvironment(db, { name: "stats", requirements: ["statsmodels==0.14.4"] });
    const { did } = addPenguins();
    addComputingUnit(db, { name: "Small unit" });
    const { wid } = addWorkflow(db, {
      name: "Heavy penguins",
      content: workflowContent(
        [scan, operation("BarChart", "chart", { value: "mass", fields: "species" })],
        [readFile("penguins", "scan", "penguins.csv"), read("scan", "chart")],
        [version("penguins", did, 1)]
      ),
    });
    const { user } = await openEditor(wid);

    const card = await openCard("Bar Chart");
    const picker = within(card).getByRole("combobox", { name: "Environment" });
    expect(picker).toHaveTextContent("Plotting, which it needs");
    await user.click(picker);
    await user.click(await screen.findByRole("option", { name: "nlp" }));
    // stats is based on Default alone, so a bar chart cannot run in it.
    expect(screen.queryByRole("option", { name: "stats" })).not.toBeInTheDocument();

    await waitFor(() => expect(savedOperation(wid, "chart")?.settings).toHaveProperty("environment", nlp.rid), {
      timeout: 4000,
    });
  });

  it("says what is wrong with an operation that cannot be executed, and does not execute until it is put right", async () => {
    const { wid } = addPenguinWorkflow();
    const { user } = await openEditor(wid);

    await user.click(screen.getByRole("tab", { name: "Operators" }));
    await user.click(screen.getByRole("button", { name: "Sort" }));

    const card = await screen.findByRole("region", { name: "Sort" });
    expect(await within(card).findByRole("alert")).toHaveTextContent("Attributes is not set.");
    await waitFor(() => expect(screen.getByRole("button", { name: "Execute" })).toBeDisabled());
  });

  it("executes the workflow: each result says how many rows it has, and the kept one is shown in pages", async () => {
    const { wid } = addPenguinWorkflow();
    const { user } = await openEditor(wid);
    await waitFor(() => expect(screen.getByRole("button", { name: "Execute" })).toBeEnabled());

    await user.click(screen.getByRole("button", { name: "Execute" }));

    await standing("Completed");
    expect(tileOf("Filter")).toHaveTextContent("Result of Filter, made, not kept: 2 rows");
    // The result that was kept opens where it is, under its tile.
    const result = await openResult("Limit", "2 rows");
    const rows = await within(result).findAllByRole("row");
    expect(rows.map(row => row.textContent)).toEqual(["species stringmass integer", "Adelie3750", "Gentoo5000"]);
    expect(result).toHaveTextContent("2 rows · page 1 of 1");
  });

  it("keeps the results in the warehouse that is chosen, on a deployment that has warehouses", async () => {
    db.warehouses = [
      { whid: 4, name: "default" },
      { whid: 9, name: "archive" },
    ];
    const { wid } = addPenguinWorkflow();
    const { user } = await openEditor(wid);
    expect(await screen.findByRole("combobox", { name: "Warehouse" })).toHaveTextContent("default");
    await waitFor(() => expect(screen.getByRole("button", { name: "Execute" })).toBeEnabled());

    await user.click(screen.getByRole("button", { name: "Execute" }));

    // The fake engine, like the real one, fails an execution that names no warehouse of the user's.
    expect(await standing("Completed")).toBeVisible();
  });

  it("executes nothing on a deployment with warehouses where the user has none, as the service would refuse it", async () => {
    db.warehouses = [];
    const { wid } = addPenguinWorkflow();
    await openEditor(wid);
    const why = "This deployment keeps each execution's results in a warehouse: create one first.";

    await waitFor(() => expect(screen.getByRole("button", { name: "Execute" })).toHaveAttribute("title", why));
    expect(screen.getByRole("button", { name: "Execute" })).toBeDisabled();
    const upTo = within(canvas()).getByRole("button", { name: "Execute up to Filter" });
    expect(upTo).toHaveAttribute("aria-disabled", "true");
    expect(upTo).toHaveAccessibleDescription(why);
    const item = within(await openMenu("filter")).getByRole("menuitem", { name: "Execute up to here" });
    expect(item).toHaveAttribute("aria-disabled", "true");
    // A menu shows no title: why is said under the item, which stays where the keyboard goes to be told it.
    expect(item).toHaveAccessibleDescription(why);
  });

  it("opens on the errors when an execution fails, naming the operation each is about", async () => {
    const { wid } = addPenguinWorkflow();
    const { user } = await openEditor(wid);
    await waitFor(() => expect(screen.getByRole("button", { name: "Execute" })).toBeEnabled());
    db.files = {};

    await user.click(screen.getByRole("button", { name: "Execute" }));

    const execution = await screen.findByRole("region", { name: "Execution" });
    expect(await within(execution).findByRole("alert")).toHaveTextContent(
      `CSV File Scan: java.io.FileNotFoundException: ${penguinsFile}`
    );
    expect(within(execution).getByRole("tab", { name: "Errors (1)" })).toHaveAttribute("aria-selected", "true");
  });

  it("pauses, resumes and stops an execution that is under way", async () => {
    db.executionMs = 60_000;
    const { wid } = addPenguinWorkflow();
    const { user } = await openEditor(wid);
    await waitFor(() => expect(screen.getByRole("button", { name: "Execute" })).toBeEnabled());

    await user.click(screen.getByRole("button", { name: "Execute" }));
    await user.click(await screen.findByRole("button", { name: "Pause" }));
    await user.click(await screen.findByRole("button", { name: "Resume" }));
    await user.click(await screen.findByRole("button", { name: "Stop" }));

    expect(await screen.findByRole("button", { name: "Execute" })).toBeEnabled();
    expect(await standing("Killed")).toBeVisible();
  });

  it("points to the computing units when there is none to execute on", async () => {
    const { wid } = addPenguinWorkflow({ unit: false });

    await openEditor(wid);

    expect(screen.getByRole("link", { name: "Start a computing unit to execute" })).toHaveAttribute(
      "href",
      "/computing-units"
    );
    expect(screen.queryByRole("button", { name: "Execute" })).not.toBeInTheDocument();
  });

  it("lets someone who may only view the workflow look at it, but change nothing", async () => {
    const { wid } = addPenguinWorkflow({ grants: [{ uid: reader.uid, privilege: "READ" }] });
    await openEditor(wid, signedInUserFor(reader));

    expect(screen.getByRole("toolbar", { name: "Workflow" })).toHaveTextContent("View only");
    expect(screen.queryByRole("tab", { name: "Operators" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Undo" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Put a resource on this workflow" })).not.toBeInTheDocument();
    expect(within(canvas()).queryByRole("button", { name: /^Add an operation/ })).not.toBeInTheDocument();
    const card = await openCard("Limit");
    expect(within(card).getByLabelText("Limit *")).toBeDisabled();
    expect(within(card).getByLabelText("Name")).toBeDisabled();
    expect(within(card).queryByRole("button", { name: "Remove Limit" })).not.toBeInTheDocument();
    expect(within(await openMenu()).getByRole("menuitem", { name: "Nothing to do here" })).toBeInTheDocument();
  });

  it("opens an operation's code in an editor, and saves what is typed there", async () => {
    const { wid } = addCodeWorkflow();
    const { user } = await openEditor(wid);
    await openCard("Python UDF");

    const { panel, editor } = await openCode(user, "Python UDF");
    expect(panel).toHaveTextContent("Python");
    expect(editor).toHaveTextContent("yield tuple_");

    typeAtStart(editor, "# mine\n");
    await waitFor(() => expect(savedOperation(wid, "udf")?.settings[codeProperty]).toBe("# mine\nyield tuple_\n"));

    await user.click(within(panel).getByRole("button", { name: "Close the code" }));
    expect(await screen.findByRole("region", { name: "Python UDF" })).toBeVisible();
    expect(screen.queryByLabelText("Python script *")).not.toBeInTheDocument();
  });

  it("shows what someone else types into the same code as they type it, and that they are there", async () => {
    const { wid } = addCodeWorkflow();
    const { user } = await openEditor(wid);
    const grace = await coEditor(wid, "Grace");
    await openCard("Python UDF");
    const { panel, editor } = await openCode(user, "Python UDF");

    grace.room.openCode("udf");
    grace.document.code("udf")!.insert(0, "# by Grace\n");
    typeAtStart(editor, "# mine\n");

    await waitFor(() => expect(editor).toHaveTextContent("# by Grace"));
    expect(editor).toHaveTextContent("# mine");
    await waitFor(() => expect(grace.document.code("udf")!.toJSON()).toContain("# mine"));
    expect(await within(panel).findByRole("list", { name: "Also in this code" })).toHaveTextContent("Grace");
    // Grace is told that this user has the code open too.
    await waitFor(() => expect(grace.room.state().collaborators).toMatchObject([{ code: "udf" }]));
  });

  it("shows where the others are: who is editing, what they have selected, and their pointer", async () => {
    const { wid } = addCodeWorkflow();
    await openEditor(wid);
    const grace = await coEditor(wid, "Grace");

    const alsoEditing = await screen.findByRole("list", { name: "Also editing" });
    expect(within(alsoEditing).getByRole("button", { name: "Follow Grace" })).toHaveAttribute("aria-pressed", "false");

    grace.room.select(["udf"]);
    grace.room.point({ x: 40, y: 20 });
    expect(await within(canvas()).findByRole("img", { name: "Pointer of Grace" })).toBeInTheDocument();
    await waitFor(() => expect(markOf("Python UDF")).toHaveAttribute("title", "Python UDF · with Grace"));

    // What they add is on this user's canvas and list at once.
    const firstFive = { ...operation("Limit", "limit", { limit: 5 }), name: "First five" };
    expect(grace.document.add(piece([firstFive], [read("udf", "limit")], { limit: { x: 600, y: 0 } }))).toBeUndefined();
    await waitFor(() => expect(operationsOnCanvas()).toEqual(["CSV File Scan", "First five", "Python UDF"]));
    const listed = screen.getByRole("region", { name: "On this workflow" });
    expect(within(listed).getByRole("region", { name: "Results" })).toHaveTextContent("First five");

    grace.room.leave();
    await waitFor(() => expect(screen.queryByRole("list", { name: "Also editing" })).not.toBeInTheDocument());
    expect(within(canvas()).queryByRole("img", { name: "Pointer of Grace" })).not.toBeInTheDocument();
    expect(markOf("Python UDF")).toHaveAttribute("title", "Python UDF");
  });

  it("tells the others where this user's pointer is on the canvas, and that it left the canvas", async () => {
    const { wid } = addPenguinWorkflow();
    await openEditor(wid);
    const grace = await coEditor(wid, "Grace");
    const pointerSeen = () => grace.room.state().collaborators[0]?.pointer;

    fireEvent.pointerMove(canvas(), { clientX: 40, clientY: 20 });
    await waitFor(() => expect(pointerSeen()).toBeDefined());
    fireEvent.pointerLeave(canvas());

    await waitFor(() => expect(pointerSeen()).toBeUndefined());
  });

  it("follows someone: selects what they select, opens and closes their code with them, until the user goes their own way", async () => {
    const { wid } = addCodeWorkflow();
    const { user } = await openEditor(wid);
    const grace = await coEditor(wid, "Grace");
    const follow = await screen.findByRole("button", { name: "Follow Grace" });

    await user.click(follow);
    expect(follow).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("list", { name: "Also editing" })).toHaveTextContent("Following Grace");

    grace.room.select(["udf"]);
    // This user selects what Grace selects, as Grace is told, and opens no card of theirs.
    await waitFor(() => expect(grace.room.state().collaborators).toMatchObject([{ selection: ["udf"] }]));
    grace.room.openCode("udf");
    expect(await screen.findByRole("region", { name: "Code of Python UDF" })).toBeVisible();
    grace.room.openCode(undefined);
    await waitFor(() => expect(screen.queryByRole("region", { name: "Code of Python UDF" })).not.toBeInTheDocument());
    grace.room.select(["scan"]);
    await waitFor(() => expect(grace.room.state().collaborators).toMatchObject([{ selection: ["scan"] }]));
    expect(follow).toHaveAttribute("aria-pressed", "true");
    expect(screen.queryByRole("region", { name: "Python UDF" })).not.toBeInTheDocument();

    // Opening a card of one's own is going one's own way: what Grace does next changes nothing here.
    await openCard("Python UDF");
    expect(follow).toHaveAttribute("aria-pressed", "false");
    grace.room.select(["scan"]);
    grace.room.openCode("scan");
    await waitFor(() => expect(grace.room.state().collaborators).toMatchObject([{ selection: ["udf"] }]));
    expect(screen.getByRole("region", { name: "Python UDF" })).toBeVisible();
    expect(screen.queryByRole("region", { name: "Code of CSV File Scan" })).not.toBeInTheDocument();
  });

  it("opens the card of an operation that is added from the menu, its first field ready to type in", async () => {
    const { wid } = addCodeWorkflow();
    const { user } = await openEditor(wid);

    await user.click(screen.getByRole("tab", { name: "Operators" }));
    await user.click(screen.getByRole("button", { name: "Limit" }));

    const card = await screen.findByRole("region", { name: "Limit" });
    await waitFor(() => expect(within(card).getByLabelText("Limit *")).toHaveFocus());
    await user.keyboard("7");
    expect(within(card).getByLabelText("Limit *")).toHaveValue(7);
  });

  it("selects an operation that is added from the menu, which the key on its mark deletes once its card is closed", async () => {
    const { wid } = addCodeWorkflow();
    const { user } = await openEditor(wid);

    await user.click(screen.getByRole("tab", { name: "Operators" }));
    await user.click(screen.getByRole("button", { name: "Limit" }));

    const card = await screen.findByRole("region", { name: "Limit" });
    await waitFor(() => expect(markOf("Limit").closest(".react-flow__node")).toHaveClass("selected"));
    await user.click(within(card).getByRole("button", { name: "Close Limit" }));
    expect(markOf("Limit")).toHaveFocus();
    await user.keyboard("{Delete}");
    await waitFor(() => expect(operationsOnCanvas()).toEqual(["CSV File Scan", "Python UDF"]));
  });

  it("does not go back to an operation that was added once following someone ends, nor open its card", async () => {
    const { wid } = addCodeWorkflow();
    const { user } = await openEditor(wid);
    const grace = await coEditor(wid, "Grace");

    await user.click(screen.getByRole("tab", { name: "Operators" }));
    await user.click(screen.getByRole("button", { name: "Limit" }));
    expect(await screen.findByRole("region", { name: "Limit" })).toBeVisible();

    // Following someone leaves this user's own card: the canvas is theirs to show.
    await user.click(await screen.findByRole("button", { name: "Follow Grace" }));
    expect(screen.queryByRole("region", { name: "Limit" })).not.toBeInTheDocument();
    grace.room.select(["scan"]);
    await waitFor(() => expect(grace.room.state().collaborators).toMatchObject([{ selection: ["scan"] }]));

    // Going one's own way shows what was opened for it, not the operation that was added before.
    await openCard("Python UDF");
    expect(screen.getByRole("button", { name: "Follow Grace" })).toHaveAttribute("aria-pressed", "false");
    await waitFor(() => expect(grace.room.state().collaborators).toMatchObject([{ selection: ["udf"] }]));
    expect(screen.getByRole("region", { name: "Python UDF" })).toBeVisible();
    expect(screen.queryByRole("region", { name: "Limit" })).not.toBeInTheDocument();
  });

  // Coming back takes the time the connection waits before it tries again: a second, and more on a busy machine.
  it("opens the workflow again as it is saved when its room was filled anew while the user was offline, and says so", async () => {
    const { wid } = addPenguinWorkflow();
    const { user } = await openEditor(wid);
    const toolbar = screen.getByRole("toolbar", { name: "Workflow" });

    cutSharedEditing();
    await waitFor(() => expect(toolbar).toHaveTextContent("Offline"));
    const card = await openCard("Limit");
    await user.type(within(card).getByLabelText("Name"), ", renamed offline");
    expect(operationsOnCanvas()).toContain("Limit, renamed offline");

    const notice = await screen.findByRole("alert", {}, { timeout: 10_000 });
    expect(notice).toHaveTextContent("What you changed while offline is not in it.");
    await waitFor(() => expect(operationsOnCanvas()).toEqual(["CSV File Scan", "Filter", "Limit"]));
    expect(savedOperation(wid, "limit")?.name).toBe("Limit");

    await user.click(within(notice).getByRole("button", { name: "Got it" }));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  }, 20_000);

  it("shows the server's message for a workflow the user may not see", async () => {
    const { wid } = addWorkflow(db, { name: "Private", ownerUid: reader.uid });

    renderApp(`/workflows/${wid}`, { signedIn: signedInUserFor(admin) });
    expect(await screen.findByRole("alert")).toHaveTextContent("No sufficient access privilege.");
  });
});

// The room keeps every workflow to the rules of its shape (rules.ts), whoever's change reaches it though their canvas
// would not offer it, as two made at once may break one together. What it refuses, every canvas in the room says.
describe("a change the room refuses", () => {
  it("is taken back when someone else's change closes a cycle, and said on the canvas until it is closed", async () => {
    const { wid } = addPenguinWorkflow();
    const { user } = await openEditor(wid);
    const grace = await coEditor(wid, "Grace");
    const before = grace.document.content();

    changeUnchecked(grace, closingACycle);

    expect(await screen.findByRole("alert")).toHaveTextContent("That would close a cycle: Filter → Limit → Filter.");
    await waitFor(() => expect(grace.document.content().reads).toEqual(before.reads));
    expect(canvas().querySelector('.react-flow__edge[data-id="scan->filter:0"]')).toBeInTheDocument();
    expect(canvas().querySelector('.react-flow__edge[data-id="limit->filter:0"]')).not.toBeInTheDocument();

    await user.click(within(screen.getByRole("alert")).getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("is taken back when someone else's change reads into a port what it does not take, and said on the canvas", async () => {
    const { wid } = addPenguinWorkflow();
    await openEditor(wid);
    const grace = await coEditor(wid, "Grace");
    const before = grace.document.content();

    changeUnchecked(grace, versionIntoInput);

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Filter reads only results and versions of results into input 1."
    );
    await waitFor(() => expect(grace.document.content().reads).toEqual(before.reads));
    expect(canvas().querySelector('.react-flow__edge[data-id="penguins->filter:0"]')).not.toBeInTheDocument();
  });

  it("is not said when the page opens on a refusal the room recorded before, and the next one is", async () => {
    const { wid } = addPenguinWorkflow();
    // Grace keeps the room open, with what it recorded, in a browser of her own.
    signInAs(admin);
    const grace = await coEditor(wid, "Grace");
    changeUnchecked(grace, closingACycle);
    await waitFor(() =>
      expect(grace.document.refused()?.message).toBe("That would close a cycle: Filter → Limit → Filter.")
    );

    await openEditor(wid);

    // The page is in the room once it shows who else is.
    expect(await screen.findByRole("button", { name: "Follow Grace" })).toBeVisible();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    changeUnchecked(grace, versionIntoInput);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Filter reads only results and versions of results into input 1."
    );
  });
});

// A workflow has one address. Its owner and the people it is shared with have its editor there, as above. Whoever
// else may read it has the public copy of a public one: a guest, and a user it is not shared with.
describe("a public workflow, for whoever it is not shared with", () => {
  /** The reader's public workflow "Penguin masses", which one person likes and someone copied once. */
  function addPublicWorkflow(seed: { grants?: { uid: number; privilege: "READ" | "WRITE" }[] } = {}) {
    const workflow = addWorkflow(db, {
      name: "Penguin masses",
      description: "Heavy penguins by species",
      ownerUid: reader.uid,
      isPublic: true,
      grants: seed.grants,
      content: workflowContent([scan, limit], [read("scan", "limit")]),
    });
    db.likes.push({ type: "workflow", id: workflow.wid, uid: newcomer.uid });
    db.clones.push(workflow.wid);
    return workflow;
  }

  /** The reader's public workflow whose scan reads a file of the reader's dataset "penguins", at its version v1. */
  function addWorkflowThatReadsADataset(dataset: {
    isPublic?: boolean;
    grants?: { uid: number; privilege: "READ" }[];
  }) {
    const penguinsOfReader = addDataset(db, {
      name: "penguins",
      description: "Palmer Archipelago penguins",
      ownerUid: reader.uid,
      versions: [{ name: "v1", files: { "penguins.csv": "" } }],
      ...dataset,
    });
    const workflow = addWorkflow(db, {
      name: "Penguin masses",
      ownerUid: reader.uid,
      isPublic: true,
      content: workflowContent(
        [scan],
        [readFile("penguins", "scan", "penguins.csv")],
        [version("penguins", penguinsOfReader.did, 1)]
      ),
    });
    // What the page asks of the datasets, by the path it asks: what anyone may read of a public one, or what the user
    // may open.
    const asked: string[] = [];
    server.use(http.get("/api/dataset/*", ({ request }) => void asked.push(new URL(request.url).pathname)));
    return { dataset: penguinsOfReader, workflow, asked };
  }

  /** Opens the version the workflow reads, by its capsule on the canvas, and gives what it says of it. */
  async function openVersion() {
    clickOnCanvas(await within(await screen.findByLabelText("Workflow canvas")).findByTitle("penguins · v1"));
    return screen.findByRole("dialog", { name: "penguins" });
  }

  it("opens for a guest as its public copy, with the card of each operation to read, and the way to sign in and back", async () => {
    const { wid } = addPublicWorkflow();
    renderApp(`/workflows/${wid}`);

    expect(await screen.findByRole("heading", { level: 1, name: "Penguin masses" })).toBeInTheDocument();
    expect(screen.getByText("The public copy, as its owner shows it to everyone.")).toBeInTheDocument();
    const card = await openCard("Limit");

    expect(within(card).getByRole("spinbutton", { name: "Limit *" })).toHaveValue(5);
    expect(within(card).getByRole("spinbutton", { name: "Limit *" })).toBeDisabled();
    expect(within(card).queryByRole("button", { name: "Remove Limit" })).not.toBeInTheDocument();
    // It is looked at, not edited: there is no editor's toolbar, and nothing beside the canvas.
    expect(screen.queryByRole("toolbar", { name: "Workflow" })).not.toBeInTheDocument();
    expect(screen.queryByRole("complementary")).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Sign in to make a copy" })).toHaveAttribute(
      "href",
      `/sign-in?redirect=%2Fworkflows%2F${wid}`
    );
  });

  it("opens for a user it is not shared with as its public copy too, to like and to copy into a workflow of their own, which opens in its editor", async () => {
    const { wid } = addPublicWorkflow();
    addComputingUnit(db, { name: "Small unit" });
    const { user, router } = renderApp(`/workflows/${wid}`, { signedIn: signedInUserFor(admin) });

    expect(await screen.findByText("The public copy, as its owner shows it to everyone.")).toBeInTheDocument();
    expect(screen.queryByRole("toolbar", { name: "Workflow" })).not.toBeInTheDocument();
    await user.click(await screen.findByRole("button", { name: /^Like/ }));
    await waitFor(() => expect(screen.getByRole("button", { name: /^Liked/ })).toHaveAttribute("aria-pressed", "true"));
    expect(db.likes).toHaveLength(2);

    await user.click(screen.getByRole("button", { name: "Make a copy" }));

    await waitFor(() => expect(db.workflows).toHaveLength(2));
    const copy = db.workflows[1];
    expect(copy).toMatchObject({ name: "Penguin masses_copy" });
    await waitFor(() => expect(router.state.location.pathname).toBe(`/workflows/${copy.wid}`));
    expect(await screen.findByRole("toolbar", { name: "Workflow" }, { timeout: 5000 })).toBeInTheDocument();
    expect(screen.queryByText("The public copy, as its owner shows it to everyone.")).not.toBeInTheDocument();
  });

  it("opens in its editor for its owner, and for someone it is shared with, to view only if that is all they may", async () => {
    const { wid } = addPublicWorkflow({ grants: [{ uid: admin.uid, privilege: "READ" }] });
    addComputingUnit(db, { name: "Small unit" });

    const asOwner = renderApp(`/workflows/${wid}`, { signedIn: signedInUserFor(reader) });
    expect(await screen.findByRole("toolbar", { name: "Workflow" }, { timeout: 5000 })).toBeInTheDocument();
    expect(await screen.findByRole("button", { name: "Put a resource on this workflow" })).toBeInTheDocument();
    asOwner.unmount();

    renderApp(`/workflows/${wid}`, { signedIn: signedInUserFor(admin) });
    expect(await screen.findByRole("toolbar", { name: "Workflow" }, { timeout: 5000 })).toHaveTextContent("View only");
    await screen.findByRole("region", { name: "On this workflow" });
    expect(screen.queryByRole("button", { name: "Put a resource on this workflow" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Make a copy" })).not.toBeInTheDocument();
  });

  it("shows a guest the version it reads, looked up as anyone may", async () => {
    const { dataset, workflow, asked } = addWorkflowThatReadsADataset({ isPublic: true });
    renderApp(`/workflows/${workflow.wid}`);

    const details = await openVersion();

    expect(await within(details).findByText("Palmer Archipelago penguins")).toBeInTheDocument();
    expect(await within(details).findByRole("link", { name: "Open" })).toHaveAttribute(
      "href",
      `/datasets/${dataset.did}?version=${dataset.versions[0].dvid}`
    );
    // Only what anyone may read of a public dataset is asked.
    expect(new Set(asked)).toEqual(
      new Set([`/api/dataset/public/${dataset.did}`, `/api/dataset/${dataset.did}/publicVersion/list`])
    );
  });

  it("looks the version up among what the user may open, for whoever is signed in: a private one shared with them too", async () => {
    const { dataset, workflow, asked } = addWorkflowThatReadsADataset({
      grants: [{ uid: admin.uid, privilege: "READ" }],
    });
    renderApp(`/workflows/${workflow.wid}`, { signedIn: signedInUserFor(admin) });

    const details = await openVersion();

    expect(await within(details).findByText("Palmer Archipelago penguins")).toBeInTheDocument();
    expect(await within(details).findByRole("link", { name: "Open" })).toHaveAttribute(
      "href",
      `/datasets/${dataset.did}?version=${dataset.versions[0].dvid}`
    );
    expect(new Set(asked)).toEqual(
      new Set([`/api/dataset/${dataset.did}`, `/api/dataset/${dataset.did}/version/list`])
    );
  });

  it("sends a guest to sign in for a workflow that is not public, and back to it afterwards", async () => {
    const { wid } = addWorkflow(db, { name: "Private one", ownerUid: reader.uid });

    const { router } = renderApp(`/workflows/${wid}`);

    expect(await screen.findByRole("heading", { name: "Sign in to Texera" })).toBeInTheDocument();
    expect(router.state.location.search).toEqual({ redirect: `/workflows/${wid}` });
  });

  it("leaves the editor when its user's sign-in ends: for the public copy, or to sign in where there is none", async () => {
    const { wid: publicId } = addPublicWorkflow();
    const { wid: privateId } = addWorkflow(db, { name: "Private one", ownerUid: reader.uid });
    addComputingUnit(db, { name: "Small unit" });

    const onPublic = renderApp(`/workflows/${publicId}`, { signedIn: signedInUserFor(reader) });
    await screen.findByRole("toolbar", { name: "Workflow" }, { timeout: 5000 });
    signOut();
    expect(await screen.findByText("The public copy, as its owner shows it to everyone.")).toBeInTheDocument();
    expect(screen.queryByRole("toolbar", { name: "Workflow" })).not.toBeInTheDocument();
    onPublic.unmount();

    const onPrivate = renderApp(`/workflows/${privateId}`, { signedIn: signedInUserFor(reader) });
    await screen.findByRole("toolbar", { name: "Workflow" }, { timeout: 5000 });
    signOut();
    expect(await screen.findByRole("heading", { name: "Sign in to Texera" })).toBeInTheDocument();
    expect(onPrivate.router.state.location.search).toEqual({ redirect: `/workflows/${privateId}` });
  });
});

describe("the editor's panels", () => {
  /** The views of the workspace panel's rail, from top to bottom. */
  const railOrder = () =>
    within(screen.getByRole("tablist", { name: "Workspace" }))
      .getAllByRole("tab")
      .map(tab => tab.getAttribute("aria-label"));

  it("keeps the workspace in a panel with a rail of its views, which stays when the panel is minimized", async () => {
    const { wid } = addPenguinWorkflow();
    const { user } = await openEditor(wid);
    expect(railOrder()).toEqual(["On this workflow", "Operators", "Versions", "Executions", "Settings"]);
    const workspace = screen.getByRole("region", { name: "On this workflow" });
    expect(within(workspace).getByRole("button", { name: "Put a resource on this workflow" })).toBeVisible();

    await user.click(within(workspace).getByRole("button", { name: "Minimize On this workflow" }));
    expect(screen.queryByRole("region", { name: "On this workflow" })).not.toBeInTheDocument();

    await user.click(within(screen.getByRole("tablist", { name: "Workspace" })).getByRole("tab", { name: "Versions" }));
    expect(await screen.findByRole("region", { name: "Versions" })).toBeVisible();
  });

  it("puts the rail's views in the order the user moves them to with the keyboard, and keeps it", async () => {
    const { wid } = addPenguinWorkflow();
    const { user, unmount } = await openEditor(wid);
    const settings = () => screen.getByRole("tab", { name: "Settings" });
    const moveUp = async () => {
      settings().focus();
      await user.keyboard("{Alt>}{ArrowUp}{/Alt}");
    };

    await moveUp();
    expect(railOrder()).toEqual(["On this workflow", "Operators", "Versions", "Settings", "Executions"]);
    expect(screen.getByText("Settings is now 4 of 5 in the rail.")).toBeInTheDocument();
    await waitFor(() => expect(settings()).toHaveFocus());
    await moveUp();
    await moveUp();
    await moveUp();
    expect(railOrder()).toEqual(["Settings", "On this workflow", "Operators", "Versions", "Executions"]);
    // The first view goes no higher.
    await moveUp();
    expect(railOrder()).toEqual(["Settings", "On this workflow", "Operators", "Versions", "Executions"]);

    unmount();
    await openEditor(wid);
    expect(railOrder()).toEqual(["Settings", "On this workflow", "Operators", "Versions", "Executions"]);
  });

  it("keeps the place of a view that someone does not see when they move the others", async () => {
    const { wid } = addPenguinWorkflow({ grants: [{ uid: reader.uid, privilege: "READ" }] });
    const { user, unmount } = await openEditor(wid, signedInUserFor(reader));
    expect(railOrder()).toEqual(["On this workflow", "Versions", "Executions", "Settings"]);

    screen.getByRole("tab", { name: "Settings" }).focus();
    await user.keyboard("{Alt>}{ArrowUp}{/Alt}");
    expect(railOrder()).toEqual(["On this workflow", "Versions", "Settings", "Executions"]);

    // In the same browser, someone who may add operations has the operators where they were.
    unmount();
    await openEditor(wid);
    expect(railOrder()).toEqual(["On this workflow", "Operators", "Versions", "Settings", "Executions"]);
  });

  it("folds the list of what is on the workflow and the chat, which stay folded when the page is opened again", async () => {
    const { wid } = addPenguinWorkflow();
    const { user, unmount } = await openEditor(wid);
    // The chat with the agent comes beside the canvas, in a panel of its own.
    expect(screen.getByRole("region", { name: "Agent" })).toBeVisible();

    await user.click(screen.getByRole("button", { name: "Minimize On this workflow" }));
    await user.click(screen.getByRole("button", { name: "Minimize Agent" }));
    expect(screen.queryByRole("region", { name: "On this workflow" })).not.toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Agent" })).not.toBeInTheDocument();

    unmount();
    const { user: again } = await openEditor(wid);
    expect(screen.queryByRole("region", { name: "On this workflow" })).not.toBeInTheDocument();
    await again.click(screen.getByRole("tab", { name: "On this workflow" }));
    expect(await screen.findByRole("region", { name: "On this workflow" })).toBeVisible();
    expect(screen.queryByRole("region", { name: "Agent" })).not.toBeInTheDocument();
  });

  it("keeps what an execution printed minimized until the user shows it, and then as they leave it", async () => {
    const { wid } = addPenguinWorkflow();
    const { user } = await openEditor(wid);
    const execute = () => screen.getByRole("button", { name: "Execute" });
    await waitFor(() => expect(execute()).toBeEnabled());
    await user.click(execute());
    const minimized = await standing("Completed");
    expect(screen.queryByRole("region", { name: "Execution" })).not.toBeInTheDocument();

    await user.click(minimized);
    expect(within(screen.getByRole("region", { name: "Execution" })).getByText("Nothing was printed")).toBeVisible();

    // Shown, it stays while another execution is under way, and minimized, it stays minimized.
    await waitFor(() => expect(execute()).toBeEnabled());
    await user.click(execute());
    await waitFor(() => expect(execute()).toBeEnabled());
    expect(within(screen.getByRole("region", { name: "Execution" })).getByRole("status")).toHaveTextContent(
      "Completed"
    );
    await user.click(screen.getByRole("button", { name: "Minimize Execution" }));
    await user.click(execute());
    await waitFor(() => expect(execute()).toBeEnabled());
    expect(await standing("Completed")).toBeVisible();
    expect(screen.queryByRole("region", { name: "Execution" })).not.toBeInTheDocument();
  });
});

describe("the canvas's menu, the clipboard and comments", () => {
  it("duplicates an operation from the menu on it, down and to the right of it, with its settings and what it reads", async () => {
    const { wid } = addPenguinWorkflow();
    const { user } = await openEditor(wid);

    await user.click(within(await openMenu("limit")).getByRole("menuitem", { name: /Duplicate/ }));

    expect(operationsOnCanvas()).toEqual(["CSV File Scan", "Filter", "Limit", "Limit"]);
    await waitFor(() => expect(savedContent(wid).operations).toHaveLength(4));
    const copy = savedContent(wid).operations.find(each => each.operatorType === "Limit" && each.id !== "limit")!;
    const original = savedOperation(wid, "limit")!;
    expect(copy.settings.limit).toBe(5);
    expect(copy.position.x).toBeGreaterThan(original.position.x);
    expect(copy.position.y).toBeGreaterThan(original.position.y);
    // It reads what the limit reads: the result of the filter.
    expect(savedContent(wid).reads.filter(each => each.operation === copy.id)).toEqual([
      expect.objectContaining({ resource: "filter:output-0", port: "input-0" }),
    ]);
  });

  it("copies the selected operations with the keyboard and pastes them with the read between them, under new ids", async () => {
    const { wid } = addPenguinWorkflow();
    const { user } = await openEditor(wid);
    clickOnCanvas(markOf("Filter"));
    await user.keyboard("{Control>}");
    clickOnCanvas(markOf("Limit"));
    await user.keyboard("{/Control}");
    // What is copied in the card that the click opened is the card's: closing it gives the keyboard back to the
    // canvas, where what is selected is copied.
    await user.keyboard("{Escape}");
    expect(markOf("Limit")).toHaveFocus();

    await user.paste(copyFromCanvas());

    expect(operationsOnCanvas()).toEqual(["CSV File Scan", "Filter", "Filter", "Limit", "Limit"]);
    // The read between the copies, and the copy of the filter's read of the scan, which stays on the workflow.
    await waitFor(() => expect(savedContent(wid).reads).toHaveLength(5));
    const ids = savedContent(wid).operations.map(each => each.id);
    expect(new Set(ids).size).toBe(5);
  });

  it("takes nothing from the clipboard that is not a piece of a workflow", async () => {
    const { wid } = addPenguinWorkflow();
    const { user } = await openEditor(wid);
    await openCard("Limit");
    // Closing the card gives the keyboard back to the operation's mark on the canvas.
    await user.keyboard("{Escape}");
    expect(markOf("Limit")).toHaveFocus();

    await user.paste("select * from penguins");

    expect(operationsOnCanvas()).toEqual(["CSV File Scan", "Filter", "Limit"]);
  });

  it("leaves an operation out of executions from the menu on it, and keeps the results of several at once", async () => {
    const { wid } = addPenguinWorkflow();
    const { user } = await openEditor(wid);

    const menu = await openMenu("filter");
    expect(within(menu).getByRole("menuitemcheckbox", { name: "Keep the result" })).not.toBeChecked();
    await user.click(within(menu).getByRole("menuitemcheckbox", { name: "Leave out of executions" }));
    await waitFor(() => expect(savedOperation(wid, "filter")).toMatchObject({ disabled: true }));
    expect(
      within(await openMenu("filter")).getByRole("menuitemcheckbox", { name: "Leave out of executions" })
    ).toBeChecked();
    await user.keyboard("{Escape}");

    markOf("Limit").focus();
    await user.keyboard("{Control>}a{/Control}");
    await user.click(within(await openMenu("limit")).getByRole("menuitemcheckbox", { name: "Keep the results" }));

    await waitFor(() => expect(savedContent(wid).results.every(each => each.kept)).toBe(true));
  });

  it("executes the workflow up to an operation from the menu on it, keeping each result marked to keep before it", async () => {
    const { wid } = addPenguinWorkflow();
    const { user } = await openEditor(wid);
    await waitFor(() => expect(screen.getByRole("button", { name: "Execute" })).toBeEnabled());
    await user.click(within(await openMenu("scan")).getByRole("menuitemcheckbox", { name: "Keep the result" }));
    await waitFor(() =>
      expect(savedContent(wid).results.find(each => each.id === "scan:output-0")).toMatchObject({ kept: true })
    );

    await user.click(within(await openMenu("filter")).getByRole("menuitem", { name: "Execute up to here" }));

    await standing("Completed");
    expect(await keptTile("CSV File Scan", "3 rows")).toBeVisible();
    expect(await keptTile("Filter", "2 rows")).toBeVisible();
    // The operation after it was not executed.
    expect(tileOf("Limit")).toHaveTextContent("Result of Limit, not executed yet:");
  });

  it("starts a comment where the empty canvas is right-clicked, and takes replies to it", async () => {
    const { wid } = addPenguinWorkflow();
    const { user } = await openEditor(wid);

    await user.click(within(await openMenu()).getByRole("menuitem", { name: "Comment here" }));
    const thread = await screen.findByRole("region", { name: "Comments" });
    expect(within(thread).getByRole("heading", { name: "New comment" })).toBeInTheDocument();
    await user.type(within(thread).getByRole("textbox", { name: "Write a comment" }), "Check the units");
    await user.click(within(thread).getByRole("button", { name: "Comment" }));

    expect(within(canvas()).getByLabelText("Comment by texera")).toHaveTextContent("Check the units");
    // The comment is a note on the canvas now, which is selected, and its thread is the note's.
    const replies = await screen.findByRole("region", { name: "Comments" });
    expect(within(replies).getByRole("heading", { name: "Comments" })).toBeInTheDocument();
    await user.type(
      within(replies).getByRole("textbox", { name: "Write a comment" }),
      "They are grams{Control>}{Enter}{/Control}"
    );
    expect(within(canvas()).getByLabelText("Comment by texera")).toHaveTextContent("1 reply");
    await waitFor(() =>
      expect(savedContent(wid).notes[0].comments.map(comment => comment.content)).toEqual([
        "Check the units",
        "They are grams",
      ])
    );
  });

  it("selects a read from the keyboard on its line, and deletes it with the key", async () => {
    const { wid } = addPenguinWorkflow();
    const { user } = await openEditor(wid);
    const line = within(canvas()).getByRole("group", { name: "Limit reads the result of Filter" });

    line.focus();
    await user.keyboard("{Enter}");
    await waitFor(() => expect(line).toHaveClass("selected"));
    await user.keyboard("{Delete}");

    await waitFor(() => expect(savedContent(wid).reads.map(each => each.id)).not.toContain("filter->limit:0"));
    expect(within(canvas()).queryByRole("group", { name: "Limit reads the result of Filter" })).not.toBeInTheDocument();
  });

  it("takes a read away from the card of the operation that reads it", async () => {
    const { wid } = addPenguinWorkflow();
    const { user } = await openEditor(wid);
    const card = await openCard("Limit");

    const reads = within(card).getByRole("region", { name: "Reads" });
    await user.click(
      within(reads).getByRole("button", { name: "Remove the read of the result of Filter into Input 1" })
    );

    await waitFor(() => expect(savedContent(wid).reads.map(each => each.id)).not.toContain("filter->limit:0"));
    expect(within(card).queryByRole("region", { name: "Reads" })).not.toBeInTheDocument();
  });

  it("opens the thread of a comment from the keyboard", async () => {
    const workflow = addPenguinWorkflow();
    const question = note(
      "note-1",
      { x: 0, y: 200 },
      {
        content: "Is mass in grams?",
        creationTime: "2026-11-18T09:00:00.000Z",
        creatorName: "Reader",
        creatorID: reader.uid,
      }
    );
    workflow.content = JSON.stringify({ ...savedContent(workflow.wid), notes: [question] });
    const { user } = await openEditor(workflow.wid);

    within(canvas()).getByRole("button", { name: "Open the comment by Reader" }).focus();
    await user.keyboard("{Enter}");

    expect(await screen.findByRole("region", { name: "Comments" })).toHaveTextContent("Is mass in grams?");
  });

  it("lets the author change and delete their own comment, and no one else's", async () => {
    const workflow = addPenguinWorkflow();
    const question = note(
      "note-1",
      { x: 0, y: 200 },
      {
        content: "Is mass in grams?",
        creationTime: "2026-11-18T09:00:00.000Z",
        creatorName: "Reader",
        creatorID: reader.uid,
      },
      { content: "Yes", creationTime: "2026-11-18T09:05:00.000Z", creatorName: admin.name, creatorID: admin.uid }
    );
    workflow.content = JSON.stringify({ ...savedContent(workflow.wid), notes: [question] });
    const { user } = await openEditor(workflow.wid);

    clickOnCanvas(within(canvas()).getByLabelText("Comment by Reader"));
    const thread = await screen.findByRole("region", { name: "Comments" });
    expect(within(thread).getAllByRole("button", { name: "Edit your comment" })).toHaveLength(1);

    await user.click(within(thread).getByRole("button", { name: "Edit your comment" }));
    const text = within(thread).getByRole("textbox", { name: "Your comment" });
    await user.clear(text);
    await user.type(text, "Yes, grams");
    await user.click(within(thread).getByRole("button", { name: "Save" }));
    expect(thread).toHaveTextContent("Yes, grams");

    await user.click(within(thread).getByRole("button", { name: "Delete your comment" }));
    await waitFor(() =>
      expect(savedContent(workflow.wid).notes[0].comments.map(comment => comment.content)).toEqual([
        "Is mass in grams?",
      ])
    );
  });
});

describe("an operation's card", () => {
  it("opens from the operation's mark, one at a time, and closes with its button or Escape, back to the mark", async () => {
    const { wid } = addPenguinWorkflow();
    const { user } = await openEditor(wid);

    await openCard("Filter");
    const card = await openCard("Limit");
    expect(screen.queryByRole("region", { name: "Filter" })).not.toBeInTheDocument();
    expect(markOf("Limit")).toHaveAttribute("aria-expanded", "true");

    await user.click(within(card).getByRole("button", { name: "Close Limit" }));
    expect(screen.queryByRole("region", { name: "Limit" })).not.toBeInTheDocument();
    expect(markOf("Limit")).toHaveFocus();
    await openCard("CSV File Scan");
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("region", { name: "CSV File Scan" })).not.toBeInTheDocument();
    expect(markOf("CSV File Scan")).toHaveFocus();
  });

  it("keeps the operation when Backspace or Delete is pressed in a list of choices its open card opened", async () => {
    const { wid } = addPenguinWorkflow();
    const { user } = await openEditor(wid);
    const card = await openCard("Filter");

    // The list is drawn apart from the card, under the page's body, though it is the card's.
    await user.click(await within(card).findByRole("combobox", { name: "Attribute *" }));
    await screen.findAllByRole("option");
    await user.keyboard("{Backspace}{Delete}{Escape}");

    await waitFor(() => expect(screen.queryByRole("listbox")).not.toBeInTheDocument());
    expect(operationsOnCanvas()).toEqual(["CSV File Scan", "Filter", "Limit"]);
    expect(screen.getByRole("region", { name: "Filter" })).toBeVisible();
  });

  it("keeps what is pressed, copied, cut, pasted or right-clicked in it from the canvas, which acts on what is selected", async () => {
    const { wid } = addPenguinWorkflow();
    const { user } = await openEditor(wid);
    // A piece of the workflow on the clipboard, copied on the canvas.
    await openCard("Filter");
    await user.keyboard("{Escape}");
    const copied = copyFromCanvas();
    expect(readPiece(copied)).toBeDefined();
    const card = await openCard("Limit");
    expect(card).toHaveFocus();

    await user.keyboard("{Control>}d{/Control}{Control>}a{/Control}");
    expect(copyFromCanvas()).toBe("");
    copyFromCanvas("cut");
    await user.paste(copied);
    // Nothing took the right-click: the browser's own menu opens there, for what is in the card.
    expect(fireEvent.contextMenu(card)).toBe(true);

    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(operationsOnCanvas()).toEqual(["CSV File Scan", "Filter", "Limit"]);
    expect(nodeOf("scan")).not.toHaveClass("selected");
    expect(card).toBeVisible();
  });

  it("gives the keyboard to the canvas once its operation is removed from it, where Ctrl+Z brings the operation back", async () => {
    const { wid } = addPenguinWorkflow();
    const { user } = await openEditor(wid);
    const card = await openCard("Limit");

    await user.click(within(card).getByRole("button", { name: "Remove Limit" }));

    await waitFor(() => expect(operationsOnCanvas()).toEqual(["CSV File Scan", "Filter"]));
    expect(canvas()).toHaveFocus();
    await user.keyboard("{Control>}z{/Control}");
    await waitFor(() => expect(operationsOnCanvas()).toEqual(["CSV File Scan", "Filter", "Limit"]));
  });

  it("closes the card of an operation someone else removes, and does not open it when they bring it back", async () => {
    const { wid } = addPenguinWorkflow();
    const { user } = await openEditor(wid);
    const grace = await coEditor(wid, "Grace");
    await waitFor(() => expect(grace.document.content().operations).toHaveLength(3));
    await openCard("Limit");
    await user.click(screen.getByRole("tab", { name: "Operators" }));
    const search = screen.getByRole("searchbox", { name: "Search operators" });
    await user.type(search, "so");

    grace.document.remove(["limit"]);
    await waitFor(() => expect(operationsOnCanvas()).toEqual(["CSV File Scan", "Filter"]));
    grace.document.undo();
    await waitFor(() => expect(operationsOnCanvas()).toEqual(["CSV File Scan", "Filter", "Limit"]));

    // Its card would take the keyboard from what this user is doing now.
    expect(screen.queryByRole("region", { name: "Limit" })).not.toBeInTheDocument();
    expect(search).toHaveFocus();
    expect(search).toHaveValue("so");
  });

  it("no longer selects what someone else removes, as the others are told, nor when they bring it back", async () => {
    const { wid } = addPenguinWorkflow();
    await openEditor(wid);
    const grace = await coEditor(wid, "Grace");
    const mine = () => grace.room.state().collaborators.map(each => each.selection);
    clickOnCanvas(markOf("Filter"));
    await waitFor(() => expect(mine()).toEqual([["filter"]]));

    grace.document.remove(["filter"]);
    await waitFor(() => expect(mine()).toEqual([[]]));
    grace.document.undo();

    await waitFor(() => expect(operationsOnCanvas()).toEqual(["CSV File Scan", "Filter", "Limit"]));
    expect(nodeOf("filter")).not.toHaveClass("selected");
    expect(mine()).toEqual([[]]);
  });

  it("keeps the operation when Backspace or Delete is typed in its open card, which the key on its mark deletes", async () => {
    const { wid } = addPenguinWorkflow();
    const { user } = await openEditor(wid);
    const scanCard = await openCard("CSV File Scan");

    within(scanCard).getByRole("checkbox", { name: "Header *" }).focus();
    await user.keyboard("{Backspace}{Delete}");
    const limitCard = await openCard("Limit");
    await user.type(within(limitCard).getByLabelText("Limit *"), "{Backspace}{Delete}");

    expect(operationsOnCanvas()).toEqual(["CSV File Scan", "Filter", "Limit"]);
    // The key on the selected operation's mark still deletes it.
    await user.click(within(limitCard).getByRole("button", { name: "Close Limit" }));
    await user.keyboard("{Backspace}");
    await waitFor(() => expect(operationsOnCanvas()).toEqual(["CSV File Scan", "Filter"]));
  });

  it("keeps an operation's result from the menu on it, in the workflow everyone in the room shares", async () => {
    const { wid } = addPenguinWorkflow();
    const { user } = await openEditor(wid);
    const grace = await coEditor(wid, "Grace");
    const keep = async () =>
      within(await openMenu("filter")).getByRole("menuitemcheckbox", { name: "Keep the result" });
    const keptInRoom = () => grace.document.content().results.find(each => each.id === "filter:output-0")?.kept;

    await user.click(await keep());

    await waitFor(() => expect(keptInRoom()).toBe(true));
    await waitFor(() =>
      expect(savedContent(wid).results.find(each => each.id === "filter:output-0")).toMatchObject({ kept: true })
    );
    const checked = await keep();
    expect(checked).toBeChecked();
    await user.click(checked);
    await waitFor(() => expect(keptInRoom()).toBe(false));
  });

  it("executes the workflow up to an operation from its result, keeping each result marked to keep before it", async () => {
    const { wid } = addPenguinWorkflow();
    const { user } = await openEditor(wid);
    await user.click(within(await openMenu("scan")).getByRole("menuitemcheckbox", { name: "Keep the result" }));
    const upTo = within(canvas()).getByRole("button", { name: "Execute up to Filter" });
    await waitFor(() => expect(upTo).toHaveAttribute("aria-disabled", "false"));

    clickOnCanvas(upTo);

    await standing("Completed");
    expect(await keptTile("CSV File Scan", "3 rows")).toBeVisible();
    expect(await keptTile("Filter", "2 rows")).toBeVisible();
    // The operation after it was not executed.
    expect(tileOf("Limit")).toHaveTextContent("Result of Limit, not executed yet:");
  });

  it("says on its result why the workflow cannot be executed up to an operation", async () => {
    const { wid } = addPenguinWorkflow();
    const { user } = await openEditor(wid);

    await user.click(screen.getByRole("tab", { name: "Operators" }));
    await user.click(screen.getByRole("button", { name: "Sort" }));

    const upTo = within(canvas()).getByRole("button", { name: "Execute up to Sort" });
    await waitFor(() => expect(upTo).toHaveAccessibleDescription("Attributes is not set."));
    expect(upTo).toHaveAttribute("aria-disabled", "true");
  });
});

describe("an operation someone else is editing", () => {
  /** Whether an operation's mark says that someone else is at it, by their name. */
  const withWhom = (name: string, who?: string) =>
    expect(markOf(name)).toHaveAttribute("title", who ? `${name} · with ${who}` : name);

  it("is left to them: it shows who, opens here only to read, and changes nothing here, but it moves", async () => {
    const { wid } = addPenguinWorkflow();
    const { user } = await openEditor(wid);
    const grace = await coEditor(wid, "Grace");

    grace.room.edit("scan");

    await waitFor(() => withWhom("CSV File Scan", "Grace"));
    // Its mark opens it to read: nothing in it changes it, and the others are told of no card.
    const card = await openCard("CSV File Scan");
    expect(within(card).getByLabelText("Name")).toBeDisabled();
    expect(within(card).getByLabelText("Offset")).toBeDisabled();
    expect(within(card).queryByRole("button", { name: "Remove CSV File Scan" })).not.toBeInTheDocument();
    await waitFor(() => expect(grace.room.state().collaborators).toMatchObject([{ selection: ["scan"] }]));
    expect(toldBy(grace)).toBeUndefined();
    await user.click(within(card).getByRole("button", { name: "Close CSV File Scan" }));

    // Neither its key nor the menu on it deletes it, cuts it, keeps its result or leaves it out.
    await user.keyboard("{Delete}{Backspace}");
    const menu = await openMenu("scan");
    const items = [
      within(menu).getByRole("menuitem", { name: /^Delete/ }),
      within(menu).getByRole("menuitem", { name: /^Cut/ }),
      within(menu).getByRole("menuitemcheckbox", { name: "Keep the result" }),
      within(menu).getByRole("menuitemcheckbox", { name: "Leave out of executions" }),
    ];
    for (const item of items) {
      expect(item).toHaveAttribute("aria-disabled", "true");
      expect(item).toHaveAccessibleDescription("Grace is editing");
    }
    // Choosing one does nothing: the menu stays open.
    await user.click(items[0]);
    await user.click(items[3]);
    expect(items[0]).toBeInTheDocument();
    await user.keyboard("{Escape}");
    expect(operationsOnCanvas()).toEqual(["CSV File Scan", "Filter", "Limit"]);
    expect(markOf("CSV File Scan").getAttribute("title")).not.toContain("left out of executions");

    // Where it stands is anyone's to change. What is saved then holds all that came before it, which left it as it was.
    dragRight("scan", 80);
    await waitFor(() => expect(savedOperation(wid, "scan")?.position.x).toBeGreaterThan(scan.position.x));
    expect(savedOperation(wid, "scan")).not.toHaveProperty("disabled", true);
  });

  it("keeps what it reads when the key on its mark deletes what is selected", async () => {
    const { wid } = addPenguinWorkflow();
    const { user } = await openEditor(wid);
    const grace = await coEditor(wid, "Grace");
    grace.room.edit("filter");
    await waitFor(() => withWhom("Filter", "Grace"));
    const card = await openCard("Filter");
    await user.click(within(card).getByRole("button", { name: "Close Filter" }));

    await user.keyboard("{Delete}");

    expect(operationsOnCanvas()).toEqual(["CSV File Scan", "Filter", "Limit"]);
    expect(within(canvas()).getByRole("group", { name: "Filter reads the result of CSV File Scan" })).toBeVisible();
  });

  it("opens here to change once whoever was editing it is done, or has left", async () => {
    const { wid } = addPenguinWorkflow();
    const { user } = await openEditor(wid);
    const grace = await coEditor(wid, "Grace");

    grace.room.edit("scan");
    await waitFor(() => withWhom("CSV File Scan", "Grace"));
    grace.room.edit(undefined);
    await waitFor(() => withWhom("CSV File Scan"));
    const card = await openCard("CSV File Scan");
    expect(within(card).getByLabelText("Offset")).toBeEnabled();
    await waitFor(() => expect(toldBy(grace)).toMatchObject({ operatorId: "scan" }));
    await user.click(within(card).getByRole("button", { name: "Close CSV File Scan" }));

    grace.room.edit("scan");
    await waitFor(() => withWhom("CSV File Scan", "Grace"));
    grace.room.leave();
    await waitFor(() => withWhom("CSV File Scan"));
    expect(within(await openCard("CSV File Scan")).getByLabelText("Offset")).toBeEnabled();
  });

  it("stays with whoever opened it first when two open it at once, and closes for the other", async () => {
    const { wid } = addPenguinWorkflow();
    await openEditor(wid);
    const grace = await coEditor(wid, "Grace");

    // This user opens the Limit, and Grace opened it a moment before, though her word of it comes after.
    await openCard("Limit");
    await waitFor(() => expect(toldBy(grace)).toMatchObject({ operatorId: "limit" }));
    const earlier = toldBy(grace)!.since - 1000;
    const now = vi.spyOn(Date, "now").mockReturnValueOnce(earlier);
    grace.room.edit("limit");
    now.mockRestore();

    await waitFor(() => expect(screen.queryByRole("region", { name: "Limit" })).not.toBeInTheDocument());
    withWhom("Limit", "Grace");
    // The keyboard that was in the card goes back to the mark that opened it.
    expect(markOf("Limit")).toHaveFocus();
    await waitFor(() => expect(toldBy(grace)).toBeUndefined());
    // It opens again, to read.
    expect(within(await openCard("Limit")).getByLabelText("Limit *")).toBeDisabled();

    // This user opens the Filter before Grace does: it stays this user's.
    const card = await openCard("Filter");
    await waitFor(() => expect(toldBy(grace)).toMatchObject({ operatorId: "filter" }));
    grace.room.edit("filter");
    grace.room.select(["filter"]);
    // Her word of it comes before what she selects.
    await waitFor(() => withWhom("Filter", "Grace"));
    expect(card).toBeVisible();
    expect(within(card).getByLabelText("Name")).toBeEnabled();
    expect(holderOf("filter", [grace.room.state().me!, ...grace.room.state().collaborators])).toMatchObject({
      name: admin.name,
    });
  });

  it("keeps the code open that was opened from a card someone else turns out to hold, to type in", async () => {
    const { wid } = addCodeWorkflow();
    const { user } = await openEditor(wid);
    const grace = await coEditor(wid, "Grace");
    await openCard("Python UDF");
    const { panel, editor } = await openCode(user, "Python UDF");
    await waitFor(() => expect(toldBy(grace)).toMatchObject({ operatorId: "udf" }));

    // Grace opened the card a moment before this user, though her word of it comes after.
    const now = vi.spyOn(Date, "now").mockReturnValueOnce(toldBy(grace)!.since - 1000);
    grace.room.edit("udf");
    now.mockRestore();

    await waitFor(() => expect(screen.queryByRole("region", { name: "Python UDF" })).not.toBeInTheDocument());
    withWhom("Python UDF", "Grace");
    // Code is shared text that everyone types into: no one holds it.
    expect(panel).toBeInTheDocument();
    typeAtStart(editor, "# mine\n");
    await waitFor(() => expect(grace.document.code("udf")!.toJSON()).toContain("# mine"));
  });

  it("opens to read for someone who may change the workflow, telling nobody, with its code to type in", async () => {
    const { wid } = addCodeWorkflow();
    const { user } = await openEditor(wid);
    const grace = await coEditor(wid, "Grace");
    grace.room.edit("udf");
    await waitFor(() => withWhom("Python UDF", "Grace"));

    const card = await openCard("Python UDF");
    expect(within(card).getByLabelText("Name")).toBeDisabled();
    expect(within(card).getByLabelText("Worker count *")).toBeDisabled();
    // Code is shared text that no one holds: it opens to type in.
    const { editor } = await openCode(user, "Python UDF");
    typeAtStart(editor, "# mine\n");
    await waitFor(() => expect(grace.document.code("udf")!.toJSON()).toContain("# mine"));
    expect(toldBy(grace)).toBeUndefined();

    // Once she is done, the card stays as it was opened, to read, and opened again, it opens to change.
    grace.room.edit(undefined);
    await waitFor(() => withWhom("Python UDF"));
    expect(within(card).getByLabelText("Worker count *")).toBeDisabled();
    expect(toldBy(grace)).toBeUndefined();
    await user.click(within(card).getByRole("button", { name: "Close Python UDF" }));
    expect(within(await openCard("Python UDF")).getByLabelText("Worker count *")).toBeEnabled();
    await waitFor(() => expect(toldBy(grace)).toMatchObject({ operatorId: "udf" }));
  });

  it("is, to everyone else, the one whose card this user has open, until they close it", async () => {
    const { wid } = addPenguinWorkflow();
    const { user } = await openEditor(wid);
    const grace = await coEditor(wid, "Grace");

    await openCard("Limit");
    await waitFor(() => expect(toldBy(grace)).toMatchObject({ operatorId: "limit" }));
    const card = await openCard("Filter");
    await waitFor(() => expect(toldBy(grace)).toMatchObject({ operatorId: "filter" }));
    await user.click(within(card).getByRole("button", { name: "Close Filter" }));

    await waitFor(() => expect(toldBy(grace)).toBeUndefined());
    expect(screen.queryByRole("region", { name: "Limit" })).not.toBeInTheDocument();
  });

  it("opens to read for someone who may only view the workflow too, while they edit it, telling nobody", async () => {
    const { wid } = addPenguinWorkflow({ grants: [{ uid: reader.uid, privilege: "READ" }] });
    // Grace is the owner, in a browser of her own.
    signInAs(admin);
    const grace = await coEditor(wid, "Grace");
    const edit = vi.spyOn(WorkflowRoom.prototype, "edit");
    onTestFinished(() => edit.mockRestore());
    await openEditor(wid, signedInUserFor(reader));

    grace.room.edit("limit");
    await waitFor(() => withWhom("Limit", "Grace"));
    const card = await openCard("Limit");
    expect(within(card).getByLabelText("Limit *")).toBeDisabled();

    // A card open only to read stays as it is, whether she is done or opens it anew.
    grace.room.edit(undefined);
    await waitFor(() => withWhom("Limit"));
    grace.room.edit("limit");
    await waitFor(() => withWhom("Limit", "Grace"));
    expect(card).toBeVisible();
    const toldByThisUser = edit.mock.calls.filter((_, call) => edit.mock.contexts[call] !== grace.room);
    expect(toldByThisUser.length).toBeGreaterThan(0);
    expect(toldByThisUser.every(([operatorId]) => operatorId === undefined)).toBe(true);
  });

  it("is not opened here for whoever follows the one editing it, until they open it themselves, to read", async () => {
    const { wid } = addPenguinWorkflow();
    const { user } = await openEditor(wid);
    const grace = await coEditor(wid, "Grace");
    await user.click(await screen.findByRole("button", { name: "Follow Grace" }));

    grace.room.select(["filter"]);
    grace.room.edit("filter");

    await waitFor(() => withWhom("Filter", "Grace"));
    await waitFor(() => expect(grace.room.state().collaborators).toMatchObject([{ selection: ["filter"] }]));
    expect(screen.queryByRole("region", { name: "Filter" })).not.toBeInTheDocument();
    // Its mark is this user's own doing: it opens to read, and following her ends.
    const card = await openCard("Filter");
    expect(within(card).getByLabelText("Name")).toBeDisabled();
    expect(screen.getByRole("button", { name: "Follow Grace" })).toHaveAttribute("aria-pressed", "false");
    expect(toldBy(grace)).toBeUndefined();
  });

  it("is left out of what the menu and the keys change for several operations at once", async () => {
    const { wid } = addPenguinWorkflow();
    const { user } = await openEditor(wid);
    const grace = await coEditor(wid, "Grace");
    grace.room.edit("filter");
    await waitFor(() => withWhom("Filter", "Grace"));
    markOf("Limit").focus();
    await user.keyboard("{Control>}a{/Control}");
    const leaveOut = async () =>
      within(await openMenu("limit")).getByRole("menuitemcheckbox", { name: "Leave out of executions" });
    const kept = (id: string) => savedContent(wid).results.find(each => each.operation === id)?.kept;

    await user.click(await leaveOut());
    await user.click(within(await openMenu("limit")).getByRole("menuitemcheckbox", { name: "Keep the results" }));
    await waitFor(() => expect(savedOperation(wid, "limit")).toMatchObject({ disabled: true }));
    await waitFor(() => expect(kept("limit")).toBe(true));
    expect(savedOperation(wid, "scan")).toMatchObject({ disabled: true });
    expect(kept("scan")).toBe(true);
    expect(savedOperation(wid, "filter")).not.toHaveProperty("disabled", true);
    expect(kept("filter")).toBe(false);

    // A switch says how the operations it changes are set: the Filter, which is Grace's, has no say in it.
    const leftOut = await leaveOut();
    expect(leftOut).toBeChecked();
    await user.click(leftOut);
    // An operation turned back on is kept as one that was never left out.
    await waitFor(() => expect(savedOperation(wid, "limit")).not.toHaveProperty("disabled"));
    expect(savedOperation(wid, "scan")).not.toHaveProperty("disabled");

    markOf("Limit").focus();
    const cut = readPiece(copyFromCanvas("cut"));
    expect(cut?.operations.map(each => each.id).toSorted()).toEqual(["limit", "scan"]);
    expect(operationsOnCanvas()).toEqual(["Filter"]);
  });

  it("is not changed from the menu when everything selected is someone else's, which says who is editing", async () => {
    const { wid } = addPenguinWorkflow();
    const { user } = await openEditor(wid);
    const grace = await coEditor(wid, "Grace");
    const alan = await coEditor(wid, "Alan");
    grace.room.edit("filter");
    alan.room.edit("limit");
    await waitFor(() => withWhom("Filter", "Grace"));
    await waitFor(() => withWhom("Limit", "Alan"));
    clickOnCanvas(markOf("Filter"));
    await user.keyboard("{Control>}");
    clickOnCanvas(markOf("Limit"));
    await user.keyboard("{/Control}");

    const menu = await openMenu("limit");

    const items = [
      within(menu).getByRole("menuitem", { name: /^Delete/ }),
      within(menu).getByRole("menuitem", { name: /^Cut/ }),
      within(menu).getByRole("menuitemcheckbox", { name: "Keep the results" }),
      within(menu).getByRole("menuitemcheckbox", { name: "Leave out of executions" }),
    ];
    for (const item of items) {
      expect(item).toHaveAttribute("aria-disabled", "true");
      expect(item).toHaveAccessibleDescription("Grace and Alan are editing");
    }
    // What changes nothing that is there is anyone's to do.
    expect(within(menu).getByRole("menuitem", { name: /^Duplicate/ })).not.toHaveAttribute("aria-disabled");
  });
});

describe("the workflow's history", () => {
  const minute = 60_000;
  const start = Date.UTC(2026, 10, 18, 9, 0);
  const heavier = operation("Filter", "filter", { predicates: [{ attribute: "mass", condition: ">", value: "4000" }] });
  /** Four saves of the penguins: the scan, then a Filter after it, then a Limit, then the Filter's condition changed. */
  const savesOf = (did: number): [number, WorkflowContent][] => {
    const versions = [version("penguins", did, 1)];
    const reads = [readFile("penguins", "scan", "penguins.csv"), read("scan", "filter"), read("filter", "limit")];
    return [
      [start, workflowContent([scan], reads.slice(0, 1), versions)],
      [start + 2 * minute, workflowContent([scan, filter], reads.slice(0, 2), versions)],
      [start + 60 * minute, workflowContent([scan, filter, limit], reads, versions)],
      [start + 61 * minute, workflowContent([scan, heavier, limit], reads, versions)],
    ];
  };
  const addHistoryWorkflow = (grants: { uid: number; privilege: "READ" | "WRITE" }[] = []) => {
    const { did } = addPenguins();
    addComputingUnit(db, { name: "Small unit" });
    const saves = savesOf(did);
    return { ...addWorkflow(db, { name: "Heavy penguins", saves, grants }), saves };
  };
  /** How the version shown marks each operation on the canvas, by its name: Added, Removed, Changed, or "-". */
  const marksOnCanvas = (): Record<string, string> =>
    Object.fromEntries(
      [...canvas().querySelectorAll(".react-flow__node-mark")].map(node => [
        node.querySelector("button[aria-label]")?.getAttribute("aria-label") ?? "",
        node.textContent?.match(/Added|Removed|Changed/)?.[0] ?? "-",
      ])
    );
  /** Shows the version saved at a time of day, from the list of versions. */
  async function showVersion(user: UserEvent, time: RegExp) {
    await user.click(screen.getByRole("tab", { name: "Versions" }));
    await user.click(await screen.findByRole("button", { name: time }));
    return screen.getByRole("toolbar", { name: "Version" });
  }

  it("lists the versions in stretches of work, newest first, each saying what it changed", async () => {
    const { wid } = addHistoryWorkflow();
    const { user } = await openEditor(wid);

    await user.click(screen.getByRole("tab", { name: "Versions" }));

    const versions = await screen.findByRole("list", { name: "Versions" });
    const stretches = within(versions).getAllByRole("group");
    expect(stretches).toHaveLength(2);
    expect(stretches[0]).toHaveTextContent("Added Limit · Changed Filter");
    expect(
      within(versions)
        .getAllByRole("button")
        .map(button => button.textContent)
    ).toEqual([
      expect.stringContaining("Changed Filter"),
      expect.stringContaining("Added Limit"),
      expect.stringContaining("Added Filter"),
      expect.stringContaining("Created the workflow · Added CSV File Scan"),
    ]);
  });

  it("shows a version in place of the workflow, with what it changed marked, and steps to the one before", async () => {
    const { wid } = addHistoryWorkflow();
    const { user, router } = await openEditor(wid);

    const bar = await showVersion(user, /10:00:00/);

    expect(router.state.location.search).toEqual({ version: 3 });
    expect(bar).toHaveTextContent("The version of Nov 18, 2026, 10:00 AM");
    expect(marksOnCanvas()).toEqual({ "CSV File Scan": "-", Filter: "-", Limit: "Added" });
    expect(
      within(screen.getByRole("region", { name: "What changed" })).getByRole("region", { name: "Added" })
    ).toHaveTextContent("Limit");
    // Nothing is added to a version, nor put on it.
    expect(screen.queryByRole("tab", { name: "Operators" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Put a resource on this workflow" })).not.toBeInTheDocument();

    await user.click(within(bar).getByRole("button", { name: "The version before" }));
    expect(router.state.location.search).toEqual({ version: 2 });
    expect(marksOnCanvas()).toEqual({ "CSV File Scan": "-", Filter: "Added" });

    await user.click(within(bar).getByRole("button", { name: "Back to the workflow" }));
    expect(router.state.location.search).toEqual({});
    expect(operationsOnCanvas()).toEqual(["CSV File Scan", "Filter", "Limit"]);
  });

  it("opens the card of an operation in a version that is shown, to read, beside what the version changed", async () => {
    const { wid } = addHistoryWorkflow();
    const { user } = await openEditor(wid);
    await showVersion(user, /10:00:00/);

    const card = await openCard("Limit");

    expect(within(card).getByLabelText("Limit *")).toBeDisabled();
    expect(within(card).getByLabelText("Name")).toBeDisabled();
    expect(within(card).queryByRole("button", { name: "Remove Limit" })).not.toBeInTheDocument();
    // A version is looked at, not executed.
    expect(within(canvas()).queryByRole("button", { name: "Execute up to Limit" })).not.toBeInTheDocument();
    expect(screen.getByRole("region", { name: "What changed" })).toBeVisible();
  });

  it("tells nobody of a card opened in a version that is shown, which is only read there", async () => {
    const { wid } = addHistoryWorkflow();
    const { user } = await openEditor(wid);
    const grace = await coEditor(wid, "Grace");
    await openCard("Limit");
    await waitFor(() => expect(toldBy(grace)).toMatchObject({ operatorId: "limit" }));

    // Showing a version closes the card, and what it told.
    await showVersion(user, /10:00:00/);
    await waitFor(() => expect(toldBy(grace)).toBeUndefined());
    const edit = vi.spyOn(WorkflowRoom.prototype, "edit");
    onTestFinished(() => edit.mockRestore());
    await openCard("Limit");

    expect(edit).not.toHaveBeenCalledWith(expect.any(String));
  });

  it("shows no one editing an operation of a version that is shown, whose card opens to read", async () => {
    const { wid } = addHistoryWorkflow();
    const { user } = await openEditor(wid);
    const grace = await coEditor(wid, "Grace");
    grace.room.edit("limit");
    await waitFor(() => expect(markOf("Limit").getAttribute("title")).toContain("with Grace"));

    // The version is the workflow as it was, which no one is editing.
    await showVersion(user, /10:00:00/);

    expect(markOf("Limit").getAttribute("title")).not.toContain("Grace");
    const card = await openCard("Limit");
    expect(within(card).getByLabelText("Limit *")).toBeDisabled();
  });

  it("says how a setting changed, and compares a version with the workflow as it is now", async () => {
    const { wid } = addHistoryWorkflow();
    const { user } = await openEditor(wid);
    const bar = await showVersion(user, /10:01:00/);

    const changes = screen.getByRole("region", { name: "What changed" });
    expect(within(changes).getByRole("region", { name: "Changed" })).toHaveTextContent(/Predicates.*3600.*→.*4000/);

    await user.click(within(bar).getByRole("button", { name: "The version before" }));
    await user.click(within(bar).getByRole("combobox", { name: "Compared with" }));
    await user.click(screen.getByRole("option", { name: "Changes from the workflow now" }));
    expect(marksOnCanvas()).toEqual({ "CSV File Scan": "-", Filter: "Changed", Limit: "-" });
  });

  it("restores a version for everyone in the room, as one step that its user can undo", async () => {
    const { wid, saves } = addHistoryWorkflow();
    const { user } = await openEditor(wid);
    const grace = await coEditor(wid, "Grace");
    const bar = await showVersion(user, /9:02:00/);

    await user.click(within(bar).getByRole("button", { name: "Restore" }));

    expect(operationsOnCanvas()).toEqual(["CSV File Scan", "Filter"]);
    const notice = screen
      .getByText(/The version of Nov 18, 2026, 9:02.AM is restored/)
      .closest<HTMLElement>("[role=status]")!;
    await waitFor(() =>
      expect(
        grace.document
          .content()
          .operations.map(each => each.id)
          .toSorted()
      ).toEqual(["filter", "scan"])
    );
    await waitFor(() => expect(savedContent(wid).operations).toHaveLength(2));

    await user.click(within(notice).getByRole("button", { name: "Undo" }));
    expect(operationsOnCanvas()).toEqual(["CSV File Scan", "Filter", "Limit"]);
    await waitFor(() => expect(savedOperation(wid, "filter")?.settings).toEqual(saves[3][1].operations[1].settings));
  });

  it("copies a version into a new workflow of the user's, and opens it", async () => {
    const { wid, saves } = addHistoryWorkflow();
    const { user, router } = await openEditor(wid);

    await router.navigate({ to: "/workflows/$workflowId", params: { workflowId: wid }, search: { version: 2 } });
    await user.click(await screen.findByRole("button", { name: "Make a copy" }));

    await waitFor(() => expect(router.state.location.pathname).not.toBe(`/workflows/${wid}`));
    const copy = db.workflows.at(-1)!;
    expect(copy.name.replace(/\s/g, " ")).toBe("Heavy penguins (Nov 18, 2026, 9:02 AM)");
    expect(JSON.parse(copy.content)).toEqual(saves[1][1]);
  });

  it("opens the version that the address names, and lets someone who may only view look but not restore", async () => {
    const { wid } = addHistoryWorkflow([{ uid: reader.uid, privilege: "READ" }]);

    renderApp(`/workflows/${wid}?version=1`, { signedIn: signedInUserFor(reader) });

    const bar = await screen.findByRole("toolbar", { name: "Version" }, { timeout: 5000 });
    expect(bar).toHaveTextContent("The version of Nov 18, 2026, 9:00 AM");
    expect(within(bar).queryByRole("button", { name: "Restore" })).not.toBeInTheDocument();
    expect(within(bar).getByRole("button", { name: "Make a copy" })).toBeEnabled();
  });

  it("makes no version of a save that only moves what is on the workflow, and leaves the newest as it was", async () => {
    const { did } = addPenguins();
    addComputingUnit(db, { name: "Small unit" });
    // Saved as the room saves it, in its order, so that what the move changes is all that the next save changes.
    const saved = new WorkflowDocument();
    writeContent(saved.doc, penguinContent(did));
    const workflow = addWorkflow(db, { name: "Heavy penguins", content: saved.content() });
    const wid = workflow.wid;
    const { user } = await openEditor(wid);
    const [count, [, newest]] = [workflow.saves.length, workflow.saves.at(-1)!];
    const before = savedOperation(wid, "limit")!.position;

    dragRight("limit", 80);

    await waitFor(() => expect(savedOperation(wid, "limit")?.position.x).toBeGreaterThan(before.x));
    expect(workflow.saves).toHaveLength(count);
    expect(workflow.saves.at(-1)?.[1]).toBe(newest);
    // Any other change makes one, which holds where the Limit was moved to as well.
    const field = within(await openCard("Limit")).getByLabelText("Limit *");
    await user.clear(field);
    await user.type(field, "2");
    await waitFor(() => expect(workflow.saves).toHaveLength(count + 1));
    expect(workflow.saves.at(-2)?.[1]).toBe(newest);
    expect(workflow.saves.at(-1)?.[1].operations.find(each => each.id === "limit")).toMatchObject({
      settings: { limit: 2 },
      position: savedOperation(wid, "limit")?.position,
    });
  });
});

describe("the workflow's executions", () => {
  const at = (minute: number, second = 0) => Date.UTC(2026, 10, 18, 10, minute, second);

  async function openExecutions(user: UserEvent) {
    await user.click(screen.getByRole("tab", { name: "Executions" }));
    return screen.findByRole("list", { name: "Executions" });
  }

  it("lists the executions, newest first, with who started each, when, and how it ended", async () => {
    const { wid } = addPenguinWorkflow();
    addExecutionRecord(db, {
      wid,
      name: "First try",
      status: 4,
      reason: "unit lost",
      startingTime: at(0),
      lastUpdateTime: at(0, 3),
    });
    addExecutionRecord(db, { wid, name: "Second try", status: 3, startingTime: at(5), lastUpdateTime: at(5, 40) });
    const { user } = await openEditor(wid);

    const executions = await openExecutions(user);

    const items = within(executions).getAllByRole("listitem");
    expect(items.map(item => item.getAttribute("aria-label"))).toEqual(["Second try", "First try"]);
    expect(items[0]).toHaveTextContent(/Completed · by texera · Nov 18, 2026, 10:05.AM · took 40 s/);
    // Why it ended as it did, when the service says.
    expect(items[1]).toHaveTextContent("Failed: unit lost · by texera");

    await user.click(screen.getByRole("button", { name: "Failed" }));
    expect(within(screen.getByRole("list", { name: "Executions" })).getAllByRole("listitem")).toHaveLength(1);
  });

  it("keeps a record of an execution once it is executed", async () => {
    const { wid } = addPenguinWorkflow();
    const { user } = await openEditor(wid);
    await waitFor(() => expect(screen.getByRole("button", { name: "Execute" })).toBeEnabled());
    await user.click(screen.getByRole("button", { name: "Execute" }));
    await standing("Completed");

    const executions = await openExecutions(user);

    await waitFor(() => expect(within(executions).getByRole("listitem")).toHaveTextContent("Completed · by texera"));
  });

  it("renames, bookmarks and deletes an execution", async () => {
    const { wid } = addPenguinWorkflow();
    const { eid } = addExecutionRecord(db, { wid, name: "First try" });
    const { user } = await openEditor(wid);
    const executions = await openExecutions(user);
    const item = within(executions).getByRole("listitem", { name: "First try" });

    await user.click(within(item).getByRole("button", { name: "Rename" }));
    const name = within(item).getByRole("textbox", { name: "Name of the execution" });
    await user.clear(name);
    await user.type(name, "Heavy ones{Enter}");
    await waitFor(() => expect(db.executionRecords[0].name).toBe("Heavy ones"));

    const renamed = await within(executions).findByRole("listitem", { name: "Heavy ones" });
    await user.click(within(renamed).getByRole("button", { name: "Bookmark" }));
    await waitFor(() => expect(db.executionRecords[0].bookmarked).toBe(true));
    await waitFor(() =>
      expect(within(renamed).getByRole("button", { name: "Bookmark" })).toHaveAttribute("aria-pressed", "true")
    );

    await user.click(within(renamed).getByRole("button", { name: "Delete" }));
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(db.executionRecords.find(record => record.eid === eid)).toBeUndefined());
    expect(
      await within(screen.getByRole("region", { name: "Executions" })).findByText("Not executed yet")
    ).toBeVisible();
  });

  it("opens the version an execution executed, and shows what each operation did", async () => {
    const workflow = addPenguinWorkflow();
    const sample = (outputTupleCount: number, second: number, status: number) => ({
      operatorId: "filter",
      timestamp: at(0, second),
      inputTupleCount: 3,
      outputTupleCount,
      dataProcessingTime: second * 1e9,
      controlProcessingTime: 0,
      idleTime: 0,
      numWorkers: 1,
      status,
    });
    addExecutionRecord(db, { wid: workflow.wid, vid: 1, statistics: [sample(1, 1, 1), sample(2, 2, 3)] });
    const { user, router } = await openEditor(workflow.wid);
    const executions = await openExecutions(user);

    await user.click(within(executions).getByRole("button", { name: "Statistics" }));
    const statistics = await within(executions).findByRole("table", { name: "Statistics" });
    expect(
      within(statistics)
        .getAllByRole("row")
        .map(row => row.textContent)
    ).toEqual(["OperatorRowsTimeRows as they came", "Filter3 → 2 rows2 s"]);

    await user.click(within(executions).getByRole("button", { name: "Open its version" }));
    expect(router.state.location.search).toEqual({ version: 1 });
    expect(await screen.findByRole("toolbar", { name: "Version" })).toBeInTheDocument();
  });

  it("lets someone who may only view the workflow see its executions, and change none of them", async () => {
    const { wid } = addPenguinWorkflow({ grants: [{ uid: reader.uid, privilege: "READ" }] });
    addExecutionRecord(db, { wid, name: "First try" });
    const { user } = await openEditor(wid, signedInUserFor(reader));

    const executions = await openExecutions(user);

    expect(within(executions).getByRole("listitem", { name: "First try" })).toBeInTheDocument();
    expect(within(executions).queryByRole("button", { name: "Rename" })).not.toBeInTheDocument();
    expect(within(executions).queryByRole("button", { name: "Bookmark" })).not.toBeInTheDocument();
  });

  it("says so when the address names a version that the workflow does not have, and shows the workflow", async () => {
    const { wid } = addPenguinWorkflow();

    renderApp(`/workflows/${wid}?version=99`, { signedIn: signedInUserFor(admin) });

    expect(
      await screen.findByText("This workflow has no version 99 to show.", {}, { timeout: 5000 })
    ).toBeInTheDocument();
    await screen.findByLabelText("Workflow canvas");
    await waitFor(() => expect(operationsOnCanvas()).toEqual(["CSV File Scan", "Filter", "Limit"]));
  });
});

describe("an agent at work on the workflow", () => {
  /** Changes a workflow as an agent of the admin's does: one batch, through the Texera API. */
  const agentEdits = (wid: number, batch: object) =>
    askSharedEditing({
      method: "PATCH",
      path: `/rooms/${wid}/graph`,
      authorization: `Bearer ${signedInUserFor(admin).token}`,
      agent: { name: "Claude Code", mode: "manual" },
      body: JSON.stringify(batch),
    });

  it("is shown with whom it works for, and leads that person's canvas to what it wrote, until they go their own way", async () => {
    const { wid } = addPenguinWorkflow();
    await openEditor(wid);

    await agentEdits(wid, { operations: [{ id: "filter", name: "Heavy ones" }] });

    const follow = await screen.findByRole("button", { name: "Follow Claude Code, for texera" });
    await waitFor(() => expect(follow).toHaveAttribute("aria-pressed", "true"));
    expect(screen.getByRole("list", { name: "Also editing" })).toHaveTextContent("Following Claude Code, for texera");
    expect(markOf("Heavy ones")).toHaveAttribute("title", "Heavy ones · Filter · with Claude Code, for texera");
    // Its mark says where it is: a pointer would lie on what the operation makes for as long as the agent stays.
    expect(canvas().querySelector('[aria-label="Pointer of Claude Code, for texera"]')).not.toBeInTheDocument();

    await openCard("Limit");
    expect(follow).toHaveAttribute("aria-pressed", "false");
    await agentEdits(wid, { operations: [{ id: "scan", name: "Read penguins" }] });
    expect(await within(canvas()).findByRole("button", { name: "Read penguins" })).toBeVisible();
    // It is still there to follow, and this user's own card stays open.
    expect(follow).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByRole("region", { name: "Limit" })).toBeVisible();
  });

  it("does not lead someone else's canvas", async () => {
    const { wid } = addPenguinWorkflow({ grants: [{ uid: reader.uid, privilege: "WRITE" }] });
    await openEditor(wid, signedInUserFor(reader));

    await agentEdits(wid, { operations: [{ id: "filter", name: "Heavy ones" }] });

    expect(await screen.findByRole("button", { name: "Follow Claude Code, for texera" })).toHaveAttribute(
      "aria-pressed",
      "false"
    );
  });
});

describe("an execution that an agent asks for", () => {
  /** Asks for an execution of a workflow, as an agent of the admin's: in manual mode a person has to approve it. */
  const askForExecution = (wid: number, asked: object = {}, mode: AgentMode = "manual") =>
    askSharedEditing({
      method: "POST",
      path: `/rooms/${wid}/executions`,
      authorization: `Bearer ${signedInUserFor(admin).token}`,
      agent: { name: "Claude Code", mode },
      body: JSON.stringify({ computingUnit: db.computingUnits[0].cuid, waitSeconds: 0, ...asked }),
    });
  const waiting = () => screen.findByRole("group", { name: "An execution waits for approval" });

  it("is shown over the canvas at once, and is executed as it was asked for once it is approved", async () => {
    const { wid } = addPenguinWorkflow();
    const { user } = await openEditor(wid);

    expect((await askForExecution(wid, { result: "filter:output-0" })).body).toMatchObject({ state: "waiting" });

    expect(await waiting()).toHaveTextContent("Claude Code asks to execute this workflow");
    expect(await waiting()).toHaveTextContent("For texera, up to the result of Filter, on Small unit.");
    await user.click(within(await waiting()).getByRole("button", { name: "Approve" }));

    // Up to the filter, as was asked: the limit is not executed.
    expect(await keptTile("Filter", "2 rows")).toBeVisible();
    expect(tileOf("Limit")).toHaveTextContent("Result of Limit, not executed yet:");
    expect(screen.queryByRole("group", { name: "An execution waits for approval" })).not.toBeInTheDocument();
  });

  it("is followed onto the unit it runs on, where the page executes from then on", async () => {
    const { wid } = addPenguinWorkflow();
    const other = addComputingUnit(db, { name: "Large unit" });
    await openEditor(wid);
    expect(await screen.findByRole("combobox", { name: "Computing unit" })).toHaveTextContent("Small unit");
    // It runs long enough for the page to find it under way.
    db.executionMs = 300;

    await askForExecution(wid, { computingUnit: other.cuid }, "auto");

    await waitFor(() =>
      expect(screen.getByRole("combobox", { name: "Computing unit" })).toHaveTextContent("Large unit")
    );
    expect(await keptTile("Limit", "2 rows")).toBeVisible();
  });

  it("is not executed once it is declined, which the workflow's history says", async () => {
    const { wid } = addPenguinWorkflow();
    const { user } = await openEditor(wid);
    await askForExecution(wid);

    await user.click(within(await waiting()).getByRole("button", { name: "Decline" }));

    await waitFor(() =>
      expect(screen.queryByRole("group", { name: "An execution waits for approval" })).not.toBeInTheDocument()
    );
    await user.click(screen.getByRole("tab", { name: "Executions" }));
    expect(await screen.findByRole("listitem", { name: "Untitled Execution" })).toHaveTextContent(
      "Killed: declined by texera · by Claude Code, for texera"
    );
    expect(tileOf("Limit")).toHaveTextContent("Result of Limit, not executed yet:");
  });
});

describe("the user's last execution, while no unit shows one", () => {
  /** The engine's socket, as a test sees it beside the fake engine. */
  const engine = ws.link(`ws://${window.location.host}/wsapi/workflow-websocket`);
  /** Whether something was ever asked of the backend: what is only waited for is known to the cache, and not asked. */
  const askedFor = (queryClient: QueryClient, key: unknown[]) => {
    const state = queryClient.getQueryState(key);
    return state !== undefined && (state.fetchStatus !== "idle" || state.dataUpdateCount + state.errorUpdateCount > 0);
  };
  const sample = (operatorId: string, status: number, inputTupleCount: number, outputTupleCount: number) => ({
    operatorId,
    timestamp: Date.UTC(2026, 10, 18, 10, 0, 10),
    inputTupleCount,
    outputTupleCount,
    dataProcessingTime: 1e9,
    controlProcessingTime: 0,
    idleTime: 0,
    numWorkers: 1,
    status,
  });
  /** What the heavy penguins leave once their workflow has completed: what each operation did, and the limit's rows. */
  const completed = {
    statistics: [sample("scan", 3, 0, 3), sample("filter", 3, 3, 2), sample("limit", 3, 2, 2)],
    results: { limit: { columns: penguins.columns, rows: penguins.rows.filter(row => row.mass > 3600) } },
  };
  /** The tiles on the canvas that open a kept result. */
  // Every result of a workflow the user may change opens, to be kept: those whose rows were kept say so.
  const keptTiles = () => within(canvas()).queryAllByRole("button", { name: /^Result of .*, kept:/ });

  it("is shown as it was recorded when the workflow is opened once its unit has let go of it", async () => {
    const { wid } = addPenguinWorkflow();
    const first = await openEditor(wid);
    await waitFor(() => expect(screen.getByRole("button", { name: "Execute" })).toBeEnabled());
    await first.user.click(screen.getByRole("button", { name: "Execute" }));
    await standing("Completed");
    first.unmount();
    // Half a minute later: the service has closed the execution, and the unit, which nobody watches, has let go of it.
    closeEndedExecutions(db);
    forgetExecution(db, wid);

    const { user } = await openEditor(wid);

    // Its panel says which execution it tells of, once it is shown, and each result how many rows it made.
    await user.click(await standing("Completed"));
    expect(screen.getByRole("region", { name: "Execution" })).toHaveTextContent(/Your last execution · ended /);
    await waitFor(() => expect(tileOf("Filter")).toHaveTextContent("Result of Filter, made, not kept: 2 rows"));
    // And so does the result it kept, which opens under its tile.
    const result = await openResult("Limit", "2 rows");
    expect(result).toHaveTextContent(/Your last execution · ended /);
    const rows = await within(result).findAllByRole("row");
    expect(rows.map(row => row.textContent)).toEqual(["species stringmass integer", "Adelie3750", "Gentoo5000"]);
    expect(result).toHaveTextContent("2 rows · page 1 of 1");
    // Nothing is under way on the unit, which can be asked to execute the workflow again.
    expect(screen.getByRole("button", { name: "Execute" })).toBeEnabled();
    expect(screen.queryByRole("button", { name: "Stop" })).not.toBeInTheDocument();
  });

  it("is shown with no computing unit, its result a page at a time", async () => {
    const { wid } = addPenguinWorkflow({ unit: false });
    const rows = Array.from({ length: 45 }, (_, index) => ({ species: `Penguin ${index + 1}`, mass: 3000 + index }));
    addExecutionRecord(db, { wid, ...completed, results: { limit: { columns: penguins.columns, rows } } });
    const { user } = await openEditor(wid);

    const result = await openResult("Limit", "45 rows");

    expect(await within(result).findByText("45 rows · page 1 of 3")).toBeInTheDocument();
    expect(within(result).getByRole("cell", { name: "Penguin 20" })).toBeInTheDocument();
    await user.click(within(result).getByRole("button", { name: "Next" }));
    expect(await within(result).findByText("45 rows · page 2 of 3")).toBeInTheDocument();
    expect(await within(result).findByRole("cell", { name: "Penguin 21" })).toBeInTheDocument();
  });

  it("opens on why it failed, with each operation that was still at work ended as it did", async () => {
    const { wid } = addPenguinWorkflow();
    addExecutionRecord(db, {
      wid,
      status: 4,
      reason: "unit lost",
      statistics: [sample("scan", 3, 0, 3), sample("filter", 1, 3, 1)],
    });

    await openEditor(wid);

    const execution = await screen.findByRole("region", { name: "Execution" });
    expect(await within(execution).findByRole("alert")).toHaveTextContent("unit lost");
    expect(within(execution).getByRole("tab", { name: "Errors (1)" })).toHaveAttribute("aria-selected", "true");
    await waitFor(() => expect(tileOf("Filter")).toHaveTextContent("Result of Filter, failed:"));
    expect(tileOf("CSV File Scan")).toHaveTextContent("Result of CSV File Scan, made, not kept: 3 rows");
  });

  it("still tells what each operation made once it keeps none of its results, and says that it keeps none", async () => {
    const { wid } = addPenguinWorkflow();
    // Its results went when they were a day old, or when its unit executed the workflow again.
    addExecutionRecord(db, { wid, ...completed, results: {} });
    const { user } = await openEditor(wid);

    await user.click(await standing("Completed"));

    const execution = screen.getByRole("region", { name: "Execution" });
    expect(await within(execution).findByText(/ · none of its results is kept$/)).toBeInTheDocument();
    await waitFor(() => expect(tileOf("Filter")).toHaveTextContent("Result of Filter, made, not kept: 2 rows"));
    expect(keptTiles()).toEqual([]);
  });

  it("says that its results could not be read when the service that keeps them does not answer", async () => {
    const { wid } = addPenguinWorkflow();
    addExecutionRecord(db, { wid, ...completed });
    server.use(http.get("/api/results/executions/:eid", () => new HttpResponse(null, { status: 503 })));
    const { user } = await openEditor(wid);

    await user.click(await standing("Completed"));

    const execution = screen.getByRole("region", { name: "Execution" });
    expect(await within(execution).findByText(/ · its results could not be read$/)).toBeInTheDocument();
    expect(tileOf("Filter")).toHaveTextContent("Result of Filter, made, not kept: 2 rows");
  });

  it("says the same when the results it lists cannot be read, as when the lake does not answer", async () => {
    const { wid } = addPenguinWorkflow();
    addExecutionRecord(db, { wid, ...completed });
    server.use(
      http.get(
        "/api/results/executions/:eid/operators/:operatorId/pages",
        () => new HttpResponse(null, { status: 503 })
      )
    );
    const { user } = await openEditor(wid);

    await user.click(await standing("Completed"));

    const execution = screen.getByRole("region", { name: "Execution" });
    expect(await within(execution).findByText(/ · its results could not be read$/)).toBeInTheDocument();
    expect(keptTiles()).toEqual([]);
  });

  it("is the user's own: nothing is shown of an execution that someone else started", async () => {
    const { wid } = addPenguinWorkflow({ grants: [{ uid: reader.uid, privilege: "WRITE" }] });
    const theirs = addComputingUnit(db, { name: "Their unit", ownerUid: reader.uid });
    addExecutionRecord(db, { wid, uid: reader.uid, cuid: theirs.cuid, ...completed });

    const { queryClient } = await openEditor(wid);

    await waitFor(() => expect(queryClient.getQueryState(["ownLatestExecution", wid, 0])?.status).toBe("success"));
    expect(screen.queryByRole("region", { name: "Execution" })).not.toBeInTheDocument();
    expect(tileOf("Filter")).toHaveTextContent("Result of Filter, not executed yet:");
  });

  it("is not shown in place of an execution that the unit holds, while the unit has not named it yet", async () => {
    const { wid } = addPenguinWorkflow();
    addExecutionRecord(db, { wid, status: 4, reason: "unit lost" });
    const first = await openEditor(wid);
    await waitFor(() => expect(screen.getByRole("button", { name: "Execute" })).toBeEnabled());
    await first.user.click(screen.getByRole("button", { name: "Execute" }));
    await standing("Completed");
    first.unmount();
    // A unit tells a socket that opens the state of no execution at once, and what it holds once it has read it.
    db.unitReadsMs = 150;

    // Within half a minute: the unit still holds what it executed, which the service has not closed yet.
    const { queryClient } = await openEditor(wid);

    const result = await openResult("Limit", "2 rows");
    expect(await within(result).findByText("2 rows · page 1 of 1")).toBeInTheDocument();
    expect(within(result).queryByText(/Your last execution/)).not.toBeInTheDocument();
    // The panel does not come up on why the execution before it failed.
    expect(await standing("Completed")).toBeVisible();
    expect(screen.queryByRole("region", { name: "Execution" })).not.toBeInTheDocument();
    // The record was never asked: the failed execution before this one would have shown until the unit named its own.
    expect(askedFor(queryClient, ["ownLatestExecution", wid, 0])).toBe(false);
  });

  it("stays as it is while a socket that opens anew is told what the unit holds", async () => {
    const sockets: { close: () => void }[] = [];
    server.use(engine.addEventListener("connection", ({ client }) => void sockets.push(client)));
    const { wid } = addPenguinWorkflow();
    addExecutionRecord(db, { wid, status: 4, reason: "unit lost" });
    const { user, queryClient } = await openEditor(wid);
    const execution = await screen.findByRole("region", { name: "Execution" });
    expect(await within(execution).findByText(/Your last execution/)).toBeInTheDocument();
    db.unitReadsMs = 150;

    // The socket drops, and the one that opens three seconds later is told the state of no execution first.
    sockets.splice(0).forEach(socket => socket.close());
    await waitFor(() => expect(sockets).toHaveLength(1), { timeout: 6000 });

    // The record is not put away meanwhile, and the unit, which holds none, leaves it where it is.
    expect(within(execution).getByText(/Your last execution/)).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("button", { name: "Execute" })).toBeEnabled());
    expect(within(execution).getByText(/Your last execution/)).toBeInTheDocument();

    // An execution the unit holds is not put away for the record either, when its socket opens anew: the panel does
    // not come up again on why the recorded one failed.
    await user.click(screen.getByRole("button", { name: "Execute" }));
    await standing("Completed");
    const executed = db.executionRecords.at(-1)!.eid;
    sockets.splice(0).forEach(socket => socket.close());
    await waitFor(() => expect(sockets).toHaveLength(1), { timeout: 6000 });
    await waitFor(() => expect(screen.getByRole("button", { name: "Execute" })).toBeEnabled());
    expect(await standing("Completed")).toBeVisible();
    expect(screen.queryByRole("region", { name: "Execution" })).not.toBeInTheDocument();
    expect(askedFor(queryClient, ["ownLatestExecution", wid, executed])).toBe(false);
  }, 20_000);

  it("gives way to an execution that is started here", async () => {
    const { wid } = addPenguinWorkflow();
    addExecutionRecord(db, { wid, status: 4, reason: "unit lost" });
    const { user } = await openEditor(wid);
    const execution = await screen.findByRole("region", { name: "Execution" });
    expect(await within(execution).findByText(/Your last execution/)).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("button", { name: "Execute" })).toBeEnabled());

    await user.click(screen.getByRole("button", { name: "Execute" }));

    // The panel, which came up on why the recorded one failed, is as the user left it again.
    await standing("Completed");
    expect(screen.queryByRole("region", { name: "Execution" })).not.toBeInTheDocument();
    const result = await openResult("Limit", "2 rows");
    expect(await within(result).findByText("2 rows · page 1 of 1")).toBeInTheDocument();
    expect(within(result).queryByText(/Your last execution/)).not.toBeInTheDocument();
  });

  it("is none for a workflow the user has not executed, or whose execution no unit has started", async () => {
    const { wid } = addPenguinWorkflow();
    addExecutionRecord(db, { wid, status: 6 });

    const { queryClient } = await openEditor(wid);

    await waitFor(() => expect(queryClient.getQueryState(["ownLatestExecution", wid, 0])?.status).toBe("success"));
    expect(screen.queryByRole("region", { name: "Execution" })).not.toBeInTheDocument();
  });
});

describe("the workflow's settings and its own menu", () => {
  it("changes how the workflow is executed, as one change that is saved", async () => {
    const { wid } = addPenguinWorkflow();
    const { user } = await openEditor(wid);

    await user.click(screen.getByRole("tab", { name: "Settings" }));
    const form = screen.getByRole("form", { name: "Settings" });
    expect(within(form).getByRole("button", { name: "Save" })).toBeDisabled();
    await user.click(within(form).getByRole("combobox", { name: "Execution mode" }));
    await user.click(screen.getByRole("option", { name: "Materialized" }));
    const size = within(form).getByRole("spinbutton", { name: "Batch size" });
    await user.clear(size);
    await user.type(size, "0");
    expect(within(form).getByText("The batch size is a whole number of at least 1.")).toBeVisible();
    expect(within(form).getByRole("button", { name: "Save" })).toBeDisabled();
    await user.clear(size);
    await user.type(size, "1000");
    await user.click(within(form).getByRole("button", { name: "Save" }));

    await waitFor(() =>
      expect(savedContent(wid).settings).toEqual({ dataTransferBatchSize: 1000, executionMode: "MATERIALIZED" })
    );
  });

  it("shows the workflow as Python, as the compiling service writes it", async () => {
    const { wid } = addPenguinWorkflow();
    server.use(
      http.post("/api/workflow-to-python", () =>
        HttpResponse.json({ type: "success", pythonCode: "import pandas as pd\n# [CSV File Scan]\n" })
      )
    );
    const { user } = await openEditor(wid);

    await user.click(screen.getByRole("button", { name: "More" }));
    await user.click(screen.getByRole("menuitem", { name: "Show as Python" }));

    const code = await screen.findByRole("textbox", { name: "Heavy penguins as Python" }, { timeout: 5000 });
    expect(code).toHaveTextContent("import pandas as pd");
  });

  it("says why the workflow could not be written as Python", async () => {
    const { wid } = addPenguinWorkflow();
    server.use(
      http.post("/api/workflow-to-python", () => HttpResponse.json({ type: "failure", errorMessage: "No sink." }))
    );
    const { user } = await openEditor(wid);

    await user.click(screen.getByRole("button", { name: "More" }));
    await user.click(screen.getByRole("menuitem", { name: "Show as Python" }));

    expect(await within(screen.getByRole("dialog")).findByRole("alert")).toHaveTextContent("No sink.");
  });
});

describe("a UDF's parameters", () => {
  const code = (open: string) => `from pytexera import *

class ProcessTupleOperator(UDFOperatorV2):
    @overrides
    def open(self) -> None:
        ${open}

    @overrides
    def process_tuple(self, tuple_: Tuple, port: int) -> Iterator[Optional[TupleLike]]:
        yield tuple_
`;
  const declared = 'self.count = self.UiParameter("count", AttributeType.INT).value';
  const udf = (open: string, settings: Record<string, unknown> = {}) =>
    operation("PythonUDFV2", "udf", { [codeProperty]: code(open), ...settings });
  const addUdfWorkflow = (open: string, grants: { uid: number; privilege: "READ" | "WRITE" }[] = []) => {
    addComputingUnit(db, { name: "Small unit" });
    return addWorkflow(db, { name: "Heavy penguins", grants, content: workflowContent([udf(open)]) });
  };
  const parametersOf = (wid: number) => savedOperation(wid, "udf")?.settings.uiParameters;

  it("lists the parameters the code declares, and keeps the value given to each", async () => {
    const { wid } = addUdfWorkflow(
      `${declared}\n        self.on = self.UiParameter("on", AttributeType.BOOLEAN).value`
    );
    const { user } = await openEditor(wid);

    const card = await openCard("Python UDF");
    const parameters = within(card).getByRole("region", { name: "Parameters" });
    await user.type(within(parameters).getByRole("spinbutton", { name: "count integer" }), "10");
    await user.click(within(parameters).getByRole("checkbox", { name: "on boolean" }));

    await waitFor(() =>
      expect(parametersOf(wid)).toEqual([
        { attribute: { attributeName: "count", attributeType: "integer" }, value: "10" },
        { attribute: { attributeName: "on", attributeType: "boolean" }, value: "true" },
      ])
    );
  });

  it("keeps the parameters in step with the code as it is typed, with the values they had", async () => {
    const { wid } = addUdfWorkflow(declared);
    const { user } = await openEditor(wid);
    const card = await openCard("Python UDF");
    await user.type(within(card).getByRole("spinbutton", { name: "count integer" }), "7");
    const { editor } = await openCode(user, "Python UDF");

    const view = EditorView.findFromDOM(editor.closest<HTMLElement>(".cm-editor")!)!;
    const at = view.state.doc.toString().indexOf(declared) + declared.length;
    view.dispatch({
      changes: { from: at, insert: '\n        self.name = self.UiParameter("name", AttributeType.STRING).value' },
    });

    await waitFor(() =>
      expect(parametersOf(wid)).toEqual([
        { attribute: { attributeName: "count", attributeType: "integer" }, value: "7" },
        { attribute: { attributeName: "name", attributeType: "string" }, value: "" },
      ])
    );
  });

  it("keeps the parameters in step with the code of the person this user follows, as this user types in it", async () => {
    const { wid } = addUdfWorkflow(declared);
    const { user } = await openEditor(wid);
    const grace = await coEditor(wid, "Grace");
    await user.click(await screen.findByRole("button", { name: "Follow Grace" }));

    grace.room.select(["udf"]);
    grace.room.openCode("udf");
    const panel = await screen.findByRole("region", { name: "Code of Python UDF" });
    const editor = await within(panel).findByRole("textbox", { name: "Code of Python UDF" });
    const view = EditorView.findFromDOM(editor.closest<HTMLElement>(".cm-editor")!)!;
    const at = view.state.doc.toString().indexOf(declared) + declared.length;
    view.dispatch({
      changes: { from: at, insert: '\n        self.name = self.UiParameter("name", AttributeType.STRING).value' },
    });

    await waitFor(() =>
      expect(parametersOf(wid)).toEqual([
        { attribute: { attributeName: "count", attributeType: "integer" }, value: "" },
        { attribute: { attributeName: "name", attributeType: "string" }, value: "" },
      ])
    );
  });

  it("declares a new parameter in the code from the card", async () => {
    const { wid } = addUdfWorkflow("pass");
    const { user } = await openEditor(wid);
    const card = await openCard("Python UDF");

    await user.click(within(card).getByRole("button", { name: "Add a parameter" }));
    const form = within(card).getByRole("form", { name: "New parameter" });
    await user.type(within(form).getByRole("textbox", { name: "Name" }), "rate");
    await user.click(within(form).getByRole("combobox", { name: "Type" }));
    await user.click(screen.getByRole("option", { name: "double" }));
    await user.click(within(form).getByRole("button", { name: "Declare it in the code" }));

    expect(await within(card).findByRole("spinbutton", { name: "rate double" })).toBeInTheDocument();
    await waitFor(() =>
      expect(savedOperation(wid, "udf")?.settings[codeProperty]).toContain(
        'self.rate = self.UiParameter(name="rate", type=AttributeType.DOUBLE).value'
      )
    );
  });

  it("closes the form once a parameter is declared, and says why the same name is not declared again", async () => {
    const { wid } = addUdfWorkflow("pass");
    const { user } = await openEditor(wid);
    const card = await openCard("Python UDF");
    const declare = async (name: string) => {
      await user.click(within(card).getByRole("button", { name: "Add a parameter" }));
      const form = within(card).getByRole("form", { name: "New parameter" });
      await user.type(within(form).getByRole("textbox", { name: "Name" }), name);
      await user.click(within(form).getByRole("button", { name: "Declare it in the code" }));
      return form;
    };

    expect(await declare("rate")).not.toBeInTheDocument();
    expect(await within(card).findByRole("textbox", { name: "rate string" })).toBeInTheDocument();
    const form = await declare("rate");

    expect(within(form).getByRole("alert")).toHaveTextContent("The parameter rate is declared already.");
    await waitFor(() =>
      expect(savedOperation(wid, "udf")?.settings[codeProperty]).toContain('self.UiParameter(name="rate"')
    );
    expect(String(savedOperation(wid, "udf")?.settings[codeProperty]).split('name="rate"')).toHaveLength(2);
  });

  it("says what is wrong when the code declares a name twice, and keeps the parameters it had", async () => {
    const { wid } = addUdfWorkflow(
      `${declared}\n        self.again = self.UiParameter("count", AttributeType.LONG).value`
    );
    await openEditor(wid);

    const card = await openCard("Python UDF");

    expect(within(card).getByRole("region", { name: "Parameters" })).toHaveTextContent(
      "The parameter count is declared more than once."
    );
  });

  it("shows someone who may only view the workflow the values, and changes none of them", async () => {
    const workflow = addUdfWorkflow(declared, [{ uid: reader.uid, privilege: "READ" }]);
    const content = savedContent(workflow.wid);
    content.operations[0].settings.uiParameters = [
      { attribute: { attributeName: "count", attributeType: "integer" }, value: "3" },
    ];
    workflow.content = JSON.stringify(content);
    await openEditor(workflow.wid, signedInUserFor(reader));

    const card = await openCard("Python UDF");

    const count = within(card).getByRole("spinbutton", { name: "count integer" });
    expect(count).toHaveValue(3);
    expect(count).toBeDisabled();
    expect(within(card).queryByRole("button", { name: "Add a parameter" })).not.toBeInTheDocument();
  });

  /** A workflow whose UDF reads the version v3 of the model "resnet" into its parameter "weights". */
  function addModelWorkflow(open: string) {
    const resnet = addModel(db, { name: "resnet", versions: [{ name: "v3", files: { "weights.pt": "" } }] });
    addComputingUnit(db, { name: "Small unit" });
    const weights = { attribute: { attributeName: "weights", attributeType: "string" }, value: "", inputType: "model" };
    return addWorkflow(db, {
      name: "Heavy penguins",
      content: workflowContent(
        [udf(open, { uiParameters: [weights] })],
        [readParameter("resnet", "udf", "weights")],
        [version("resnet", resnet.mid, 1)]
      ),
    });
  }

  it("reads the version that a parameter which takes one is given on the canvas", async () => {
    const { wid } = addModelWorkflow(
      'self.weights = self.UiParameter("weights", AttributeType.STRING, value=Resource.MODEL).value'
    );
    await openEditor(wid);

    expect(await within(canvas()).findByTitle("resnet · v3")).toHaveTextContent("resnetModel · v3");
    const card = await openCard("Python UDF");
    const reads = within(card).getByRole("region", { name: "Reads" });
    expect(await within(reads).findByText("resnet v3")).toBeVisible();
    expect(reads).toHaveTextContent(/^Readsweightsresnet v3$/);
  });

  it("takes away the read into a parameter once the card reads code that does not declare the parameter", async () => {
    const { wid } = addModelWorkflow("pass");
    await openEditor(wid);

    const card = await openCard("Python UDF");

    // The code declares no parameter, so the operation has none to read the version into: the read goes with it.
    await waitFor(() => expect(savedContent(wid).reads.map(each => each.id)).not.toContain("resnet->udf:weights"));
    expect(within(card).queryByRole("region", { name: "Reads" })).not.toBeInTheDocument();
    expect(canvas().querySelector('.react-flow__edge[data-id="resnet->udf:weights"]')).toBeNull();
  });
});

describe("what an execution kept, and the versions a workflow reads", () => {
  /** The tiles on the canvas that open what an execution kept. */
  // Every result of a workflow the user may change opens, to be kept: those whose rows were kept say so.
  const keptTiles = () => within(canvas()).queryAllByRole("button", { name: /^Result of .*, kept:/ });

  it("keeps showing the result an earlier execution kept while its operation is as it was, as an earlier one's", async () => {
    const { wid } = addPenguinWorkflow();
    const { user } = await openEditor(wid);
    await waitFor(() => expect(screen.getByRole("button", { name: "Execute" })).toBeEnabled());
    await user.click(screen.getByRole("button", { name: "Execute" }));
    await standing("Completed");
    await keptTile("Limit", "2 rows");

    // Up to the filter: the execution shown next keeps the filter's rows, and nothing of the limit, which it left out.
    const upTo = within(canvas()).getByRole("button", { name: "Execute up to Filter" });
    await waitFor(() => expect(upTo).toHaveAttribute("aria-disabled", "false"));
    clickOnCanvas(upTo);
    await keptTile("Filter", "2 rows");

    // The limit is as it was when the execution before kept its rows: they are shown still, as an earlier one's.
    await waitFor(() => expect(keptTiles()).toHaveLength(2), { timeout: 4000 });
    const earlier = await keptTile("Limit", "2 rows");
    expect(earlier).toHaveAccessibleDescription(/From an earlier execution · ended /);
    clickOnCanvas(earlier);
    const opened = await screen.findByRole("region", { name: "Earlier result of Limit" });
    expect(await within(opened).findByText("2 rows · page 1 of 1")).toBeInTheDocument();
    expect(opened).toHaveTextContent(/From an earlier execution · ended /);

    // Another limit: what the earlier execution kept is its result no more. The filter's, before it, stays.
    const limit = within(await openCard("Limit")).getByLabelText("Limit *");
    await user.clear(limit);
    await user.type(limit, "1");
    await waitFor(() => expect(tileOf("Limit")).toHaveTextContent("Result of Limit, not executed yet:"), {
      timeout: 5000,
    });
    expect(await keptTile("Filter", "2 rows")).toBeInTheDocument();
  });

  it("closes the result that is open when a version is shown in place of the workflow, and leaves it closed after", async () => {
    const { wid } = addPenguinWorkflow();
    const { user } = await openEditor(wid);
    await waitFor(() => expect(screen.getByRole("button", { name: "Execute" })).toBeEnabled());
    await user.click(screen.getByRole("button", { name: "Execute" }));
    await standing("Completed");
    await openResult("Limit", "2 rows");

    // A version kept nothing: its canvas has no result to open.
    await user.click(screen.getByRole("tab", { name: "Versions" }));
    await user.click(await screen.findByRole("button", { name: /12:00:00/ }));
    await waitFor(() => expect(screen.queryByRole("region", { name: "Result of Limit" })).not.toBeInTheDocument());
    expect(keptTiles()).toEqual([]);
    await user.click(
      within(screen.getByRole("toolbar", { name: "Version" })).getByRole("button", { name: "Back to the workflow" })
    );

    // The tile is there again, closed, and the panel, which is not drawn while a version is shown, as it was.
    expect(await keptTile("Limit", "2 rows")).toHaveAttribute("aria-expanded", "false");
    expect(await standing("Completed")).toBeVisible();
    expect(screen.queryByRole("region", { name: "Execution" })).not.toBeInTheDocument();
  });

  it("shows a version's datasets as it read them, and no result of the execution on screen", async () => {
    const start = Date.UTC(2026, 10, 18, 9, 0);
    const dataset = addDataset(db, {
      name: "penguins",
      versions: [
        { name: "v1", files: { "penguins.csv": "" } },
        { name: "v2", files: { "penguins.csv": "" } },
      ],
    });
    db.files["/dataset/texera/penguins/v2/penguins.csv"] = penguins;
    addComputingUnit(db, { name: "Small unit" });
    const reading = (vno: number) =>
      workflowContent(
        [scan, limit],
        [readFile("penguins", "scan", "penguins.csv"), read("scan", "limit")],
        [version("penguins", dataset.did, vno)]
      );
    const { wid } = addWorkflow(db, {
      name: "Heavy penguins",
      saves: [
        [start, reading(1)],
        [start + 60 * 60_000, reading(2)],
      ],
    });
    const { user } = await openEditor(wid);
    await waitFor(() => expect(screen.getByRole("button", { name: "Execute" })).toBeEnabled());
    await user.click(screen.getByRole("button", { name: "Execute" }));
    await keptTile("Limit", "3 rows");
    expect(within(canvas()).getByTitle("penguins · v2")).toHaveTextContent("penguinsDataset · v2");

    await user.click(screen.getByRole("tab", { name: "Versions" }));
    await user.click(await screen.findByRole("button", { name: /9:00:00/ }));

    expect(await within(canvas()).findByTitle("penguins · v1")).toHaveTextContent("penguinsDataset · v1");
    expect(keptTiles()).toEqual([]);
  });
});

describe("asking the agent about an operation", () => {
  /** Whether a node is selected on the canvas, by its id. */
  const isSelected = (id: string) => nodeOf(id).classList.contains("selected");

  it("puts the operation in the chat's box from the canvas's menu, sends it with the message, and shows it again from there", async () => {
    const asked: Reference[][] = [];
    db.agent.answer = ({ references }) => {
      asked.push(references);
      return [{ content: "The filter keeps the penguins heavier than 3600 g." }];
    };
    const { wid } = addPenguinWorkflow();
    const { user } = await openEditor(wid);

    await user.click(within(await openMenu("filter")).getByRole("menuitem", { name: "Ask the agent about this" }));

    const chat = screen.getByRole("region", { name: "Agent" });
    const picked = await within(chat).findByRole("list", { name: "Picked to go with your message" });
    expect(within(picked).getByText("About: Filter")).toBeVisible();
    const box = within(chat).getByRole("textbox", { name: "Message the agent" });
    await waitFor(() => expect(box).toHaveFocus());
    await user.keyboard("Why does it keep so few?{Enter}");
    await waitFor(() => expect(asked).toHaveLength(1));
    expect(asked[0]).toEqual([
      { kind: "operator", workflowId: wid, operatorId: "filter", name: "Filter", operatorType: "Filter" },
    ]);

    // Something else is selected meanwhile; the message's operation is selected again from it.
    clickOnCanvas(markOf("Limit"));
    await waitFor(() => expect(isSelected("filter")).toBe(false));
    const sent = await within(chat).findByRole("region", { name: "You said" });
    await user.click(within(sent).getByRole("button", { name: "About: Filter" }));
    await waitFor(() => expect(isSelected("filter")).toBe(true));
  });

  it("offers to ask the agent about one operation at a time", async () => {
    const { wid } = addPenguinWorkflow();
    const { user } = await openEditor(wid);
    markOf("Limit").focus();
    await user.keyboard("{Control>}a{/Control}");

    const menu = await openMenu("limit");

    expect(within(menu).queryByRole("menuitem", { name: "Ask the agent about this" })).not.toBeInTheDocument();
  });
});

describe("what an operation's code was made from", () => {
  it("is an external resource read into the code, which a duplicate reads too, and which opens the file it was made from", async () => {
    const file = "brainglobe_utils/brainmapper/analysis.py";
    const utils = addExternalResource(db, {
      name: "brainglobe-utils",
      files: { [file]: "def calculate_densities():\n    pass\n" },
    });
    addComputingUnit(db, { name: "Small unit" });
    const { wid } = addWorkflow(db, {
      name: "Heavy penguins",
      content: {
        ...workflowContent(
          [operation("PythonUDFV2", "densities", { [codeProperty]: "yield tuple_\n" })],
          [readCode("utils", "densities", file, "calculate_densities")]
        ),
        externalResources: [externalResource("utils", utils.rid, utils.revision)],
      },
    });
    const { user, router } = await openEditor(wid);
    expect(within(canvas()).getByRole("link", { name: /brainglobe-utils/ })).toHaveAttribute(
      "title",
      `brainglobe-utils, at commit ${utils.revision}`
    );

    await user.click(within(await openMenu("densities")).getByRole("menuitem", { name: /Duplicate/ }));

    await waitFor(() => expect(savedContent(wid).operations).toHaveLength(2));
    const { operations, reads } = savedContent(wid);
    expect(
      reads
        .filter(each => each.resource === "utils")
        .map(({ operation: reading, port, file: read, symbol }) => ({ reading, port, read, symbol }))
        .toSorted((a, b) => a.reading.localeCompare(b.reading))
    ).toEqual(
      operations
        .map(each => ({ reading: each.id, port: "code", read: file, symbol: "calculate_densities" }))
        .toSorted((a, b) => a.reading.localeCompare(b.reading))
    );

    // The card of the operation says what its code was made from, and opens it in the repository.
    clickOnCanvas(within(nodeOf("densities")).getByRole("button", { name: "Python UDF" }));
    const card = await screen.findByRole("region", { name: "Python UDF" });
    const made = within(within(card).getByRole("region", { name: "Reads" })).getByRole("link", {
      name: "analysis.py · calculate_densities",
    });
    await user.click(made);

    await waitFor(() => expect(router.state.location.pathname).toBe(`/external-resources/${utils.rid}`));
    expect(router.state.location.search).toEqual({ file, symbol: "calculate_densities" });
    const shown = await screen.findByRole("region", { name: "Preview of analysis.py" });
    expect(await within(shown).findByRole("textbox", { name: "Text of analysis.py" })).toHaveTextContent(
      "def calculate_densities():"
    );
  });
});

describe("putting resources on a workflow, and adding operations that read them", () => {
  const contents = () => screen.getByRole("region", { name: "On this workflow" });

  it("puts a version and an external resource on it, which the others see at once, and takes one off", async () => {
    const nhanes = addDataset(db, {
      name: "NHANES",
      versions: [{ name: "v1", files: { "exam.csv": "seqn,age\n1,40" } }],
    });
    const repository = addExternalResource(db, { name: "brainglobe-utils" });
    const { wid } = addWorkflow(db, { name: "Heavy penguins", content: emptyContent });
    const { user } = await openEditor(wid);
    const grace = await coEditor(wid, "Grace");
    const onNhanes = [{ rid: nhanes.did, vno: 1 }];

    await user.click(screen.getByRole("button", { name: "Put a resource on this workflow" }));
    let dialog = await screen.findByRole("dialog", { name: "Put a resource on this workflow" });
    await user.click(await within(dialog).findByRole("button", { name: /NHANES/ }));
    await user.click(await within(dialog).findByRole("button", { name: /^v1/ }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    await waitFor(() => expect(grace.document.content().versions).toMatchObject(onNhanes));

    await user.click(screen.getByRole("button", { name: "Put a resource on this workflow" }));
    dialog = await screen.findByRole("dialog", { name: "Put a resource on this workflow" });
    await user.click(within(dialog).getByRole("tab", { name: "External resources" }));
    await user.click(await within(dialog).findByRole("button", { name: /brainglobe-utils/ }));
    const atCommit = [{ rid: repository.rid, name: "brainglobe-utils", revision: repository.revision }];
    await waitFor(() => expect(grace.document.content().externalResources).toMatchObject(atCommit));

    // Each is on the list and on the canvas.
    const resources = within(contents()).getByRole("region", { name: "Resources" });
    expect(await within(resources).findByTitle("NHANES · v1")).toHaveTextContent("NHANESDataset · v1");
    expect(within(resources).getByRole("link", { name: /brainglobe-utils/ })).toBeVisible();
    expect(await within(canvas()).findByTitle("NHANES · v1")).toBeVisible();

    // Changes made within a moment of each other are one step to undo; this one is apart.
    await new Promise(resolve => setTimeout(resolve, 350));
    await user.click(within(resources).getByRole("button", { name: "Remove NHANES v1" }));
    await waitFor(() => expect(grace.document.content().versions).toEqual([]));
    expect(within(canvas()).queryByTitle("NHANES · v1")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(grace.document.content().versions).toMatchObject(onNhanes));
    await waitFor(() => expect(savedContent(wid).versions).toMatchObject(onNhanes));
    expect(savedContent(wid).externalResources).toMatchObject(atCommit);
  });

  it("adds an operation that reads a file of a version on it, opens its card, and removes it", async () => {
    const nhanes = addDataset(db, {
      name: "NHANES",
      versions: [{ name: "v1", files: { "exam.csv": "seqn,age\n1,40", "labs.csv": "seqn,a1c\n1,6.1" } }],
    });
    const { wid } = addWorkflow(db, {
      name: "Heavy penguins",
      content: { ...emptyContent, versions: [version("nhanes", nhanes.did, 1)] },
    });
    const { user } = await openEditor(wid);

    await user.click(await within(canvas()).findByRole("button", { name: "Add an operation that reads NHANES v1" }));
    const dialog = await screen.findByRole("dialog", { name: "Add an operation" });
    expect(await within(dialog).findByText("It reads NHANES v1.")).toBeVisible();
    // The first file is chosen to begin with; another is chosen with a click.
    expect(await within(dialog).findByRole("button", { name: "exam.csv" })).toHaveAttribute("aria-current", "true");
    await user.click(within(dialog).getByRole("button", { name: "labs.csv" }));
    // A type that reads no file is greyed, and says why.
    const filter = within(dialog).getByRole("button", { name: "Filter" });
    expect(filter).toHaveAttribute("aria-disabled", "true");
    expect(filter).toHaveAccessibleDescription("It reads no file.");
    await user.click(within(dialog).getByRole("button", { name: "CSV File Scan" }));

    // It reads the file chosen, and its card opens with what it reads.
    await waitFor(() => expect(savedContent(wid).operations.map(each => each.operatorType)).toEqual(["CSVFileScan"]));
    const [added] = savedContent(wid).operations;
    expect(savedContent(wid).reads).toMatchObject([
      { resource: "nhanes", operation: added.id, port: "setting:fileName", file: "labs.csv" },
    ]);
    const card = await screen.findByRole("region", { name: "CSV File Scan" });
    expect(await within(within(card).getByRole("region", { name: "Reads" })).findByText(/labs\.csv/)).toBeVisible();
    expect(within(contents()).getByRole("region", { name: "Results" })).toHaveTextContent("CSV File Scan");
    // What an operation reads stays on the workflow while it does.
    expect(within(contents()).queryByRole("button", { name: "Remove NHANES v1" })).not.toBeInTheDocument();

    await user.click(within(card).getByRole("button", { name: "Remove CSV File Scan" }));
    await waitFor(() => expect(savedContent(wid).operations).toEqual([]));
    expect(within(contents()).getByRole("button", { name: "Remove NHANES v1" })).toBeVisible();
  });

  it("keeps a version when Backspace or Delete is pressed in the dialog that adds an operation reading it", async () => {
    const nhanes = addDataset(db, {
      name: "NHANES",
      versions: [{ name: "v1", files: { "exam.csv": "seqn,age\n1,40" } }],
    });
    const { wid } = addWorkflow(db, {
      name: "Heavy penguins",
      content: { ...emptyContent, versions: [version("nhanes", nhanes.did, 1)] },
    });
    const { user } = await openEditor(wid);

    await user.click(await within(canvas()).findByRole("button", { name: "Add an operation that reads NHANES v1" }));
    const dialog = await screen.findByRole("dialog", { name: "Add an operation" });
    // The click selected the version on the canvas, as a click on a node does.
    expect(nodeOf("nhanes")).toHaveClass("selected");

    // On a button of the dialog, not in a field, where the keys delete nothing anyway.
    (await within(dialog).findByRole("button", { name: "exam.csv" })).focus();
    await user.keyboard("{Backspace}{Delete}");

    expect(dialog).toBeVisible();
    expect(within(canvas()).getByTitle("NHANES · v1")).toBeVisible();
  });

  it("offers the files of the version it names by number, where another version has the same name", async () => {
    const nhanes = addDataset(db, {
      name: "NHANES",
      versions: [
        { name: "cleaned", files: { "exam.csv": "seqn,age\n1,40" } },
        { name: "cleaned", files: { "labs.csv": "seqn,a1c\n1,6.1" } },
      ],
    });
    const { wid } = addWorkflow(db, {
      name: "Heavy penguins",
      content: { ...emptyContent, versions: [version("nhanes", nhanes.did, 1)] },
    });
    const { user } = await openEditor(wid);

    await user.click(
      await within(canvas()).findByRole("button", { name: "Add an operation that reads NHANES cleaned" })
    );
    const dialog = await screen.findByRole("dialog", { name: "Add an operation" });

    expect(await within(dialog).findByRole("button", { name: "exam.csv" })).toHaveAttribute("aria-current", "true");
    expect(within(dialog).queryByRole("button", { name: "labs.csv" })).not.toBeInTheDocument();
  });

  it("adds an operation that reads a result, and executes the workflow up to what it reads", async () => {
    const { wid } = addPenguinWorkflow();
    const { user } = await openEditor(wid);

    await user.click(
      within(canvas()).getByRole("button", { name: "Add an operation that reads the result of Filter" })
    );
    const dialog = await screen.findByRole("dialog", { name: "Add an operation" });
    expect(within(dialog).getByText("It reads the result of Filter.")).toBeVisible();
    // A type that reads no input cannot read a result.
    expect(within(dialog).getByRole("button", { name: "CSV File Scan" })).toHaveAttribute("aria-disabled", "true");
    await user.click(within(dialog).getByRole("button", { name: "Distinct" }));

    await waitFor(() => expect(savedContent(wid).operations).toHaveLength(4));
    const distinct = savedContent(wid).operations.find(each => each.operatorType === "Distinct")!;
    expect(savedContent(wid).reads.filter(each => each.operation === distinct.id)).toMatchObject([
      { resource: "filter:output-0", port: "input-0" },
    ]);

    const upTo = within(canvas()).getByRole("button", { name: "Execute up to Filter" });
    await waitFor(() => expect(upTo).toHaveAttribute("aria-disabled", "false"));
    clickOnCanvas(upTo);

    // What was executed is kept, and opens with its rows; what reads it is not executed yet.
    const result = await openResult("Filter", "2 rows");
    expect(await within(result).findByText("Gentoo")).toBeVisible();
    expect(tileOf("Distinct")).toHaveTextContent("Result of Distinct, not executed yet:");
  });

  it("opens an operation's code only to read for someone it is shared with to view", async () => {
    const { wid } = addPenguinWorkflow({ grants: [{ uid: reader.uid, privilege: "READ" }] });
    const content = savedContent(wid);
    content.operations.push({
      ...operation("PythonUDFV2", "udf", { [codeProperty]: "yield tuple_\n" }),
      name: "Weigh them",
    });
    const workflow = db.workflows.find(each => each.wid === wid)!;
    workflow.content = JSON.stringify(content);
    const { user } = await openEditor(wid, signedInUserFor(reader));
    await openCard("Weigh them");

    await user.click(screen.getByRole("button", { name: "View the Python code" }));

    const panel = await screen.findByRole("region", { name: "Code of Weigh them" });
    expect(panel).toHaveTextContent("Python, view only");
    const editor = await within(panel).findByRole("textbox", { name: "Code of Weigh them" });
    // The editor takes no typing: CodeMirror's state is read only.
    expect(EditorView.findFromDOM(editor.closest<HTMLElement>(".cm-editor")!)!.state.readOnly).toBe(true);
  });
});
