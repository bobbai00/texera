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
import { http, HttpResponse } from "msw/http";
import { describe, expect, it } from "vitest";
import { recordDownloads } from "@/testing/download";
import { admin, reader } from "@/testing/fixtures";
import { db } from "@/testing/mock-api";
import { addChat } from "@/testing/mock-api/agent";
import { addModel, type ModelSeed } from "@/testing/mock-api/model";
import { renderApp } from "@/testing/render";
import { server } from "@/testing/server";
import { signedInUserFor } from "@/testing/sign-in";

// The page is a dataset's page too (components/resource/versioned-resource-page.tsx): what both do alike is tested in
// features/dataset/components/dataset-page.test.tsx, and here what a model's page does of its own, and that each part
// of the page reaches a model's routes, not a dataset's.

const predict = "def predict(spot):\n    return spot.size > 3\n";

/** The admin's model "neuron-finder": v1 has predict.py, and v2 adds a README and the weights. */
function addFinder(seed: Partial<ModelSeed> = {}) {
  return addModel(db, {
    name: "neuron-finder",
    description: "Finds the neurons among the bright spots",
    framework: "sklearn",
    format: "joblib",
    versions: [
      { name: "v1", files: { "predict.py": predict } },
      { name: "v2 - weights", files: { "predict.py": predict, "README.md": "# Neuron finder\n", "model.joblib": "J" } },
    ],
    ...seed,
  });
}

const filesSection = () => screen.getByRole("region", { name: "Files" });
const preview = (name: string) => screen.findByRole("region", { name: `Preview of ${name}` });

/** The names of the files on the page, in the order shown. */
function fileNames() {
  return within(filesSection())
    .queryAllByRole("button", { name: /^Download / })
    .map(button => button.getAttribute("aria-label")?.replace("Download ", ""));
}

describe("ModelPage", () => {
  it("shows the model's name, description, owner and date, and what it was made with and how it is saved", async () => {
    const { mid } = addFinder();

    renderApp(`/models/${mid}`, { signedIn: signedInUserFor(admin) });

    expect(await screen.findByRole("heading", { level: 1, name: "neuron-finder" })).toBeInTheDocument();
    expect(screen.getByText("Finds the neurons among the bright spots")).toBeInTheDocument();
    expect(screen.getByText(/^Owner:/)).toHaveTextContent(
      "Owner: texera · Created Nov 12, 2026 · Framework: sklearn · Format: joblib"
    );
    const breadcrumb = screen.getByRole("navigation", { name: "breadcrumb" });
    expect(within(breadcrumb).getByRole("link", { name: "Models" })).toHaveAttribute("href", "/models");
  });

  it("says only what its owner said of how a model was made", async () => {
    const { mid } = addFinder({ framework: undefined, format: "torchscript" });

    renderApp(`/models/${mid}`, { signedIn: signedInUserFor(admin) });

    expect(await screen.findByText(/^Owner:/)).toHaveTextContent(
      /^Owner: texera · Created Nov 12, 2026 · Format: torchscript$/
    );
  });

  it("says the chat a model was made in, with the way to the chat", async () => {
    const chat = addChat(db, { by: admin, title: "Train a finder" });
    const { mid } = addFinder();
    db.resources.find(each => each.id === mid)!.createdIn = chat.id;

    renderApp(`/models/${mid}`, { signedIn: signedInUserFor(admin) });

    expect(await screen.findByText(/Made in the chat/)).toHaveTextContent("Made in the chat Train a finder");
    expect(screen.getByRole("link", { name: "Train a finder" })).toHaveAttribute("href", `/?chat=${chat.id}`);
  });

  it("shows the newest version's files, and opens on its README", async () => {
    const { mid } = addFinder();

    renderApp(`/models/${mid}`, { signedIn: signedInUserFor(admin) });

    expect(await screen.findByRole("combobox", { name: "Version" })).toHaveTextContent(/^v2 - weights/);
    expect(fileNames()).toEqual(["model.joblib", "predict.py", "README.md"]);
    const text = await within(await preview("README.md")).findByRole("article", { name: "Text of README.md" });
    expect(within(text).getByRole("heading", { level: 1 })).toHaveTextContent("Neuron finder");
  });

  it("shows the version and the file the address names, and puts the version chosen in the address", async () => {
    const { mid, versions } = addFinder();
    const { user, router } = renderApp(`/models/${mid}?version=${versions[0].mvid}&file=predict.py`, {
      signedIn: signedInUserFor(admin),
    });

    expect(await screen.findByRole("combobox", { name: "Version" })).toHaveTextContent(/^v1/);
    expect(fileNames()).toEqual(["predict.py"]);
    expect(
      await within(await preview("predict.py")).findByRole("textbox", { name: "Text of predict.py" })
    ).toHaveTextContent("def predict(spot):");

    await user.click(screen.getByRole("combobox", { name: "Version" }));
    await user.click(await screen.findByRole("option", { name: /^v2 - weights/ }));

    await waitFor(() =>
      expect(router.state.location.search).toEqual({ version: versions[1].mvid, file: "predict.py" })
    );
    expect(await preview("predict.py")).toBeVisible();
  });

  it("downloads a file of the model through the model's own link", async () => {
    const saved = recordDownloads();
    const { mid } = addFinder();
    const { user } = renderApp(`/models/${mid}`, { signedIn: signedInUserFor(admin) });

    await user.click(await screen.findByRole("button", { name: "Download predict.py" }));

    await waitFor(() => expect(saved.map(file => file.fileName)).toEqual(["predict.py"]));
    expect(await saved[0].blob.text()).toBe(predict);
  });

  it("makes a version of uploaded files, then shows it", async () => {
    const finder = addFinder();
    const { user, router } = renderApp(`/models/${finder.mid}`, { signedIn: signedInUserFor(admin) });

    await user.click(await screen.findByRole("button", { name: "New version" }));
    const dialog = await screen.findByRole("dialog", { name: "New version of neuron-finder" });
    expect(dialog).toHaveTextContent("with the model's other files");
    await user.upload(within(dialog).getByLabelText("Add files"), new File(["retrained"], "model.joblib"));
    await user.type(within(dialog).getByLabelText("Version description"), "retrained");
    await waitFor(() => expect(within(dialog).getByRole("button", { name: "Create version" })).toBeEnabled());
    await user.click(within(dialog).getByRole("button", { name: "Create version" }));

    expect(await screen.findByRole("combobox", { name: "Version" })).toHaveTextContent(/^v3 - retrained/);
    expect(router.state.location.search).toEqual({ version: finder.versions[2].mvid });
    expect(new TextDecoder().decode(finder.versions[2].files["model.joblib"])).toBe("retrained");
  });

  it("opens the share dialog", async () => {
    const { mid } = addFinder();
    const { user } = renderApp(`/models/${mid}`, { signedIn: signedInUserFor(admin) });

    await user.click(await screen.findByRole("button", { name: "Share" }));

    expect(screen.getByRole("dialog", { name: "Share neuron-finder" })).toBeInTheDocument();
  });

  it("deletes the model after asking, then opens the models, which no longer list it", async () => {
    const { mid } = addFinder();
    const { user, router } = renderApp(`/models/${mid}`, { signedIn: signedInUserFor(admin) });

    await user.click(await screen.findByRole("button", { name: "More actions for neuron-finder" }));
    await user.click(await screen.findByRole("menuitem", { name: "Delete" }));
    const dialog = await screen.findByRole("dialog", { name: "Delete neuron-finder?" });
    expect(dialog).toHaveTextContent("Its versions and files are deleted too. This cannot be undone.");
    await user.click(within(dialog).getByRole("button", { name: "Delete" }));

    expect(await screen.findByText("No models yet")).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/models");
    expect(db.models).toEqual([]);
  });

  it("lets someone the model is shared with to view read its files, and change nothing of it", async () => {
    const { mid } = addFinder({ grants: [{ uid: reader.uid, privilege: "READ" }] });

    renderApp(`/models/${mid}`, { signedIn: signedInUserFor(reader) });

    expect(await screen.findByRole("heading", { level: 1, name: "neuron-finder" })).toBeInTheDocument();
    expect(fileNames()).toEqual(["model.joblib", "predict.py", "README.md"]);
    expect(screen.getByText("Can view")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Share" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "New version" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "More actions for neuron-finder" })).not.toBeInTheDocument();
  });

  it("says so when the model has no versions yet", async () => {
    const { mid } = addModel(db, { name: "untrained" });

    renderApp(`/models/${mid}`, { signedIn: signedInUserFor(admin) });

    expect(await screen.findByText("No versions yet")).toBeInTheDocument();
    expect(screen.getByText("Add files to make the first version.")).toBeInTheDocument();
  });

  it("shows the server's message when the model does not exist, or the user may not see it", async () => {
    const { mid } = addFinder({ ownerUid: reader.uid });

    const missing = renderApp("/models/99", { signedIn: signedInUserFor(admin) });
    expect(await screen.findByRole("alert")).toHaveTextContent("Model 99 not found");
    missing.unmount();

    renderApp(`/models/${mid}`, { signedIn: signedInUserFor(admin) });
    expect(await screen.findByRole("alert")).toHaveTextContent("User has no access to this model");
  });

  it("shows the server's message when a file of the model cannot be read", async () => {
    const { mid } = addFinder();
    server.use(
      http.get("/api/model/download", () =>
        HttpResponse.json({ code: 404, message: "The file is no longer there." }, { status: 404 })
      )
    );

    renderApp(`/models/${mid}`, { signedIn: signedInUserFor(admin) });

    expect(await within(await preview("README.md")).findByRole("alert")).toHaveTextContent(
      "README.md could not be read."
    );
  });

  it("finds no page for an address whose model id is not a number", async () => {
    renderApp("/models/neuron-finder", { signedIn: signedInUserFor(admin) });

    expect(await screen.findByText("This page does not exist.")).toBeInTheDocument();
  });
});
