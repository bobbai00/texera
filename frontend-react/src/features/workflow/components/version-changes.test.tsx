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

import { screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { diffContent } from "@/lib/workflow/diff";
import type { ExternalResourceNode, OperationNode, WorkflowContent } from "@/lib/workflow/model";
import type { OperatorSchema } from "@/lib/workflow/operator-schema";
import { admin } from "@/testing/fixtures";
import { db } from "@/testing/mock-api";
import { addDataset } from "@/testing/mock-api/dataset";
import { renderWithProviders } from "@/testing/render";
import { signedInUserFor } from "@/testing/sign-in";
import { operation, read, readFile, schemaOf, version, workflowContent } from "@/testing/workflow";
import { VersionChanges } from "./version-changes";

const heavier = (mass: string) => ({ predicates: [{ attribute: "mass", condition: ">", value: mass }] });

const csvScan = schemaOf("CSVFileScan");

/**
 * The CSV scan of the test fixture as the backend describes it now, with a delimiter that is picked by name, and a
 * password beside its settings, as the sources that read a database have.
 */
const scanSchema: OperatorSchema = {
  ...csvScan,
  jsonSchema: {
    ...csvScan.jsonSchema,
    properties: {
      ...csvScan.jsonSchema.properties,
      customDelimiter: {
        ...csvScan.jsonSchema.properties?.customDelimiter,
        widget: { formlyConfig: { type: "delimiter" } },
      },
      password: {
        type: "string",
        title: "Password",
        widget: { formlyConfig: { templateOptions: { type: "password" } } },
      },
    },
  },
};

/** A type whose setting is a group, which the definition it refers to gives its title. */
const windowed: OperatorSchema = {
  ...schemaOf("Limit"),
  operatorType: "Windowed",
  jsonSchema: {
    properties: { window: { $ref: "#/definitions/Window" } },
    definitions: { Window: { type: "object", title: "Time window", properties: { size: { type: "integer" } } } },
  },
};

const fixtureSchemas = (...types: string[]) => new Map(types.map(type => [type, schemaOf(type)]));

/** What the changes from one state of a workflow to another say, as the admin reads them. */
function renderChanges(
  before: WorkflowContent,
  after: WorkflowContent,
  schemas: Map<string, OperatorSchema>,
  onShow: (id: string) => void = () => {}
) {
  return renderWithProviders(
    <VersionChanges
      diff={diffContent(before, after)}
      schemas={schemas}
      onShow={onShow}
    />,
    { signedIn: signedInUserFor(admin) }
  );
}

/** What the changes from one state of an operation to another say about it. */
function changedFrom(before: OperationNode, after: OperationNode, schemas: OperatorSchema[]) {
  const { container } = renderChanges(
    workflowContent([before]),
    workflowContent([after]),
    new Map(schemas.map(schema => [schema.operatorType, schema]))
  );
  return within(container).getByRole("region", { name: "Changed" });
}

/** The admin's dataset of penguins, with two versions, whose files the scans read. */
function addPenguins() {
  return addDataset(db, {
    name: "penguins",
    versions: [
      { name: "v1", files: { "adelie.csv": "", "biscoe.csv": "" } },
      { name: "v2", files: { "adelie.csv": "" } },
    ],
  });
}

describe("VersionChanges", () => {
  it("names each operation as its card does: by the name it was given, or else by its type's", () => {
    const unnamed = (each: OperationNode) => ({ ...each, name: undefined });
    const scan = unnamed(operation("CSVFileScan", "scan"));
    const filter = unnamed(operation("Filter", "filter", heavier("3600")));
    const named = { ...operation("Filter", "filter", heavier("4000")), name: "Heavier ones" };

    renderChanges(
      workflowContent([filter]),
      workflowContent([scan, unnamed(operation("Filter", "filter", heavier("4000")))], [read("scan", "filter")]),
      fixtureSchemas("CSVFileScan", "Filter")
    );
    expect(screen.getByRole("region", { name: "Added" })).toHaveTextContent(/^AddedCSV File Scan$/);
    expect(screen.getByRole("region", { name: "Changed" })).toHaveTextContent(/^ChangedFilter/);
    expect(screen.getByRole("region", { name: "Reads" })).toHaveTextContent("Filter reads the result of CSV File Scan");

    expect(changedFrom(filter, named, [schemaOf("Filter")])).toHaveTextContent(/^ChangedHeavier ones/);
  });

  it("says how each value changed in the words a card says it in, and what was not set before", () => {
    const changed = changedFrom(
      operation("Filter", "filter", heavier("3600")),
      { ...operation("Filter", "filter", heavier("4000")), disabled: true },
      [schemaOf("Filter")]
    );

    expect(changed).toHaveTextContent("Left out of executions: not set → yes");
    expect(changed).toHaveTextContent("Predicates: mass > 3600 → mass > 4000");
  });

  it("says which results came to be kept, and which are kept no more", () => {
    const keeping = (content: WorkflowContent, kept: string) => ({
      ...content,
      results: content.results.map(result => ({ ...result, kept: result.operation === kept })),
    });
    const both = workflowContent(
      [operation("CSVFileScan", "scan"), operation("Filter", "filter", heavier("3600"))],
      [read("scan", "filter")]
    );

    renderChanges(keeping(both, "filter"), keeping(both, "scan"), fixtureSchemas("CSVFileScan", "Filter"));

    const results = screen.getByRole("region", { name: "Results" });
    expect(
      within(results)
        .getAllByRole("listitem")
        .map(item => item.textContent)
    ).toEqual(["Kept: the result of CSV File Scan", "No longer kept: the result of Filter"]);
    // Keeping a result changes no operation.
    expect(screen.queryByRole("region", { name: "Changed" })).not.toBeInTheDocument();
  });

  it("reads each setting as its field says: a delimiter by its name, a password as set", () => {
    const changed = changedFrom(
      operation("CSVFileScan", "scan"),
      operation("CSVFileScan", "scan", { customDelimiter: "\t", password: "secret" }),
      [scanSchema]
    );

    expect(changed).toHaveTextContent("Delimiter: Comma ( , ) → Tab");
    expect(changed).toHaveTextContent("Password: not set → set");
    expect(changed).not.toHaveTextContent("secret");
  });

  it("says which file of a version an operation reads now, by the names the catalog gives the version", async () => {
    const { did } = addPenguins();
    const reading = (file: string) =>
      workflowContent(
        [operation("CSVFileScan", "scan")],
        [readFile("penguins", "scan", file)],
        [version("penguins", did, 1)]
      );

    renderChanges(reading("adelie.csv"), reading("biscoe.csv"), fixtureSchemas("CSVFileScan"));

    const reads = screen.getByRole("region", { name: "Reads" });
    await vi.waitFor(() =>
      expect(
        within(reads)
          .getAllByRole("listitem")
          .map(item => item.textContent)
      ).toEqual([
        "CSV File Scan reads penguins v1 · biscoe.csv",
        "CSV File Scan no longer reads penguins v1 · adelie.csv",
      ])
    );
    // The file is no setting of the scan: the scan itself did not change.
    expect(screen.queryByRole("region", { name: "Changed" })).not.toBeInTheDocument();
  });

  it("says what was put on the workflow and what was taken off: a version by its names, an external resource at its commit", async () => {
    const { did } = addPenguins();
    const utils: ExternalResourceNode = {
      id: "utils",
      rid: 40,
      name: "brainglobe-utils",
      revision: "0123456789abcdef",
      position: { x: -300, y: 120 },
    };
    const before = { ...workflowContent([]), versions: [version("first", did, 1)] };
    const after = { ...workflowContent([]), versions: [version("second", did, 2)], externalResources: [utils] };
    const onShow = vi.fn<(id: string) => void>();
    const { user } = renderChanges(before, after, fixtureSchemas(), onShow);

    const resources = screen.getByRole("region", { name: "Resources" });
    await vi.waitFor(() =>
      expect(
        within(resources)
          .getAllByRole("listitem")
          .map(item => item.textContent)
      ).toEqual(["Put on: penguins v2", "Put on: brainglobe-utils · 0123456", "Taken off: penguins v1"])
    );

    // What was put on is shown on the canvas from here; what was taken off is not there to show.
    await user.click(within(resources).getByRole("button", { name: "penguins v2" }));
    expect(onShow).toHaveBeenCalledExactlyOnceWith("second");
    expect(within(resources).queryByRole("button", { name: "penguins v1" })).not.toBeInTheDocument();
  });

  it("tells apart two values that read alike, as an empty list and a list of one row that is not filled in yet", () => {
    const changed = changedFrom(
      operation("CSVFileScan", "scan", { password: "old" }),
      operation("CSVFileScan", "scan", { password: "new" }),
      [scanSchema]
    );
    const added = changedFrom(
      operation("Filter", "filter", { predicates: [] }),
      operation("Filter", "filter", { predicates: [{}] }),
      [schemaOf("Filter")]
    );

    // A password is never shown, whatever it was.
    expect(changed).toHaveTextContent("Password: set → set");
    expect(added).toHaveTextContent("Predicates: [] → [{}]");
  });

  it("names a port by its name, and a setting as its form does", () => {
    const udf = operation("PythonUDFV2", "udf");
    const added = { portID: "input-1", displayName: "", disallowMultiInputs: false, isDynamicPort: true };
    const window = (size: number) => ({
      ...operation("Limit", "windowed"),
      operatorType: "Windowed",
      settings: { window: { size } },
    });

    expect(
      changedFrom(udf, { ...udf, inputPorts: [...udf.inputPorts, added] }, [schemaOf("PythonUDFV2")])
    ).toHaveTextContent("Input ports: input-0 → input-0, input-1");
    // Ports whose names stayed the same read as any change does.
    expect(
      changedFrom(udf, { ...udf, inputPorts: [{ ...udf.inputPorts[0], disallowMultiInputs: true }] }, [
        schemaOf("PythonUDFV2"),
      ])
    ).toHaveTextContent("Input ports: input-0 no no → input-0 yes no");
    expect(changedFrom(window(5), window(10), [windowed])).toHaveTextContent("Time window: 5 → 10");
  });

  it("says what was written in the comments, and how the workflow's settings changed", () => {
    const comment = (content: string) => ({
      content,
      creationTime: "2026-11-18T09:00:00.000Z",
      creatorName: admin.name,
      creatorID: admin.uid,
    });
    const before: WorkflowContent = {
      ...workflowContent([]),
      notes: [{ id: "units", comments: [comment("Check the units")], position: { x: 0, y: 200 } }],
    };
    const after: WorkflowContent = {
      ...workflowContent([]),
      notes: [
        { id: "units", comments: [comment("Check the units"), comment("They are grams")], position: { x: 0, y: 200 } },
        { id: "species", comments: [comment("Which species?")], position: { x: 300, y: 200 } },
      ],
      settings: { dataTransferBatchSize: 100 },
    };

    renderChanges(before, after, fixtureSchemas());

    expect(
      within(screen.getByRole("region", { name: "Comments" }))
        .getAllByRole("listitem")
        .map(item => item.textContent)
    ).toEqual(["Added: “Which species?”", "Replied to: “Check the units”"]);
    expect(screen.getByRole("region", { name: "Settings" })).toHaveTextContent("Batch size: 400 → 100");
  });

  it("says nothing changed of two states of a workflow that differ only in where their nodes stand", () => {
    const before = workflowContent([operation("Limit", "limit", { limit: 5 })]);
    const moved = <T extends { position: { x: number; y: number } }>(node: T) => ({
      ...node,
      position: { x: node.position.x + 400, y: node.position.y + 80 },
    });
    const after = { ...before, operations: before.operations.map(moved), results: before.results.map(moved) };

    renderChanges(before, after, fixtureSchemas("Limit"));

    expect(screen.getByText("Nothing changed")).toBeInTheDocument();
  });
});
