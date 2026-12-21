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
import { http, HttpResponse } from "msw";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { admin, reader } from "@/testing/fixtures";
import { db } from "@/testing/mock-api";
import { addBuiltinEnvironments, addEnvironment } from "@/testing/mock-api/environment";
import { renderWithProviders } from "@/testing/render";
import { server } from "@/testing/server";
import { signedInUserFor } from "@/testing/sign-in";
import { EnvironmentPicker, type EnvironmentPickerProps } from "./environment-picker";

/**
 * Default and Plotting, as Texera comes with them; the admin's nlp, based on Plotting, and stats, based on Default; and
 * the reader's deep, based on Plotting, which they share with the admin.
 */
function addEnvironments() {
  const { defaultEnvironment, plotting } = addBuiltinEnvironments(db);
  const nlp = addEnvironment(db, { name: "nlp", base: plotting.rid, requirements: ["nltk==3.9.1"] });
  const stats = addEnvironment(db, { name: "stats", requirements: ["statsmodels==0.14.4"] });
  const deep = addEnvironment(db, {
    name: "deep",
    ownerUid: reader.uid,
    base: plotting.rid,
    grants: [{ uid: admin.uid, privilege: "READ" }],
  });
  return { defaultEnvironment, plotting, nlp, stats, deep };
}

/** The picker under a label, as the form of an operator's properties shows it, holding what is picked. */
function renderPicker({ value, required }: Partial<Pick<EnvironmentPickerProps, "value" | "required">> = {}) {
  const onChange = vi.fn();
  function Field() {
    const [picked, setPicked] = useState(value);
    return (
      <>
        <label htmlFor="environment">Environment</label>
        <EnvironmentPicker
          id="environment"
          value={picked}
          required={required}
          onChange={next => {
            setPicked(next);
            onChange(next);
          }}
        />
      </>
    );
  }
  return { onChange, ...renderWithProviders(<Field />, { signedIn: signedInUserFor(admin) }) };
}

const options = () => screen.getAllByRole("option").map(option => option.textContent);

describe("EnvironmentPicker", () => {
  it("offers the environments based on the one the operator needs, which it runs in without a pick", async () => {
    const { nlp, deep } = addEnvironments();
    const { user, onChange } = renderPicker({ required: "plotting" });

    const picker = screen.getByRole("combobox", { name: "Environment" });
    expect(picker).toHaveTextContent("Plotting, which it needs");
    await user.click(picker);
    // Default and stats are not based on Plotting, and Plotting is what no pick runs it in.
    await screen.findByRole("option", { name: "nlp" });
    expect(options()[0]).toBe("Plotting, which it needs");
    expect(options().slice(1).toSorted()).toEqual(["deep, reader's", "nlp"]);
    expect(screen.queryByRole("group", { name: "Come with Texera" })).not.toBeInTheDocument();

    await user.click(screen.getByRole("option", { name: "nlp" }));
    expect(onChange).toHaveBeenLastCalledWith(nlp.rid);
    expect(picker).toHaveTextContent("nlp");

    await user.click(picker);
    await user.click(screen.getByRole("option", { name: "deep, reader's" }));
    expect(onChange).toHaveBeenLastCalledWith(deep.rid);

    await user.click(picker);
    await user.click(screen.getByRole("option", { name: "Plotting, which it needs" }));
    expect(onChange).toHaveBeenLastCalledWith(undefined);
  });

  it("offers every environment the user may use to an operator that needs none, which runs in Default without a pick", async () => {
    const { plotting } = addEnvironments();
    const { user, onChange } = renderPicker();

    const picker = screen.getByRole("combobox", { name: "Environment" });
    expect(picker).toHaveTextContent("Default");
    await user.click(picker);
    await screen.findByRole("option", { name: "nlp" });
    const yours = screen.getByRole("group", { name: "Yours and shared with you" });
    expect(
      within(yours)
        .getAllByRole("option")
        .map(option => option.textContent)
    ).toEqual(expect.arrayContaining(["nlp", "stats", "deep, reader's"]));
    const builtins = screen.getByRole("group", { name: "Come with Texera" });
    // Default is the choice of none, not offered again.
    expect(
      within(builtins)
        .getAllByRole("option")
        .map(option => option.textContent)
    ).toEqual(["Plotting"]);

    await user.click(within(builtins).getByRole("option", { name: "Plotting" }));
    expect(onChange).toHaveBeenLastCalledWith(plotting.rid);
  });

  it("still shows an environment picked earlier that the operator cannot run in, and says why", async () => {
    const { stats } = addEnvironments();

    renderPicker({ required: "plotting", value: stats.rid });
    const picker = screen.getByRole("combobox", { name: "Environment" });
    // By its id, until the environments are listed.
    expect(picker).toHaveTextContent(`Environment ${stats.rid}`);
    await waitFor(() => expect(picker).toHaveTextContent("stats, which is not based on Plotting"));
  });

  it("still shows an environment picked earlier that the user can no longer use", async () => {
    addEnvironments();
    // Someone else's that was never shared with the admin, or was unshared since.
    const kept = addEnvironment(db, { name: "kept", ownerUid: reader.uid });

    renderPicker({ value: kept.rid });
    const picker = screen.getByRole("combobox", { name: "Environment" });
    await waitFor(() => expect(picker).toHaveTextContent(`Environment ${kept.rid}, which you cannot use`));
  });

  it("says when the environments cannot be listed, and offers the one the operator runs in without a pick", async () => {
    addEnvironments();
    server.use(http.get("/api/v1/environments", () => HttpResponse.json({ message: "down" }, { status: 503 })));
    const { user } = renderPicker({ required: "plotting" });

    expect(await screen.findByRole("alert", {}, { timeout: 5000 })).toHaveTextContent(
      "Your environments could not be listed"
    );
    await user.click(screen.getByRole("combobox", { name: "Environment" }));
    expect(options()).toEqual(["Plotting, which it needs"]);
  });
});
