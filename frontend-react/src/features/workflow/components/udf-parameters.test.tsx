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

import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { UdfParameter } from "@/lib/workflow/udf-parameters";
import { UdfParameters } from "./udf-parameters";

const count: UdfParameter = { attribute: { attributeName: "count", attributeType: "integer" }, value: "7" };
const weights: UdfParameter = {
  attribute: { attributeName: "weights", attributeType: "string" },
  value: "",
  inputType: "model",
};

describe("UdfParameters", () => {
  it("names each parameter at its control, and one that takes a version by its row, which says where it comes from", () => {
    render(
      <UdfParameters
        parameters={[count, weights]}
        onChange={vi.fn()}
        onAdd={vi.fn()}
      />
    );

    expect(screen.getByRole("spinbutton", { name: "count integer" })).toHaveValue(7);
    expect(screen.getByRole("group", { name: "weights model" })).toHaveAccessibleDescription(
      "Read from a version on the canvas: draw a line from it to this operation."
    );
  });

  it("offers to declare a parameter only where one can be declared", () => {
    const { rerender } = render(
      <UdfParameters
        parameters={[count]}
        onChange={vi.fn()}
        onAdd={vi.fn()}
      />
    );
    expect(screen.getByRole("button", { name: "Add a parameter" })).toBeVisible();

    rerender(
      <UdfParameters
        parameters={[count]}
        onChange={vi.fn()}
      />
    );

    expect(screen.queryByRole("button", { name: "Add a parameter" })).not.toBeInTheDocument();
  });
});
