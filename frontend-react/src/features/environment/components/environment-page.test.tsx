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
import { describe, expect, it } from "vitest";
import { admin, reader } from "@/testing/fixtures";
import { db } from "@/testing/mock-api";
import {
  addBuiltinEnvironments,
  addEnvironment,
  addVersion,
  type EnvironmentSeed,
  newestOf,
} from "@/testing/mock-api/environment";
import { renderApp } from "@/testing/render";
import { signedInUserFor } from "@/testing/sign-in";

/** Default and Plotting, as Texera comes with them, and the admin's nlp, based on Plotting, which adds nltk. */
function addNlp(seed: Partial<EnvironmentSeed> = {}) {
  const { plotting } = addBuiltinEnvironments(db);
  const nlp = addEnvironment(db, {
    name: "nlp",
    description: "Tokenizers and corpora",
    base: plotting.rid,
    requirements: ["nltk==3.9.1"],
    ...seed,
  });
  return { plotting, nlp };
}

const packagesIn = (list: HTMLElement) =>
  within(list)
    .getAllByRole("listitem")
    .map(item => item.textContent);

describe("EnvironmentPage", () => {
  it("shows its newest version: what it is based on, its Python, what it adds and what it is built for", async () => {
    const { plotting, nlp } = addNlp({ gpu: true });

    renderApp(`/environments/${nlp.rid}`, { signedIn: signedInUserFor(admin) });

    expect(await screen.findByRole("heading", { level: 1, name: "nlp" })).toBeInTheDocument();
    expect(screen.getByText("Tokenizers and corpora")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Version 1, the newest" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Plotting, version 1" })).toHaveAttribute(
      "href",
      `/environments/${plotting.rid}?version=1`
    );
    expect(screen.getByText("3.12")).toBeInTheDocument();
    expect(packagesIn(screen.getByRole("list", { name: "Packages it adds" }))).toEqual(["nltk==3.9.1"]);
    expect(screen.getByText("CPUs and GPUs")).toBeInTheDocument();
  });

  it("lists its builds: every package a ready one runs with, those under it included, and why one failed", async () => {
    const { nlp } = addNlp({ gpu: true });
    const gpu = newestOf(nlp).builds[1];
    Object.assign(gpu, { status: "FAILED", error: "torch==2.13.0 has no wheel on the CUDA 12.8 index" });
    const { user } = renderApp(`/environments/${nlp.rid}`, { signedIn: signedInUserFor(admin) });

    const ready = await screen.findByRole("listitem", { name: "CPU · x86_64" });
    expect(ready).toHaveTextContent("Ready");
    await user.click(within(ready).getByText(/^Python 3\.12\.16, 6 packages/));
    expect(packagesIn(within(ready).getByRole("list", { name: "Packages it runs with" }))).toEqual([
      "nltk==3.9.1",
      "numpy==2.1.3",
      "pandas==2.2.3",
      "plotly==5.24.1",
      "pyarrow==18.1.0",
      "wordcloud==1.9.4",
    ]);
    const failed = screen.getByRole("listitem", { name: "GPU, with CUDA · x86_64" });
    expect(failed).toHaveTextContent("Failed");
    expect(failed).toHaveTextContent("torch==2.13.0 has no wheel on the CUDA 12.8 index");
  });

  it("shows the version the address names, and another that is chosen, which the address then names", async () => {
    const { nlp } = addNlp();
    addVersion(db, nlp, {
      base: newestOf(nlp).base,
      requirements: ["nltk==3.9.1", "regex==2024.11.6"],
      gpu: false,
    });
    const { user, router } = renderApp(`/environments/${nlp.rid}?version=1`, { signedIn: signedInUserFor(admin) });

    expect(await screen.findByRole("heading", { name: "Version 1" })).toBeInTheDocument();
    expect(screen.queryByText("regex==2024.11.6")).not.toBeInTheDocument();

    await user.click(screen.getByRole("combobox", { name: "Version" }));
    await user.click(await screen.findByRole("option", { name: /^Version 2/ }));

    expect(await screen.findByRole("heading", { name: "Version 2, the newest" })).toBeInTheDocument();
    expect(packagesIn(screen.getByRole("list", { name: "Packages it adds" }))).toEqual([
      "nltk==3.9.1",
      "regex==2024.11.6",
    ]);
    expect(router.state.location.search).toEqual({ version: 2 });
  });

  it("adds a version, which starts from the newest, and shows it with its builds waiting", async () => {
    const { plotting, nlp } = addNlp();
    const { user } = renderApp(`/environments/${nlp.rid}`, { signedIn: signedInUserFor(admin) });

    await user.click(await screen.findByRole("button", { name: "New version" }));
    const dialog = screen.getByRole("dialog", { name: "New version of nlp" });
    const packages = within(dialog).getByRole("textbox", { name: "Packages it adds" });
    expect(packages).toHaveValue("nltk==3.9.1");
    await user.type(packages, "{Enter}Regex==2024.11.6");
    await user.click(within(dialog).getByRole("checkbox", { name: "Build it for GPUs too" }));
    await user.click(within(dialog).getByRole("button", { name: "Add version" }));

    expect(await screen.findByRole("heading", { name: "Version 2, the newest" })).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(packagesIn(screen.getByRole("list", { name: "Packages it adds" }))).toEqual([
      "nltk==3.9.1",
      "regex==2024.11.6",
    ]);
    expect(screen.getByRole("listitem", { name: "GPU, with CUDA · x86_64" })).toHaveTextContent("Waiting");
    expect(newestOf(nlp)).toMatchObject({
      vno: 2,
      base: { rid: plotting.rid, vno: 1 },
      requirements: ["nltk==3.9.1", "regex==2024.11.6"],
      gpu: true,
      creatorUid: admin.uid,
    });
  });

  it("says why the catalog refuses a version: one that would change nothing, or a bound pip reads otherwise", async () => {
    const { nlp } = addNlp();
    const { user } = renderApp(`/environments/${nlp.rid}`, { signedIn: signedInUserFor(admin) });

    await user.click(await screen.findByRole("button", { name: "New version" }));
    const dialog = screen.getByRole("dialog", { name: "New version of nlp" });
    await user.click(within(dialog).getByRole("button", { name: "Add version" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      'Version 1 of "nlp" already has this, so a new version would change nothing.'
    );

    const packages = within(dialog).getByRole("textbox", { name: "Packages it adds" });
    await user.clear(packages);
    await user.type(packages, "nltk~=3.9");
    await user.click(within(dialog).getByRole("button", { name: "Add version" }));
    expect(await within(dialog).findByText(/^Version "~=3.9" of package "nltk" is not valid/)).toHaveTextContent(
      'Version "~=3.9" of package "nltk" is not valid: a version bound starts with ==, >= or <=.'
    );
    expect(nlp.versions).toHaveLength(1);
  });

  it("moves to the newer version of what it is based on", async () => {
    const { plotting, nlp } = addNlp();
    addVersion(db, plotting, {
      base: newestOf(plotting).base,
      requirements: ["plotly==6.0.0", "wordcloud==1.9.4"],
      gpu: false,
    });
    const { user } = renderApp(`/environments/${nlp.rid}`, { signedIn: signedInUserFor(admin) });

    expect(await screen.findByText("Plotting has a newer version, version 2")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Move to version 2" }));

    expect(await screen.findByRole("heading", { name: "Version 2, the newest" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Plotting, version 2" })).toBeInTheDocument();
    expect(screen.queryByText(/has a newer version/)).not.toBeInTheDocument();
    expect(newestOf(nlp)).toMatchObject({ vno: 2, base: { rid: plotting.rid, vno: 2 }, requirements: ["nltk==3.9.1"] });
  });

  it("lets whoever may use one that comes with Texera change nothing of it", async () => {
    const { plotting } = addBuiltinEnvironments(db);

    renderApp(`/environments/${plotting.rid}`, { signedIn: signedInUserFor(reader) });

    expect(await screen.findByRole("heading", { level: 1, name: "Plotting" })).toBeInTheDocument();
    expect(screen.getByText("Can view")).toBeInTheDocument();
    expect(screen.getByText(/^Owner:/)).toHaveTextContent("Owner: Texera · Created Nov 1, 2026 · Comes with Texera");
    expect(screen.queryByRole("button", { name: "New version" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Share" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "More actions for Plotting" })).not.toBeInTheDocument();
  });

  it("lets an administrator add a version to one that comes with Texera and delete it, but not share it", async () => {
    const { plotting } = addBuiltinEnvironments(db);
    const { user } = renderApp(`/environments/${plotting.rid}`, { signedIn: signedInUserFor(admin) });

    expect(await screen.findByRole("button", { name: "New version" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Share" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "More actions for Plotting" }));
    expect(await screen.findByRole("menuitem", { name: "Delete" })).toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: "Share" })).not.toBeInTheDocument();
  });

  it("names the Python a new version of Default brings, which nothing else names", async () => {
    const { defaultEnvironment } = addBuiltinEnvironments(db);
    const { user } = renderApp(`/environments/${defaultEnvironment.rid}`, { signedIn: signedInUserFor(admin) });

    expect(await screen.findByText("Nothing: it brings Python itself")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "New version" }));
    const dialog = screen.getByRole("dialog", { name: "New version of Default" });
    expect(within(dialog).queryByRole("combobox", { name: "Based on" })).not.toBeInTheDocument();
    const python = within(dialog).getByRole("textbox", { name: "Python" });
    expect(python).toHaveValue("3.12");
    await user.clear(python);
    await user.type(python, "3.13");
    await user.click(within(dialog).getByRole("button", { name: "Add version" }));

    expect(await screen.findByRole("heading", { name: "Version 2, the newest" })).toBeInTheDocument();
    expect(newestOf(defaultEnvironment)).toMatchObject({ vno: 2, python: "3.13" });
    expect(newestOf(defaultEnvironment).base).toBeUndefined();
  });

  it("deletes an environment after asking, and says why the catalog keeps one that another is based on", async () => {
    const { nlp } = addNlp();
    const extra = addEnvironment(db, { name: "nlp-extra", base: nlp.rid, requirements: ["regex==2024.11.6"] });
    const { user, router } = renderApp(`/environments/${nlp.rid}`, { signedIn: signedInUserFor(admin) });

    await user.click(await screen.findByRole("button", { name: "More actions for nlp" }));
    await user.click(await screen.findByRole("menuitem", { name: "Delete" }));
    const dialog = await screen.findByRole("dialog", { name: "Delete nlp?" });
    expect(dialog).toHaveTextContent("Its versions and their builds are deleted too.");
    await user.click(within(dialog).getByRole("button", { name: "Delete" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      '1 version of other environments is based on "nlp", so it cannot be removed while they are.'
    );

    db.environments = db.environments.filter(each => each !== extra);
    db.resources = db.resources.filter(each => each.id !== extra.rid);
    await user.click(within(dialog).getByRole("button", { name: "Delete" }));

    expect(await screen.findByRole("heading", { level: 1, name: "Environments" })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/environments");
    expect(db.environments.map(each => each.name)).toEqual(["Default", "Plotting"]);
  });

  it("shows the catalog's message when the environment is not there for the user", async () => {
    const { nlp } = addNlp({ ownerUid: reader.uid });

    renderApp(`/environments/${nlp.rid}`, { signedIn: signedInUserFor(admin) });

    expect(await screen.findByRole("alert")).toHaveTextContent(`No resource ${nlp.rid}.`);
  });
});
