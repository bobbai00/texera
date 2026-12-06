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

import type { Page, PlaywrightTestOptions, PlaywrightWorkerArgs } from "@playwright/test";
import { AgentChat } from "../support/apps/agent-chat.ts";
import { Backend, type Credentials, projectMember, projectOwner } from "../support/backend.ts";
import { test as base, expect, signedIn } from "../support/fixtures.ts";

/** Someone signed in both in a browser of their own and to the API. */
interface Person {
  page: Page;
  backend: Backend;
}

/** Signs someone in, in a browser of their own, working in no project at first and again afterwards. */
function person(credentials: Credentials) {
  return async (
    { browser, playwright, baseURL, viewport }: PlaywrightWorkerArgs & PlaywrightTestOptions,
    use: (person: Person) => Promise<void>
  ) => {
    const backend = await Backend.signIn(playwright.request, credentials);
    // A run that stopped early may have left them working in a project.
    await backend.workInNoProject();
    const context = await browser.newContext({ baseURL, viewport, storageState: signedIn(baseURL!, backend.token) });
    await use({ page: await context.newPage(), backend });
    await context.close();
    await backend.workInNoProject();
    await backend.dispose();
  };
}

// The project a person works in is their own setting, which every page of theirs follows: the two people here are
// this file's alone, so that no other test finds its lists narrowed to their project.
const test = base.extend<{ owner: Person; member: Person }>({
  owner: person(projectOwner),
  member: person(projectMember),
});

/** The rid at the end of the page's path, as on a project's page or in the workflow editor. */
function ridIn(page: Page): number {
  return Number(new URL(page.url()).pathname.split("/").pop());
}

/** A pattern for text that starts with these words as they are. */
function startingWith(text: string): RegExp {
  return new RegExp(`^${text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`);
}

test("user makes a project and works in it: what they make, move into it or start a chat in is in it, and a member has all of it", async ({
  owner,
  member,
}) => {
  const { page, backend } = owner;
  const name = backend.projectName("lab");
  const made = { project: 0, workflows: [] as number[], chats: [] as number[] };
  try {
    // The project is made from the top of the navigation. Its page opens, and the user works in it from now on.
    const elsewhere = await backend.createWorkflow(backend.workflowName("elsewhere"));
    made.workflows.push(elsewhere.wid);
    await page.goto("workflows");
    await page.getByRole("button", { name: "Project: All" }).click();
    await page.getByRole("menuitem", { name: "New project" }).click();
    const dialog = page.getByRole("dialog", { name: "New project" });
    await dialog.getByLabel("Name").fill(name);
    await dialog.getByLabel("Description").fill("Blood sugar screening");
    await dialog.getByRole("button", { name: "Create" }).click();
    await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
    made.project = ridIn(page);
    await expect(page.getByRole("button", { name: `Project: ${name}` })).toBeVisible();

    // A workflow made on the Workflows page goes into it, and the list has only what is in it.
    await page.goto("workflows");
    await expect(page.getByText(startingWith(`In ${name}.`))).toBeVisible();
    await expect(page.getByText(`No workflows in ${name} yet`)).toBeVisible();
    await page.getByRole("button", { name: "New workflow" }).click();
    await page.waitForURL(/\/workflows\/\d+$/);
    const workflow = ridIn(page);
    made.workflows.push(workflow);
    expect(await backend.projectOf("workflows", workflow)).toBe(made.project);
    await page.goto("workflows");
    const workflows = page.getByRole("list", { name: "Workflows" });
    await expect(workflows.getByRole("listitem")).toHaveCount(1);
    await expect(workflows.getByRole("link", { name: elsewhere.name })).toHaveCount(0);

    // A dataset of theirs that is in no project, its owner moves into it from its page, in place.
    const dataset = await backend.createDataset(backend.datasetName("glucose"));
    await page.goto(`datasets/${dataset.did}`);
    const header = page.getByText(/^Owner: /);
    await expect(header).toContainText("Project: None");
    await header.getByRole("button", { name: "Move it into another project" }).click();
    await page.getByRole("menuitemradio", { name }).click();
    await expect(header.getByRole("link", { name })).toBeVisible();
    expect(await backend.projectOf("datasets", dataset.did)).toBe(made.project);

    // The project's page has both. Its owner shares it with someone, who may view it.
    await page.goto(`projects/${made.project}`);
    await expect(page.getByText("Blood sugar screening")).toBeVisible();
    const contents = page.getByRole("list", { name: "In this project" });
    await expect(contents.getByRole("listitem")).toHaveCount(2);
    await expect(contents.getByRole("link", { name: dataset.name })).toBeVisible();
    await page.getByRole("button", { name: "Share", exact: true }).click();
    const share = page.getByRole("dialog", { name: `Share ${name}` });
    await share.getByLabel("Email").fill(projectMember.email);
    await share.getByRole("button", { name: "Share", exact: true }).click();
    await expect(share.getByRole("list", { name: "People with access" })).toContainText(projectMember.email);
    await page.keyboard.press("Escape");
    await page.reload();
    const members = page.getByRole("list", { name: "Members" });
    await expect(members.getByRole("listitem").filter({ hasText: projectMember.email })).toContainText("Can view");

    // The member has what is in it, each through the project, and its page.
    const theirs = member.page;
    await theirs.goto("workflows");
    await expect(
      theirs
        .getByRole("list", { name: "Workflows" })
        .getByRole("listitem")
        .filter({ hasText: `Shared with you through the project ${name}` })
    ).toHaveCount(1);
    await theirs.goto(`projects/${made.project}`);
    await expect(theirs.getByRole("heading", { level: 1, name })).toBeVisible();
    await expect(theirs.getByRole("list", { name: "In this project" }).getByRole("listitem")).toHaveCount(2);

    // Working in it, the member may make nothing there, as they may only view it, and nothing is made.
    await theirs.goto("workflows");
    await theirs.getByRole("button", { name: "Project: All" }).click();
    await theirs.getByRole("menuitemradio", { name }).click();
    await expect(theirs.getByRole("button", { name: `Project: ${name}` })).toBeVisible();
    await theirs.getByRole("button", { name: "New workflow" }).click();
    await expect(theirs.getByRole("alert")).toContainText(`You need edit access to project "${name}".`);
    await expect(theirs.getByRole("list", { name: "Workflows" }).getByRole("listitem")).toHaveCount(1);

    // A chat its owner starts while working in it is in it, and so is what the chat makes, as its agent makes it.
    await page.goto("");
    const chat = new AgentChat(page);
    await chat.say("Say hello in one word.");
    await expect.poll(async () => (await backend.chats()).length).toBe(1);
    const [started] = await backend.chats();
    made.chats.push(started.rid);
    expect(await backend.projectOf("conversations", started.rid)).toBe(made.project);
    const byTheChat = await backend.createWorkflow(backend.workflowName("by-the-chat"), { chat: started.rid });
    made.workflows.push(byTheChat.wid);
    expect(await backend.projectOf("workflows", byTheChat.wid)).toBe(made.project);
    await chat.answered(120_000);

    // "All" works in no project again: every list has everything. Of the workflows, the owner's own three are the
    // private ones: the others listed are everyone's public ones.
    await page.getByRole("button", { name: `Project: ${name}` }).click();
    await page.getByRole("menuitemradio", { name: "All" }).click();
    await page.goto("workflows");
    await expect(workflows.getByRole("link", { name: elsewhere.name })).toBeVisible();
    await page.getByRole("radio", { name: "Private" }).click();
    await expect(workflows.getByRole("listitem")).toHaveCount(3);
  } finally {
    // The project first: once it is gone, the member no longer has what was in it. The dataset goes with the others
    // tests made, once they are all done (global-setup.ts).
    if (made.project) await backend.deleteProject(made.project);
    for (const rid of made.chats) await backend.deleteChat(rid);
    for (const wid of made.workflows) await backend.deleteWorkflow({ wid, name: "" });
  }
});
