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
import type { NamedVersion } from "@/components/resource/api";
import type { Reader } from "@/lib/sign-in";
import { admin, reader } from "@/testing/fixtures";
import { db } from "@/testing/mock-api";
import { addDataset } from "@/testing/mock-api/dataset";
import { addModel } from "@/testing/mock-api/model";
import { renderWithProviders } from "@/testing/render";
import { server } from "@/testing/server";
import { signedInUserFor } from "@/testing/sign-in";
import { spokenText } from "@/testing/text";
import { ResourcePopover, type VersionIds } from "./resource-popover";

/** A file of version 1 of reader's dataset "penguins", as the catalog names it. */
const penguins: NamedVersion = {
  kind: "dataset",
  owner: reader.email,
  name: "penguins",
  version: "v1",
  file: "islands/biscoe.csv",
};
/** Version 3 of the admin's model "resnet", as the catalog names it. */
const resnet: NamedVersion = { kind: "model", owner: admin.email, name: "resnet", version: "v3" };

/** Reader's dataset "penguins", public, with a description and two versions. */
function addPenguins() {
  return addDataset(db, {
    name: "penguins",
    description: "Palmer Archipelago penguins",
    ownerUid: reader.uid,
    isPublic: true,
    versions: [
      { name: "v1", files: { "islands/biscoe.csv": "" } },
      { name: "v2", files: { "islands/biscoe.csv": "" } },
    ],
  });
}

/**
 * What a version says once what draws it is clicked, here a button that names it, as the admin, who is signed in, opens
 * it, unless a guest does.
 */
function renderPopover(version: VersionIds, named: NamedVersion, reader: Reader = "user") {
  return renderWithProviders(
    <ResourcePopover
      version={version}
      named={named}
      reader={reader}>
      <button type="button">{`${named.name} ${named.version}`}</button>
    </ResourcePopover>,
    { signedIn: reader === "user" ? signedInUserFor(admin) : undefined }
  );
}

/** What the opened version says, each by its name, as a screen reader reads it: [name, value]. */
const termsOf = (details: HTMLElement) =>
  within(details)
    .queryAllByRole("term")
    .map(term => [term.textContent, spokenText(term.nextElementSibling!)]);

/** The value of what the opened version says by this name. */
const valueOf = (details: HTMLElement, name: string) => within(details).getByText(name).nextElementSibling!;

/** Opens a version by its name and its version's, and returns what it opens. */
async function open(user: ReturnType<typeof renderPopover>["user"], name: string) {
  await user.click(screen.getByRole("button", { name }));
  return screen.findByRole("dialog", { name: name.split(" ")[0] });
}

/** Holds the backend's answer for the resource back until `answer` is called, so that a test sees what is shown meanwhile. */
function holdTheResource() {
  let answer = () => {};
  const answered = new Promise<void>(resolve => (answer = resolve));
  // Once answered, the fake backend answers as ever.
  server.use(http.get("/api/dataset/:did", async () => void (await answered)));
  return answer;
}

describe("ResourcePopover", () => {
  it("asks nothing until it is opened", () => {
    const asked: Request[] = [];
    server.use(http.get("/api/dataset/*", ({ request }) => void asked.push(request)));
    const { did } = addPenguins();

    renderPopover({ rid: did, vno: 1 }, penguins);

    expect(screen.getByRole("button", { name: "penguins v1" })).toBeInTheDocument();
    expect(asked).toEqual([]);
  });

  it("opens what the catalog names and what the backend says of a dataset, with a link to the file in its version", async () => {
    const { did, versions } = addPenguins();
    const { user } = renderPopover({ rid: did, vno: 1 }, penguins);

    const details = await open(user, "penguins v1");

    expect(details).toHaveTextContent("Dataset · v1");
    expect(termsOf(details)).toEqual([
      ["File", "islands/biscoe.csv"],
      ["Owner", "reader@example.com"],
    ]);
    expect(await within(details).findByText("Palmer Archipelago penguins")).toBeInTheDocument();
    expect(await within(details).findByRole("link", { name: "Open" })).toHaveAttribute(
      "href",
      `/datasets/${did}?version=${versions[0].dvid}&file=islands%2Fbiscoe.csv`
    );
  });

  it("says it is looking while the backend is asked", async () => {
    const { did } = addPenguins();
    const answer = holdTheResource();
    const { user } = renderPopover({ rid: did, vno: 1 }, penguins);

    const details = await open(user, "penguins v1");

    expect(within(details).getByText("Looking it up…")).toBeInTheDocument();
    answer();
    await within(details).findByRole("link", { name: "Open" });
    expect(within(details).queryByText("Looking it up…")).not.toBeInTheDocument();
  });

  it("says how the lookup ends where it said it was looking, which a screen reader reads out once it changes", async () => {
    const { did, versions } = addPenguins();
    const answer = holdTheResource();
    const { user } = renderPopover({ rid: did, vno: 1 }, penguins);

    const details = await open(user, "penguins v1");

    const status = within(details).getByRole("status");
    expect(status).toHaveTextContent("Looking it up…");
    answer();
    // Once, with all of it: the dataset is found, and its version, which is opened there.
    expect(await within(status).findByRole("link", { name: "Open" })).toHaveAttribute(
      "href",
      `/datasets/${did}?version=${versions[0].dvid}&file=islands%2Fbiscoe.csv`
    );
    expect(status).toHaveTextContent("Palmer Archipelago penguins");
    expect(status).not.toHaveTextContent("Looking it up…");
    expect(within(details).getByRole("status")).toBe(status);
  });

  it("draws the owner as a person, by their initials beside their email", async () => {
    const { did } = addPenguins();
    const { user } = renderPopover({ rid: did, vno: 1 }, penguins);

    const details = await open(user, "penguins v1");

    const owner = valueOf(details, "Owner");
    expect(spokenText(owner)).toBe("reader@example.com");
    expect(owner.querySelector("[data-slot=avatar]")).toHaveTextContent("R");
  });

  it("spells out what the catalog names it whole, wrapping what is long rather than cutting it short", async () => {
    const { did } = addPenguins();
    const long = {
      ...penguins,
      name: "palmer-archipelago-penguins-by-island-and-year",
      file: "islands/biscoe/2023/measurements-of-every-adult-penguin.csv",
    };
    const { user } = renderPopover({ rid: did, vno: 1 }, long);

    const details = await open(user, `${long.name} v1`);

    // jsdom lays nothing out: what it tells is that the values may take more than a line.
    for (const value of [valueOf(details, "File"), valueOf(details, "Owner"), within(details).getByText(long.name)]) {
      expect(value).toHaveClass("wrap-anywhere");
      expect(value).not.toHaveClass("truncate");
    }
  });

  it("opens what a model was made with and how it is saved, with a link to its page at the version", async () => {
    const { mid, versions } = addModel(db, {
      name: "resnet",
      framework: "PyTorch",
      format: "safetensors",
      versions: [{ name: "v1" }, { name: "v2" }, { name: "v3" }],
    });
    const { user } = renderPopover({ rid: mid, vno: 3 }, resnet);

    const details = await open(user, "resnet v3");

    expect(details).toHaveTextContent("Model · v3");
    expect(await within(details).findByRole("link", { name: "Open" })).toHaveAttribute(
      "href",
      `/models/${mid}?version=${versions[2].mvid}`
    );
    // A model's version is read as a whole: it names no file.
    expect(termsOf(details)).toEqual([
      ["Owner", "texera"],
      ["Framework", "PyTorch"],
      ["Format", "safetensors"],
    ]);
  });

  it("finds a public one as anyone may read it, for a guest, and says when there is none", async () => {
    const { did, versions } = addPenguins();
    const { user } = renderPopover({ rid: did, vno: 1 }, penguins, "guest");

    const details = await open(user, "penguins v1");

    expect(await within(details).findByText("Palmer Archipelago penguins")).toBeInTheDocument();
    expect(await within(details).findByRole("link", { name: "Open" })).toHaveAttribute(
      "href",
      `/datasets/${did}?version=${versions[0].dvid}&file=islands%2Fbiscoe.csv`
    );
  });

  it("says it found nothing anyone may read, and offers nothing to open", async () => {
    const { user } = renderPopover({ rid: 999, vno: 1 }, penguins, "guest");

    const details = await open(user, "penguins v1");

    const status = within(details).getByRole("status");
    await waitFor(() => expect(status).toHaveTextContent("Not found, or you cannot read it."));
    expect(termsOf(details)).toContainEqual(["Owner", "reader@example.com"]);
    expect(within(details).queryByRole("link")).not.toBeInTheDocument();
  });

  it("opens the dataset's page where it has the version no more, and says so", async () => {
    const { did } = addPenguins();
    const { user } = renderPopover({ rid: did, vno: 9 }, { ...penguins, version: "v9" });

    const details = await open(user, "penguins v9");

    const status = within(details).getByRole("status");
    await waitFor(() => expect(status).toHaveTextContent("It has no version 9 any more."));
    expect(within(status).getByRole("link", { name: "Open" })).toHaveAttribute("href", `/datasets/${did}`);
  });

  it.each([
    ["the dataset cannot be read", "/api/dataset/:did", "The catalog is down"],
    ["the versions cannot be listed", "/api/dataset/:did/version/list", "The file space is not mounted"],
  ])("says why when %s", async (_, path, message) => {
    const { did } = addPenguins();
    server.use(http.get(path, () => HttpResponse.json({ code: 500, message }, { status: 500 })));
    const { user } = renderPopover({ rid: did, vno: 1 }, penguins);

    const details = await open(user, "penguins v1");

    expect(await within(details).findByRole("alert")).toHaveTextContent(message);
    expect(within(details).queryByRole("link")).not.toBeInTheDocument();
  });

  it("says why when the backend sends an answer that cannot be read", async () => {
    const { did } = addPenguins();
    server.use(http.get("/api/dataset/:did", () => HttpResponse.text("{")));
    const { user } = renderPopover({ rid: did, vno: 1 }, penguins);

    const details = await open(user, "penguins v1");

    expect(await within(details).findByRole("alert")).toHaveTextContent("could not be read");
  });

  it("closes with Escape, and gives the keyboard back to what opened it", async () => {
    const { did } = addPenguins();
    const { user } = renderPopover({ rid: did, vno: 1 }, penguins);
    await open(user, "penguins v1");

    await user.keyboard("{Escape}");

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "penguins v1" })).toHaveFocus();
  });
});
