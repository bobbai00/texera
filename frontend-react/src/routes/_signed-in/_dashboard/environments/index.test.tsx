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
import { addBuiltinEnvironments, addEnvironment, newestOf } from "@/testing/mock-api/environment";
import { renderApp } from "@/testing/render";
import { signedInUserFor } from "@/testing/sign-in";

const openPage = async () => {
  const rendered = renderApp("/environments", { signedIn: signedInUserFor(admin) });
  await screen.findByRole("heading", { level: 1, name: "Environments" });
  return rendered;
};

describe("the environments page", () => {
  it("lists those that come with Texera, the user's own and those shared with them, with how far each is built", async () => {
    const { defaultEnvironment } = addBuiltinEnvironments(db);
    const nlp = addEnvironment(db, { name: "nlp", requirements: ["nltk==3.9.1"], status: "FAILED" });
    addEnvironment(db, { name: "theirs", ownerUid: reader.uid });
    addEnvironment(db, {
      name: "vision",
      ownerUid: reader.uid,
      grants: [{ uid: admin.uid, privilege: "READ" }],
      status: "BUILDING",
    });
    await openPage();

    const list = await screen.findByRole("list", { name: "Environments" });
    expect(within(list).getByRole("link", { name: "nlp" })).toHaveAttribute("href", `/environments/${nlp.rid}`);
    expect(within(list).getByRole("link", { name: "Default" })).toHaveAttribute(
      "href",
      `/environments/${defaultEnvironment.rid}`
    );
    expect(within(list).queryByRole("link", { name: "theirs" })).not.toBeInTheDocument();
    const items = within(list).getAllByRole("listitem");
    expect(items.map(item => within(item).getAllByRole("link")[0].textContent)).toEqual([
      "vision",
      "nlp",
      "Plotting",
      "Default",
    ]);
    expect(items[0]).toHaveTextContent("Version 1Building");
    expect(items[1]).toHaveTextContent("Version 1Failed");
    expect(items[3]).toHaveTextContent("Version 1Ready");
  });

  it("makes an environment on another with the packages it adds, and opens its page, where its builds wait", async () => {
    const { plotting } = addBuiltinEnvironments(db);
    const { user } = await openPage();

    await user.click(screen.getByRole("button", { name: "New environment" }));
    const dialog = screen.getByRole("dialog", { name: "New environment" });
    await user.type(within(dialog).getByRole("textbox", { name: "Name" }), " nlp ");
    await user.click(within(dialog).getByRole("combobox", { name: "Based on" }));
    await user.click(await screen.findByRole("option", { name: "Plotting" }));
    await user.type(within(dialog).getByRole("textbox", { name: "Packages it adds" }), "tqdm{Enter}NLTK==3.9.1{Enter}");
    await user.click(within(dialog).getByRole("button", { name: "Create" }));

    expect(await screen.findByRole("heading", { level: 1, name: "nlp" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Plotting, version 1" })).toBeInTheDocument();
    expect(screen.getByRole("listitem", { name: "CPU · x86_64" })).toHaveTextContent("Waiting");
    const made = db.environments.find(each => each.name === "nlp")!;
    expect(newestOf(made)).toMatchObject({
      vno: 1,
      base: { rid: plotting.rid, vno: 1 },
      requirements: ["nltk==3.9.1", "tqdm"],
      gpu: false,
    });
    expect(db.resources.find(each => each.id === made.rid)).toMatchObject({ ownerUid: admin.uid, isPublic: false });
  });

  it("bases a new environment on Default unless another is chosen", async () => {
    const { defaultEnvironment } = addBuiltinEnvironments(db);
    const { user } = await openPage();

    await user.click(screen.getByRole("button", { name: "New environment" }));
    const dialog = screen.getByRole("dialog", { name: "New environment" });
    await user.type(within(dialog).getByRole("textbox", { name: "Name" }), "plain");
    await user.click(within(dialog).getByRole("button", { name: "Create" }));

    expect(await screen.findByRole("heading", { level: 1, name: "plain" })).toBeInTheDocument();
    expect(screen.getByText("No packages of its own")).toBeInTheDocument();
    expect(newestOf(db.environments.find(each => each.name === "plain")!).base).toEqual({
      rid: defaultEnvironment.rid,
      vno: 1,
    });
  });

  it("asks for a name, and says why the catalog refuses one the user has given another, or a package", async () => {
    addBuiltinEnvironments(db);
    addEnvironment(db, { name: "nlp" });
    const { user } = await openPage();

    await user.click(screen.getByRole("button", { name: "New environment" }));
    const dialog = screen.getByRole("dialog", { name: "New environment" });
    await user.click(within(dialog).getByRole("button", { name: "Create" }));
    expect(within(dialog).getByText("Enter a name.")).toBeInTheDocument();

    const name = within(dialog).getByRole("textbox", { name: "Name" });
    await user.type(name, "nlp");
    await user.click(within(dialog).getByRole("button", { name: "Create" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent('You already have an environment called "nlp".');

    await user.type(name, "-2");
    await user.type(within(dialog).getByRole("textbox", { name: "Packages it adds" }), "-r requirements.txt");
    await user.click(within(dialog).getByRole("button", { name: "Create" }));
    expect(await within(dialog).findByText(/^Package "-r requirements.txt" is not valid/)).toHaveTextContent(
      "it starts with '-'"
    );
    expect(db.environments.map(each => each.name)).toEqual(["Default", "Plotting", "nlp"]);
  });
});
