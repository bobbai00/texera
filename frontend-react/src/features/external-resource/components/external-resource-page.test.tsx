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
import { admin, reader } from "@/testing/fixtures";
import { db } from "@/testing/mock-api";
import { addChat } from "@/testing/mock-api/agent";
import { addExternalResource, type ExternalResourceSeed } from "@/testing/mock-api/external-resource";
import { renderApp } from "@/testing/render";
import { server } from "@/testing/server";
import { signedInUserFor } from "@/testing/sign-in";

const commit = "9f3b2c1d8e7a6b5c4d3e2f1a0b9c8d7e6f5a4b3c";
const analysis = "def calculate_densities(counts, volumes):\n    return counts / volumes\n";

/** The admin's brainglobe-utils, pinned at a commit, with a README, two modules and a picture. */
function addUtils(seed: Partial<ExternalResourceSeed> = {}) {
  return addExternalResource(db, {
    name: "brainglobe-utils",
    description: "Shared general purpose tools for the BrainGlobe project",
    url: "https://github.com/brainglobe/brainglobe-utils",
    revision: commit,
    ref: "main",
    files: {
      "README.md": "# brainglobe-utils\n\nShared *tools*.",
      "brainglobe_utils/brainmapper/analysis.py": analysis,
      "brainglobe_utils/general/system.py": "import os\n",
      "docs/logo.png": { size: 4096, withheld: "It is not text." },
    },
    ...seed,
  });
}

const preview = (name: string) => screen.findByRole("region", { name: `Preview of ${name}` });

describe("ExternalResourcePage", () => {
  it("shows the resource's name, description, owner and date, and the chat it was added in", async () => {
    const chat = addChat(db, { by: admin, title: "Turn a repository into a workflow" });
    const { rid } = addUtils({ createdIn: chat.id });

    renderApp(`/external-resources/${rid}`, { signedIn: signedInUserFor(admin) });

    expect(await screen.findByRole("heading", { level: 1, name: "brainglobe-utils" })).toBeInTheDocument();
    expect(screen.getByText("Shared general purpose tools for the BrainGlobe project")).toBeInTheDocument();
    expect(screen.getByText(/^Owner:/)).toHaveTextContent(
      "Owner: texera · Created Nov 12, 2026 · Made in the chat Turn a repository into a workflow"
    );
    const breadcrumb = screen.getByRole("navigation", { name: "breadcrumb" });
    expect(within(breadcrumb).getByRole("link", { name: "External resources" })).toHaveAttribute(
      "href",
      "/external-resources"
    );
  });

  it("says where it is kept: on GitHub, at its address, at the commit Texera refers to, which the address opens at", async () => {
    const { rid } = addUtils();

    renderApp(`/external-resources/${rid}`, { signedIn: signedInUserFor(admin) });

    const origin = await screen.findByRole("region", { name: "Where it is from" });
    expect(origin).toHaveTextContent("Kept onGitHub");
    const address = within(origin).getByRole("link", { name: "github.com/brainglobe/brainglobe-utils" });
    expect(address).toHaveAttribute("href", `https://github.com/brainglobe/brainglobe-utils/tree/${commit}`);
    expect(address).toHaveAttribute("target", "_blank");
    expect(within(origin).getByText("9f3b2c1")).toHaveAttribute("title", commit);
    expect(origin).toHaveTextContent("the head of main when it was added");
    expect(origin).toHaveTextContent("Files4");
  });

  it("lists its files in their folders, and shows its README formatted, under them", async () => {
    const { rid } = addUtils();

    renderApp(`/external-resources/${rid}`, { signedIn: signedInUserFor(admin) });

    const files = await screen.findByRole("list", { name: "Files" });
    expect(
      within(files)
        .getAllByRole("button")
        .map(button => button.textContent)
    ).toEqual(["analysis.py", "system.py", "logo.png", "README.md"]);
    expect(within(files).getByRole("list", { name: "brainmapper" })).toBeInTheDocument();
    const readme = await screen.findByRole("article", { name: "Text of README.md" });
    expect(within(readme).getByRole("heading", { level: 1 })).toHaveTextContent("brainglobe-utils");
    expect(within(readme).getByText("tools").tagName).toBe("EM");
    // Until a file is chosen, none is shown beside the files.
    expect(screen.getByText("Choose a file to read it")).toBeVisible();
  });

  it("shows the file the address names as code, at the resource's commit", async () => {
    const { rid } = addUtils();

    renderApp(`/external-resources/${rid}?file=brainglobe_utils%2Fbrainmapper%2Fanalysis.py`, {
      signedIn: signedInUserFor(admin),
    });

    const shown = await preview("analysis.py");
    expect(await within(shown).findByRole("textbox", { name: "Text of analysis.py" })).toHaveTextContent(
      "def calculate_densities(counts, volumes):"
    );
    expect(screen.getByRole("button", { name: "analysis.py" })).toHaveAttribute("aria-current", "true");
    // It is read, and not downloaded: what Texera keeps is the reference.
    expect(within(shown).queryByRole("button", { name: "Download" })).not.toBeInTheDocument();
  });

  it("shows the file that is chosen, and puts it in the address", async () => {
    const { rid } = addUtils();
    const { user, router } = renderApp(`/external-resources/${rid}`, { signedIn: signedInUserFor(admin) });

    await user.click(await screen.findByRole("button", { name: "system.py" }));

    expect(
      await within(await preview("system.py")).findByRole("textbox", { name: "Text of system.py" })
    ).toHaveTextContent("import os");
    expect(router.state.location.search).toEqual({ file: "brainglobe_utils/general/system.py" });
  });

  it("shows a Markdown file formatted, and says why a file that is not text is not shown", async () => {
    const { rid } = addUtils();
    const { router } = renderApp(`/external-resources/${rid}?file=README.md`, { signedIn: signedInUserFor(admin) });

    const readme = await preview("README.md");
    expect(await within(readme).findByRole("article", { name: "Text of README.md" })).toHaveTextContent(
      "Shared tools."
    );

    await router.navigate({
      to: "/external-resources/$resourceId",
      params: { resourceId: rid },
      search: { file: "docs/logo.png" },
    });

    const logo = await preview("logo.png");
    expect(await within(logo).findByText("Its text is not shown")).toBeVisible();
    expect(logo).toHaveTextContent("It is not text.");
  });

  it("says so when the address names a file it does not have", async () => {
    const { rid } = addUtils();

    renderApp(`/external-resources/${rid}?file=setup.py`, { signedIn: signedInUserFor(admin) });

    expect(await screen.findByText("It has no file setup.py")).toBeVisible();
  });

  it("says why a file could not be read", async () => {
    const { rid } = addUtils();
    server.use(
      http.get("/api/v1/external-resources/:rid/file", () =>
        HttpResponse.json({ code: "unavailable", message: "GitHub could not be reached." }, { status: 503 })
      )
    );

    renderApp(`/external-resources/${rid}?file=brainglobe_utils%2Fgeneral%2Fsystem.py`, {
      signedIn: signedInUserFor(admin),
    });

    expect(await within(await preview("system.py")).findByRole("alert")).toHaveTextContent(
      "GitHub could not be reached."
    );
  });

  it("says that some files are not listed, when GitHub listed fewer than the repository has", async () => {
    const { rid } = addUtils({ truncated: true });

    renderApp(`/external-resources/${rid}`, { signedIn: signedInUserFor(admin) });

    expect(await screen.findByText(/It has more files than GitHub lists at once/)).toBeVisible();
  });

  it("says so when it has no files at its revision", async () => {
    const { rid } = addUtils({ files: {} });

    renderApp(`/external-resources/${rid}`, { signedIn: signedInUserFor(admin) });

    expect(await screen.findByText("It has no files at this revision")).toBeVisible();
  });

  it("lets its owner share it, and delete it after asking, then opens the list, which no longer has it", async () => {
    const { rid } = addUtils();
    const { user, router } = renderApp(`/external-resources/${rid}`, { signedIn: signedInUserFor(admin) });

    await user.click(await screen.findByRole("button", { name: "Share" }));
    expect(screen.getByRole("dialog", { name: "Share brainglobe-utils" })).toBeInTheDocument();
    await user.keyboard("{Escape}");

    await user.click(screen.getByRole("button", { name: "More actions for brainglobe-utils" }));
    await user.click(await screen.findByRole("menuitem", { name: "Delete" }));
    const dialog = await screen.findByRole("dialog", { name: "Delete brainglobe-utils?" });
    expect(dialog).toHaveTextContent(
      "Only Texera's record of it is deleted: the repository stays where it is kept. This cannot be undone."
    );
    await user.click(within(dialog).getByRole("button", { name: "Delete" }));

    expect(await screen.findByText("No external resources yet")).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/external-resources");
    expect(db.externalResources).toEqual([]);
  });

  it("lets someone it is shared with to view read its files, and change nothing of it", async () => {
    const { rid } = addUtils({ grants: [{ uid: reader.uid, privilege: "READ" }] });

    renderApp(`/external-resources/${rid}`, { signedIn: signedInUserFor(reader) });

    expect(await screen.findByRole("heading", { level: 1, name: "brainglobe-utils" })).toBeInTheDocument();
    expect(screen.getByText("Can view")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "analysis.py" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Share" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "More actions for brainglobe-utils" })).not.toBeInTheDocument();
  });

  it("shows the catalog's message when the resource is not there for the user", async () => {
    const { rid } = addUtils({ ownerUid: reader.uid });

    renderApp(`/external-resources/${rid}`, { signedIn: signedInUserFor(admin) });

    expect(await screen.findByRole("alert")).toHaveTextContent(`No resource ${rid}.`);
  });

  it("finds no page for an address whose id is not a number", async () => {
    renderApp("/external-resources/brainglobe-utils", { signedIn: signedInUserFor(admin) });

    expect(await screen.findByText("This page does not exist.")).toBeInTheDocument();
  });
});

describe("the external resources page", () => {
  it("lists the user's external resources, each with its commit, opening on its page", async () => {
    const { rid } = addUtils();
    addExternalResource(db, {
      name: "cellfinder",
      ownerUid: reader.uid,
      grants: [{ uid: admin.uid, privilege: "READ" }],
    });

    renderApp("/external-resources", { signedIn: signedInUserFor(admin) });

    expect(await screen.findByRole("heading", { level: 1, name: "External resources" })).toBeInTheDocument();
    const list = await screen.findByRole("list", { name: "External resources" });
    const utils = within(list).getByRole("link", { name: "brainglobe-utils" });
    expect(utils).toHaveAttribute("href", `/external-resources/${rid}`);
    expect(within(list).getAllByRole("listitem")[1]).toHaveTextContent("9f3b2c1");
    expect(within(list).getByRole("link", { name: "cellfinder" })).toBeInTheDocument();
  });

  it("says how they are added when there are none", async () => {
    renderApp("/external-resources", { signedIn: signedInUserFor(admin) });

    expect(await screen.findByText("No external resources yet")).toBeInTheDocument();
    expect(screen.getByText(/Ask the agent to use a repository on GitHub/)).toBeInTheDocument();
  });

  it("finds them by the words of their names and descriptions", async () => {
    addUtils();
    addExternalResource(db, { name: "cellfinder", description: "Finds cells in whole brains" });
    const { user } = renderApp("/external-resources", { signedIn: signedInUserFor(admin) });
    await screen.findByRole("link", { name: "cellfinder" });

    await user.type(screen.getByRole("searchbox", { name: "Search external resources" }), "cells");

    await waitFor(() => expect(screen.queryByRole("link", { name: "brainglobe-utils" })).not.toBeInTheDocument());
    expect(screen.getByRole("link", { name: "cellfinder" })).toBeInTheDocument();
  });
});
