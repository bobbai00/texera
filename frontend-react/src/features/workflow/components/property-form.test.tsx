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

import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { schemaOf } from "@/testing/workflow";
import { type EnvironmentControl, PropertyForm, type PropertyFormProps } from "./property-form";

const penguinColumns = [
  { attributeName: "species", attributeType: "string" },
  { attributeName: "mass", attributeType: "integer" },
];

/** Shows the form of an operator type, holding its values as an editor does, and reports them after every change. */
function renderForm(operatorType: string, initial: Record<string, unknown>, props: Partial<PropertyFormProps> = {}) {
  const onChange = vi.fn();
  function Form() {
    const [values, setValues] = useState(initial);
    return (
      <PropertyForm
        schema={schemaOf(operatorType).jsonSchema}
        values={values}
        inputSchemas={[penguinColumns]}
        onChange={(key, value) => {
          // As the document does it: one property is set, or cleared.
          const changed = { ...values, [key]: value };
          if (value === undefined) delete changed[key];
          setValues(changed);
          onChange(changed);
        }}
        {...props}
      />
    );
  }
  return { user: userEvent.setup(), onChange, ...render(<Form />) };
}

/** Shows the form of a schema written for the test, for what no operator type of the fixture has. */
function renderSchema(properties: Record<string, object>, initial: Record<string, unknown>) {
  const onChange = vi.fn();
  function Form() {
    const [values, setValues] = useState(initial);
    return (
      <PropertyForm
        schema={{ type: "object", properties } as PropertyFormProps["schema"]}
        values={values}
        inputSchemas={[penguinColumns]}
        onChange={(key, value) => {
          setValues({ ...values, [key]: value });
          onChange(key, value);
        }}
      />
    );
  }
  return { user: userEvent.setup(), onChange, ...render(<Form />) };
}

describe("PropertyForm", () => {
  it("shows a field for each setting, in the backend's order, marking the ones an operation needs", () => {
    const { container } = renderForm("CSVFileScan", { fileEncoding: "UTF_8", hasHeader: true });

    expect(screen.getByRole("combobox", { name: "File Encoding *" })).toHaveTextContent("UTF_8");
    expect(screen.getByLabelText("Limit")).toHaveValue(null);
    expect(screen.getByRole("checkbox", { name: "Header *" })).toBeChecked();
    expect([...container.querySelectorAll("label")].map(label => label.textContent)).toEqual([
      "File Encoding *",
      "Limit",
      "Offset",
      "Delimiter",
      "Header *",
    ]);
    expect(screen.queryByText("Dummy Property List")).not.toBeInTheDocument();
  });

  it("leaves out a setting that names a file or a version, which is read into the operation on the canvas", () => {
    renderForm("CSVFileScan", { fileName: "/dataset/texera/penguins/v1/adelie.csv", hasHeader: true });
    expect(screen.queryByLabelText("File *")).not.toBeInTheDocument();
    expect(screen.queryByText("/dataset/texera/penguins/v1/adelie.csv")).not.toBeInTheDocument();

    renderSchema(
      {
        datasetVersionPath: { type: "string", title: "Dataset version" },
        modelName: { type: "string", title: "Model name" },
      },
      { datasetVersionPath: "/dataset/texera/penguins/v1" }
    );
    expect(screen.queryByLabelText("Dataset version")).not.toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Model name" })).toHaveValue("");
  });

  it("leaves out a property that is edited somewhere else", () => {
    renderForm("PythonUDFV2", { code: "yield tuple_", workers: 1 }, { omit: ["code"] });

    expect(screen.queryByLabelText("Python script *")).not.toBeInTheDocument();
    expect(screen.getByLabelText("Worker count *")).toHaveValue(1);
  });

  it("reports text, numbers and switches as the values they are, and leaves out what is cleared", async () => {
    const { user, onChange } = renderForm("CSVFileScan", { limit: 5, offset: 1, hasHeader: true });

    await user.type(screen.getByLabelText("Limit"), "0");
    expect(onChange).toHaveBeenLastCalledWith({ limit: 50, offset: 1, hasHeader: true });

    await user.clear(screen.getByLabelText("Offset"));
    expect(onChange).toHaveBeenLastCalledWith({ limit: 50, hasHeader: true });

    await user.click(screen.getByRole("checkbox", { name: "Header *" }));
    expect(onChange).toHaveBeenLastCalledWith({ limit: 50, hasHeader: false });
  });

  it("keeps a text that an operation needs, as empty text, when its field is emptied", async () => {
    const values = { attribute: "species", keyword: "Ad", isCaseSensitive: false };
    const { user, onChange } = renderForm("KeywordSearch", values);

    await user.type(screen.getByLabelText("keywords *"), "elie");
    expect(onChange).toHaveBeenLastCalledWith({ ...values, keyword: "Adelie" });

    await user.clear(screen.getByLabelText("keywords *"));
    expect(onChange).toHaveBeenLastCalledWith({ ...values, keyword: "" });
  });

  it("edits a list of rows: adds one, fills it from the input's columns, and removes it", async () => {
    const { user, onChange } = renderForm("Filter", { predicates: [] });

    await user.click(screen.getByRole("button", { name: "Add" }));
    const row = within(screen.getByRole("list", { name: "Predicates *" })).getByRole("listitem");
    await user.click(within(row).getByRole("combobox", { name: "Attribute *" }));
    await user.click(await screen.findByRole("option", { name: "mass" }));
    expect(onChange).toHaveBeenLastCalledWith({ predicates: [{ attribute: "mass" }] });

    await user.click(screen.getByRole("button", { name: "Remove row 1 of Predicates *" }));
    expect(onChange).toHaveBeenLastCalledWith({ predicates: [] });
  });

  it("hides a field of a row while another field of that row makes it pointless", async () => {
    const { user } = renderForm("Filter", {
      predicates: [
        { attribute: "mass", condition: ">", value: "3600" },
        { attribute: "species", condition: "=", value: "Adelie" },
      ],
    });
    const [first, second] = within(screen.getByRole("list", { name: "Predicates *" })).getAllByRole("listitem");

    await user.click(within(first).getByRole("combobox", { name: "Condition *" }));
    await user.click(await screen.findByRole("option", { name: "is null" }));

    expect(within(first).queryByLabelText("Value")).not.toBeInTheDocument();
    expect(within(second).getByLabelText("Value")).toHaveValue("Adelie");
  });

  it("takes a column's name as text while the input's columns are unknown", () => {
    renderForm("KeywordSearch", { attribute: "bill", keyword: "x", isCaseSensitive: false }, { inputSchemas: [] });
    expect(screen.getByLabelText("attribute *")).toHaveValue("bill");
  });

  it("lets several columns be ticked", async () => {
    const { user, onChange } = renderForm("Aggregate", { aggregations: [], groupByKeys: ["species"] });

    await user.click(screen.getByRole("checkbox", { name: "mass" }));
    expect(onChange).toHaveBeenLastCalledWith({ aggregations: [], groupByKeys: ["species", "mass"] });
  });

  it("changes nothing when it is disabled", () => {
    renderForm("CSVFileScan", { limit: 5, hasHeader: true }, { disabled: true });

    expect(screen.getByLabelText("Limit")).toBeDisabled();
    expect(screen.getByRole("checkbox", { name: "Header *" })).toBeDisabled();
  });

  it("warns about a column of a type the operator does not expect, without refusing it", async () => {
    const { user } = renderForm("BarChart", { value: "species", fields: "species" });

    expect(screen.getByRole("note")).toHaveTextContent(
      'The type of "species" is string, but integer, long or double is expected.'
    );

    await user.click(screen.getByRole("combobox", { name: /^Value Column/ }));
    await user.click(await screen.findByRole("option", { name: "mass" }));
    expect(screen.queryByRole("note")).not.toBeInTheDocument();
  });

  it("offers the usual delimiters by name, and takes another that is typed", async () => {
    const delimiter = { type: "string", title: "Delimiter", widget: { formlyConfig: { type: "delimiter" } } };
    const { user, onChange } = renderSchema({ customDelimiter: delimiter }, { customDelimiter: "," });
    const choice = screen.getByRole("combobox", { name: "Delimiter" });
    expect(choice).toHaveTextContent("Comma ( , )");

    await user.click(choice);
    await user.click(await screen.findByRole("option", { name: "Tab" }));
    expect(onChange).toHaveBeenLastCalledWith("customDelimiter", "\t");

    await user.click(choice);
    await user.click(await screen.findByRole("option", { name: "Another character…" }));
    const typed = screen.getByRole("textbox", { name: "Delimiter, typed" });
    await user.clear(typed);
    await user.type(typed, "##");
    expect(onChange).toHaveBeenLastCalledWith("customDelimiter", "##");
    expect(screen.getByRole("alert")).toHaveTextContent("A delimiter here is a single character.");
  });

  it("edits a list of texts one by one", async () => {
    const corners = { type: "array", title: "Corners", items: { type: "string" } };
    const { user, onChange } = renderSchema({ corners }, { corners: ["0,0"] });

    await user.click(screen.getByRole("button", { name: "Add" }));
    await user.type(screen.getByRole("textbox", { name: "Corners, 2" }), "9");
    expect(onChange).toHaveBeenLastCalledWith("corners", ["0,0", "9"]);

    await user.click(screen.getByRole("button", { name: "Remove 1 of Corners" }));
    expect(onChange).toHaveBeenLastCalledWith("corners", ["9"]);
  });

  it("has the environment a Python operation runs in picked with the control it is given, told what the operator needs", async () => {
    // A stand-in for the picker: it says what it was given, and picks environment 7.
    const environment: EnvironmentControl = ({ id, value, required, onChange }) => (
      <button
        id={id}
        type="button"
        onClick={() => onChange(7)}>
        {`${value ?? "none"} of ${required ?? "any"}`}
      </button>
    );
    const { user, onChange } = renderForm(
      "BarChart",
      { value: "mass", fields: "species" },
      { controls: { environment }, requiredEnvironment: "plotting" }
    );

    const control = screen.getByRole("button", { name: "Environment" });
    expect(control).toHaveTextContent("none of plotting");
    expect(screen.getByText(/Without one, it runs in the one it needs/)).toBeInTheDocument();

    await user.click(control);
    expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ environment: 7 }));
    expect(control).toHaveTextContent("7 of plotting");
  });

  it("takes an environment's id as a number without the control, and clears it when it is emptied", async () => {
    const { user, onChange } = renderForm("Sort", { environment: 4 });

    const field = screen.getByRole("spinbutton", { name: "Environment" });
    expect(field).toHaveValue(4);
    await user.clear(field);
    expect(onChange.mock.lastCall?.[0]).not.toHaveProperty("environment");
    await user.type(field, "12");
    expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ environment: 12 }));
  });
});
