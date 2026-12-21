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
import { describe, expect, it } from "vitest";
import { admin } from "@/testing/fixtures";
import { db } from "@/testing/mock-api";
import { addProject } from "@/testing/mock-api/catalog";
import { addSession, addWorkflow } from "@/testing/mock-api/workflow";
import { renderApp } from "@/testing/render";
import { signedInUserFor } from "@/testing/sign-in";

/** The names a list of resources shows, in its order. */
async function namesIn(list: string) {
  const found = await screen.findByRole("list", { name: list });
  return within(found)
    .getAllByRole("listitem")
    .map(item => within(item).getAllByRole("link")[0].textContent);
}

describe("the sessions page", () => {
  it("lists the user's sessions, and none of their workflows, which are listed apart", async () => {
    addSession(db, { name: "Who is at risk" });
    addWorkflow(db, { name: "Onset by age" });
    const { user } = renderApp("/sessions", { signedIn: signedInUserFor(admin) });

    expect(await namesIn("Sessions")).toEqual(["Who is at risk"]);
    await user.click(within(screen.getByRole("navigation", { name: "Main" })).getByRole("link", { name: "Workflows" }));
    expect(await namesIn("Workflows")).toEqual(["Onset by age"]);
  });

  it("is the first place of the user's work in the navigation", async () => {
    renderApp("/sessions", { signedIn: signedInUserFor(admin) });

    const navigation = await screen.findByRole("navigation", { name: "Main" });
    const work = within(navigation).getByRole("list", { name: "Your work" });
    expect(within(work).getAllByRole("link")[0]).toHaveTextContent("Sessions");
  });

  it("starts a session in the project the user works in, and opens it", async () => {
    const lab = addProject(db, { name: "Lab" });
    db.userConfig[admin.uid] = { working_project: String(lab.rid) };
    const { user, router } = renderApp("/sessions", { signedIn: signedInUserFor(admin) });

    await user.click(await screen.findByRole("button", { name: "New session" }));

    expect(await screen.findByRole("heading", { level: 1, name: "Untitled session" }, { timeout: 5000 })).toBeVisible();
    const made = db.resources.find(each => each.type === "session")!;
    expect(made).toMatchObject({ ownerUid: admin.uid, project: lab.rid });
    await waitFor(() => expect(router.state.location.pathname).toBe(`/sessions/${made.id}`));
    // Its draft is an empty workflow document with its own id.
    expect(db.workflows.find(each => each.wid === made.id)?.content).toBeDefined();
  });
});
