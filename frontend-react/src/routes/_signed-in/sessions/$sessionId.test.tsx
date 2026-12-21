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

import { screen, waitFor, within } from "@testing-library/react";
import { EditorView } from "@codemirror/view";
import { describe, expect, it, onTestFinished } from "vitest";
import { codeProperty } from "@/lib/workflow/code";
import { WorkflowDocument } from "@/lib/workflow/document";
import { emptyContent, type WorkflowContent } from "@/lib/workflow/model";
import { WorkflowRoom } from "@/lib/workflow/room";
import { admin, reader } from "@/testing/fixtures";
import { db } from "@/testing/mock-api";
import { addDataset } from "@/testing/mock-api/dataset";
import { addComputingUnit } from "@/testing/mock-api/execution";
import { addExternalResource } from "@/testing/mock-api/external-resource";
import { addSession } from "@/testing/mock-api/workflow";
import { renderApp } from "@/testing/render";
import { signedInUserFor } from "@/testing/sign-in";
import { link, operator, workflowContent } from "@/testing/workflow";

/** The penguins of one version of a dataset, the heavier ones, and the first five of those: scan -> filter -> limit. */
const penguins = workflowContent(
  [
    {
      ...operator("CSVFileScan", "scan", { fileName: "/dataset/texera/penguins/v1/penguins.csv" }),
      customDisplayName: "Load penguins",
    },
    {
      ...operator("Filter", "filter", { predicates: [{ attribute: "mass", condition: ">", value: "3600" }] }),
      customDisplayName: "Heavier ones",
    },
  ],
  [link("scan", "filter")]
);

/** The rows of the penguins' file, as the fake engine reads it. */
const penguinRows = {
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

/** The penguins with one more operation, whose code weighs the heavier ones. */
const weighed = workflowContent(
  [
    ...penguins.operators,
    { ...operator("PythonUDFV2", "udf", { [codeProperty]: "yield tuple_\n" }), customDisplayName: "Weigh them" },
  ],
  [...penguins.links, link("filter", "udf")]
);

/** Types at the start of an operation's code. jsdom has no way to type into the editor, so CodeMirror is told directly. */
function typeAtStart(editor: HTMLElement, text: string) {
  EditorView.findFromDOM(editor.closest<HTMLElement>(".cm-editor")!)!.dispatch({ changes: { from: 0, insert: text } });
}

/** What is saved of a session's draft on the fake backend. */
const savedContent = (wid: number) =>
  JSON.parse(db.workflows.find(workflow => workflow.wid === wid)!.content) as WorkflowContent;

/** Opens a session's page, once its room has let the user in and its graph is drawn. */
async function openSession(sid: number, signedIn = signedInUserFor(admin)) {
  const rendered = renderApp(`/sessions/${sid}`, { signedIn });
  await screen.findByRole("heading", { level: 1, name: "Heavy penguins" }, { timeout: 5000 });
  await screen.findByLabelText("Resource graph");
  return rendered;
}

/** Someone else who has the session open, in a browser of their own. They leave when the test ends. */
async function joiner(sid: number, name: string) {
  const document = new WorkflowDocument();
  const room = new WorkflowRoom(document, sid, name);
  onTestFinished(() => room.leave());
  room.enter();
  await waitFor(() => expect(room.state().entry).toBe("entered"));
  return { document, room };
}

describe("a session's page", () => {
  it("opens on the session's graph, with what it reads and what is made of it listed beside it", async () => {
    const { wid } = addSession(db, { name: "Heavy penguins", content: penguins });
    await openSession(wid);

    const listed = screen.getByRole("region", { name: "On this session" });
    const read = await within(listed).findByRole("region", { name: "Resources" });
    expect(within(read).getByRole("button", { name: /penguins/ })).toHaveTextContent("Dataset · v1");
    const made = within(listed).getByRole("region", { name: "Results" });
    expect(
      within(made)
        .getAllByRole("listitem")
        .map(item => item.textContent)
    ).toEqual([expect.stringContaining("Load penguins"), expect.stringContaining("Heavier ones")]);
    // The chat with the agent comes beside the graph, in a panel of its own.
    expect(screen.getByRole("region", { name: "Agent" })).toBeVisible();
  });

  it("folds the list and the chat, which stay folded when the page is opened again", async () => {
    const { wid } = addSession(db, { name: "Heavy penguins", content: penguins });
    const { user, unmount } = await openSession(wid);

    await user.click(screen.getByRole("button", { name: "Minimize On this session" }));
    await user.click(screen.getByRole("button", { name: "Minimize Agent" }));
    expect(screen.queryByRole("region", { name: "On this session" })).not.toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Agent" })).not.toBeInTheDocument();

    unmount();
    await openSession(wid);
    expect(screen.queryByRole("region", { name: "On this session" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "On this session" }));
    expect(await screen.findByRole("region", { name: "On this session" })).toBeVisible();
    expect(screen.queryByRole("region", { name: "Agent" })).not.toBeInTheDocument();
  });

  it("shows who is in the session, and each sees the graph change as another changes it", async () => {
    const { wid } = addSession(db, { name: "Heavy penguins", content: penguins });
    await openSession(wid);
    const grace = await joiner(wid, "Grace");

    const people = await screen.findByRole("list", { name: "In this session" });
    await waitFor(() =>
      expect(
        within(people)
          .getAllByRole("listitem")
          .map(item => item.textContent)
      ).toEqual([expect.stringContaining("texera (you)"), expect.stringContaining("Grace")])
    );
    grace.document.add({
      operators: [{ ...operator("Limit", "limit", { limit: 5 }), customDisplayName: "First five" }],
    });
    grace.document.link(link("filter", "limit"));
    const made = within(screen.getByRole("region", { name: "On this session" })).getByRole("region", {
      name: "Results",
    });
    await waitFor(() => expect(made).toHaveTextContent("First five"));

    grace.room.leave();
    await waitFor(() => expect(within(people).getAllByRole("listitem")).toHaveLength(1));
  });

  it("puts a version and an external resource on the session, which the others see at once, and takes one off", async () => {
    addDataset(db, { name: "NHANES", versions: [{ name: "v1", files: { "exam.csv": "seqn,age\n1,40" } }] });
    const repository = addExternalResource(db, { name: "brainglobe-utils" });
    const { wid } = addSession(db, { name: "Heavy penguins", content: emptyContent });
    const { user } = await openSession(wid);
    const grace = await joiner(wid, "Grace");

    await user.click(screen.getByRole("button", { name: "Put a resource on this workflow" }));
    let dialog = await screen.findByRole("dialog", { name: "Put a resource on this workflow" });
    await user.click(await within(dialog).findByRole("button", { name: /NHANES/ }));
    await user.click(await within(dialog).findByRole("button", { name: /^v1/ }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    const nhanes = { path: "/dataset/texera/NHANES/v1" };
    await waitFor(() => expect(grace.document.content().resources).toEqual([nhanes]));

    await user.click(screen.getByRole("button", { name: "Put a resource on this workflow" }));
    dialog = await screen.findByRole("dialog", { name: "Put a resource on this workflow" });
    await user.click(within(dialog).getByRole("tab", { name: "External resources" }));
    await user.click(await within(dialog).findByRole("button", { name: /brainglobe-utils/ }));
    const atCommit = { rid: repository.rid, name: "brainglobe-utils", revision: repository.revision };
    await waitFor(() => expect(grace.document.content().resources).toEqual([nhanes, atCommit]));

    // Each is on the list and on the graph.
    const read = within(screen.getByRole("region", { name: "On this session" })).getByRole("region", {
      name: "Resources",
    });
    expect(within(read).getByRole("button", { name: /^NHANES/ })).toHaveTextContent("Dataset · v1");
    expect(within(read).getByRole("link", { name: /brainglobe-utils/ })).toBeVisible();
    const canvas = screen.getByLabelText("Resource graph");
    expect(await within(canvas).findByRole("button", { name: /^NHANES/ })).toBeVisible();

    // Changes made within a moment of each other are one step to undo; this one is apart.
    await new Promise(resolve => setTimeout(resolve, 350));
    await user.click(within(read).getByRole("button", { name: "Remove NHANES v1" }));
    await waitFor(() => expect(grace.document.content().resources).toEqual([atCommit]));
    expect(within(canvas).queryByRole("button", { name: /^NHANES/ })).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(grace.document.content().resources).toEqual([nhanes, atCommit]));
    await waitFor(() => expect(savedContent(wid).resources).toEqual([nhanes, atCommit]));
  });

  it("adds an operation that reads a file of a version on it, opens its settings, and removes it", async () => {
    addDataset(db, {
      name: "NHANES",
      versions: [{ name: "v1", files: { "exam.csv": "seqn,age\n1,40", "labs.csv": "seqn,a1c\n1,6.1" } }],
    });
    const nhanes = { path: "/dataset/texera/NHANES/v1" };
    const { wid } = addSession(db, { name: "Heavy penguins", content: { ...emptyContent, resources: [nhanes] } });
    const { user } = await openSession(wid);
    const canvas = screen.getByLabelText("Resource graph");

    await user.click(await within(canvas).findByRole("button", { name: "Add an operation that reads NHANES v1" }));
    const dialog = await screen.findByRole("dialog", { name: "Add an operation" });
    expect(within(dialog).getByText("It reads NHANES v1.")).toBeVisible();
    // The first file is chosen to begin with; another is chosen with a click.
    expect(await within(dialog).findByRole("button", { name: "exam.csv" })).toHaveAttribute("aria-current", "true");
    await user.click(within(dialog).getByRole("button", { name: "labs.csv" }));
    // A type that reads no file is greyed, and says why.
    expect(within(dialog).getByRole("button", { name: "Filter" })).toHaveAttribute("aria-disabled", "true");
    await user.click(within(dialog).getByRole("button", { name: "CSV File Scan" }));

    // It reads the file chosen, its result is planned, and its card opens with its settings to change.
    await waitFor(() =>
      expect(savedContent(wid).operators.map(each => each.operatorProperties.fileName)).toEqual([
        "/dataset/texera/NHANES/v1/labs.csv",
      ])
    );
    const card = await screen.findByRole("region", { name: "CSV File Scan" });
    expect(within(card).getByText("labs.csv")).toBeVisible();
    const made = within(screen.getByRole("region", { name: "On this session" })).getByRole("region", {
      name: "Results",
    });
    expect(made).toHaveTextContent("CSV File Scan");
    // What an operation reads stays on the session while it does.
    expect(screen.queryByRole("button", { name: "Remove NHANES v1" })).not.toBeInTheDocument();

    await user.click(within(card).getByRole("button", { name: "Remove CSV File Scan" }));
    await waitFor(() => expect(savedContent(wid).operators).toEqual([]));
    expect(screen.getByRole("button", { name: "Remove NHANES v1" })).toBeVisible();
  });

  it("adds an operation that reads a result, linked to it, and executes up to it", async () => {
    db.files["/dataset/texera/penguins/v1/penguins.csv"] = penguinRows;
    addComputingUnit(db, { name: "Small unit" });
    const { wid } = addSession(db, { name: "Heavy penguins", content: penguins });
    const { user } = await openSession(wid);
    const canvas = screen.getByLabelText("Resource graph");

    await user.click(
      await within(canvas).findByRole("button", { name: "Add an operation that reads the result of Heavier ones" })
    );
    const dialog = await screen.findByRole("dialog", { name: "Add an operation" });
    // A type that reads no input cannot read a result.
    expect(within(dialog).getByRole("button", { name: "CSV File Scan" })).toHaveAttribute("aria-disabled", "true");
    await user.click(within(dialog).getByRole("button", { name: "Limit" }));
    await waitFor(() =>
      expect(savedContent(wid).links.filter(each => each.source.operatorID === "filter")).toHaveLength(1)
    );
    const limit = savedContent(wid).operators.find(each => each.operatorType === "Limit")!;
    expect(savedContent(wid).links.find(each => each.source.operatorID === "filter")?.target.operatorID).toBe(
      limit.operatorID
    );

    // The new operation's settings are not set yet, so the whole session cannot be executed, but what comes before it can.
    const upTo = within(canvas).getByRole("button", { name: "Execute up to Heavier ones" });
    await waitFor(() => expect(upTo).not.toHaveAttribute("aria-disabled", "true"));
    expect(screen.getByRole("button", { name: "Execute" })).toBeDisabled();
    await user.click(upTo);

    // What was executed is kept, and shows its rows when it is selected; what comes after it is still planned.
    const kept = await within(canvas).findByRole(
      "button",
      { name: /^Result of Heavier ones, kept/ },
      { timeout: 5000 }
    );
    expect(within(canvas).getByText(/Result of Limit, not executed yet/)).toBeInTheDocument();
    await user.click(kept);
    const preview = await screen.findByRole("region", { name: "Result of Heavier ones" });
    expect(await within(preview).findByText("Gentoo")).toBeVisible();
  });

  it("opens an operation's code in the editor's own panel, and saves what is typed there", async () => {
    const { wid } = addSession(db, { name: "Heavy penguins", content: weighed });
    const { user } = await openSession(wid);
    const canvas = screen.getByLabelText("Resource graph");

    await user.click(await within(canvas).findByRole("button", { name: "Weigh them" }));
    const card = await screen.findByRole("region", { name: "Weigh them" });
    await user.click(within(card).getByRole("button", { name: "Edit the Python code" }));
    const panel = await screen.findByRole("region", { name: "Code of Weigh them" });
    expect(panel).toHaveTextContent("Python");
    const editor = await within(panel).findByRole("textbox", { name: "Code of Weigh them" });
    expect(editor).toHaveTextContent("yield tuple_");

    typeAtStart(editor, "# heavier\n");
    await waitFor(() =>
      expect(
        savedContent(wid).operators.find(each => each.operatorID === "udf")?.operatorProperties[codeProperty]
      ).toBe("# heavier\nyield tuple_\n")
    );
    await user.click(within(panel).getByRole("button", { name: "Close the code" }));
    expect(screen.queryByRole("region", { name: "Code of Weigh them" })).not.toBeInTheDocument();
  });

  it("is renamed in place by whoever may edit it", async () => {
    const { wid } = addSession(db, { name: "Heavy penguins", content: penguins });
    const { user } = await openSession(wid);

    await user.click(screen.getByRole("button", { name: "More actions for Heavy penguins" }));
    await user.click(await screen.findByRole("menuitem", { name: "Rename" }));
    const name = await screen.findByRole("textbox", { name: "Name" });
    await user.clear(name);
    await user.type(name, "Penguins by mass{Enter}");

    expect(await screen.findByRole("heading", { level: 1, name: "Penguins by mass" })).toBeVisible();
    expect(db.workflows.find(each => each.wid === wid)?.name).toBe("Penguins by mass");
  });

  it("is shown to someone it is shared with to view, who changes nothing", async () => {
    const { wid } = addSession(db, {
      name: "Heavy penguins",
      content: penguins,
      grants: [{ uid: reader.uid, privilege: "READ" }],
    });
    await openSession(wid, signedInUserFor(reader));

    expect(screen.getByRole("status")).toHaveTextContent("View only");
    expect(screen.queryByRole("button", { name: "More actions for Heavy penguins" })).not.toBeInTheDocument();
    // Nothing is put on it, added to it or undone on it.
    expect(screen.queryByRole("button", { name: "Put a resource on this workflow" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Add an operation/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Undo" })).not.toBeInTheDocument();
  });

  it("opens an operation's code only to read for someone it is shared with to view", async () => {
    const { wid } = addSession(db, {
      name: "Heavy penguins",
      content: weighed,
      grants: [{ uid: reader.uid, privilege: "READ" }],
    });
    const { user } = await openSession(wid, signedInUserFor(reader));

    await user.click(
      await within(screen.getByLabelText("Resource graph")).findByRole("button", { name: "Weigh them" })
    );
    await user.click(screen.getByRole("button", { name: "View the Python code" }));
    const panel = await screen.findByRole("region", { name: "Code of Weigh them" });
    expect(panel).toHaveTextContent("Python, view only");
    const editor = await within(panel).findByRole("textbox", { name: "Code of Weigh them" });
    // The editor takes no typing: CodeMirror's state is read only.
    expect(EditorView.findFromDOM(editor.closest<HTMLElement>(".cm-editor")!)!.state.readOnly).toBe(true);
  });

  it("is not found by someone it is not shared with", async () => {
    const { wid } = addSession(db, { name: "Heavy penguins", content: penguins });
    renderApp(`/sessions/${wid}`, { signedIn: signedInUserFor(reader) });

    expect(await screen.findByText(`No resource ${wid}.`)).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Heavy penguins" })).not.toBeInTheDocument();
  });
});
