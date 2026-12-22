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

import type { OperationNode, Read, WorkflowContent } from "../../src/lib/contract/gen/types.gen.ts";
import { AgentChat } from "../support/apps/agent-chat.ts";
import { ExternalResourcePage } from "../support/apps/external-resource.ts";
import { WorkflowEditor } from "../support/apps/workflow-editor.ts";
import { Backend, type Workflow } from "../support/backend.ts";
import { expect, signedIn, test } from "../support/fixtures.ts";

// A repository on GitHub turned into a workflow, through a real model, on the data of bin/texera-2-0/examples/
// brain-imaging. Bob names brainglobe-utils to the agent in a new chat and asks for its summary of cells by brain
// region on his spots, with the regions' volumes. The agent adds the repository as an external resource, pinned at its
// commit, which its card in the chat shows, starts a workflow, and the page moves to it. The repository is on the
// canvas at that commit, and each operation made of one of its functions reads the function from it: the operation's
// card names the file and the function, and opens the repository's page on that file, at that commit. Back in the
// editor, Bob asks the agent about the operation that computes the densities, from the canvas's menu, and the agent
// changes that operation, which still reads its function, and an operation before it only when the change needs it,
// never one after it.
//
// It needs the lab's demo, which examples/brain-imaging/load.py loads as bob, with the regions' volumes in
// Brain-regions, a model to ask, ANTHROPIC_API_KEY, where the stack starts and where the tests run, and GitHub, which
// the catalog reads the repository from.

test.skip(
  !process.env.ANTHROPIC_API_KEY,
  "The agent needs a model: start the stack, and the tests, with ANTHROPIC_API_KEY"
);
// The agent reads the repository's code, calls its model many times, and executes the workflow as it builds it.
test.setTimeout(2_400_000);

// On a deployment others can reach, he has a password of its own (bin/texera-2-0/aws/deploy.sh demo).
const bob = { username: "bob", password: process.env.TEXERA_BOB_PASSWORD ?? "bob-password" };
const spots = "Mouse-brain-spots";
const regions = "Brain-regions";
const repository = "brainglobe-utils";
const module = "brainglobe_utils/brainmapper/analysis.py";

const REQUEST =
  "Turn https://github.com/brainglobe/brainglobe-utils into a workflow: use its summary of cells by brain region on " +
  "Mouse-brain-spots, with the region volumes in Brain-regions.";
const FEEDBACK = "Also give each side's density, taking half of the region's volume for each side.";

/** The reads of a workflow from the repository, an external resource on it: each into the code of an operation. */
const fromRepository = (content: WorkflowContent): Read[] =>
  content.reads.filter(read =>
    content.externalResources.some(each => each.id === read.resource && each.name === repository)
  );

/** What an operation read of the repository's module: the functions its code was made of. */
const fromModule = (content: WorkflowContent, operation: OperationNode): Read[] =>
  fromRepository(content).filter(read => read.operation === operation.id && read.file === module);

/** What an operation's code was made of, whatever the reads that say so are called. */
const madeOf = (content: WorkflowContent, operation: OperationNode) =>
  fromModule(content, operation).map(({ resource, file, symbol }) => ({ resource, file, symbol }));

/** The name an operation goes by on the canvas: the one the agent gave it. */
const nameOf = (operation: OperationNode) => operation.name ?? operation.operatorType;

/** The steps of a workflow's flow: from an operation to one that reads its result. */
const steps = (content: WorkflowContent): [string, string][] =>
  content.reads.flatMap(read => {
    const result = content.results.find(each => each.id === read.resource);
    return result ? [[result.operation, read.operation] as [string, string]] : [];
  });

/** Every operation reached from one, a step at a time, where `next` says where each step from an operation leads. */
function reached(id: string, next: [string, string][]): Set<string> {
  const seen = new Set<string>();
  const visit = (at: string) => {
    for (const [, to] of next.filter(([from]) => from === at)) {
      if (!seen.has(to)) {
        seen.add(to);
        visit(to);
      }
    }
  };
  visit(id);
  return seen;
}

/** The operations of a workflow that lead to one: those whose results reach it. */
const before = (id: string, content: WorkflowContent): Set<string> =>
  reached(
    id,
    steps(content).map(([from, to]) => [to, from])
  );

/**
 * Of some operations of a workflow, the one furthest along the flow: none of the others is after it. A function of the
 * repository may be built of several operations, such as a join that brings in what it reads and the step that
 * computes from it, and what it gives is the last one's.
 */
function lastOf(operations: OperationNode[], content: WorkflowContent): OperationNode | undefined {
  const ids = new Set(operations.map(operation => operation.id));
  return operations.find(operation => ![...reached(operation.id, steps(content))].some(id => ids.has(id)));
}

test("a repository turned into a workflow: the agent adds it, operations made of its functions read them from it on the canvas, feedback on one changes that one and what feeds it, and the lineage page draws it all", async ({
  browser,
  playwright,
  baseURL,
}) => {
  const lab = await Backend.signIn(playwright.request, bob).catch(() => undefined);
  test.skip(!lab, "The demo's people are not there: run bin/texera-2-0/examples/brain-imaging/load.py first");
  test.skip(
    !(await lab!.has("dataset", spots)) || !(await lab!.has("dataset", regions)),
    "The demo is not loaded: run bin/texera-2-0/examples/brain-imaging/load.py first"
  );
  const asBob = lab!;
  await asBob.ensureComputingUnit({ unlessAny: true });
  await asBob.ensureWarehouse();
  // Whatever external resources he had before are his to keep: the test deletes the one it made.
  const hadBefore = new Set((await asBob.externalResources()).map(each => each.rid));

  const context = await browser.newContext({
    baseURL,
    viewport: { width: 1600, height: 1000 },
    storageState: signedIn(baseURL!, asBob.token),
  });
  const page = await context.newPage();
  const [chat, editor, resourcePage] = [new AgentChat(page), new WorkflowEditor(page), new ExternalResourcePage(page)];
  let workflow: Workflow | undefined;
  let chatId: number | undefined;
  try {
    // A new chat, which his first message starts.
    await page.goto("./");
    await expect(chat.panel).toBeVisible();
    await chat.say(REQUEST);
    await expect(page).toHaveURL(/[?&]chat=\d+/, { timeout: 60_000 });
    chatId = Number(new URL(page.url()).searchParams.get("chat"));

    // The agent adds the repository, starts the workflow, and the page moves to it, the chat with it on the right of the
    // canvas. Its answer gives the repository as a card, which links to the repository's page.
    await expect(page).toHaveURL(/\/workflows\/\d+\?chat=/, { timeout: 600_000 });
    await expect(editor.canvas).toBeVisible();
    workflow = await asBob.workflow(Number(/workflows\/(\d+)/.exec(page.url())![1]));
    await chat.answered();
    await chat.answerQuestion(/unit/i);
    const added = (await asBob.externalResources()).find(each => each.name === repository && !hadBefore.has(each.rid));
    const utils = added ?? (await asBob.externalResources()).find(each => each.name === repository);
    expect(utils).toBeDefined();
    await expect(chat.card("External resource", repository)).toBeVisible();
    await expect(chat.card("External resource", repository).getByRole("link", { name: repository })).toHaveAttribute(
      "href",
      new RegExp(`/external-resources/${utils!.rid}$`)
    );

    // At least two of its operations were made of different functions of the module: each reads its function from the
    // repository, which is on the workflow at the commit Texera refers to it at.
    const built = await asBob.workflowContent(workflow);
    const derived = built.operations.filter(operation => fromModule(built, operation).length > 0);
    const functions = new Set(derived.flatMap(operation => fromModule(built, operation).map(read => read.symbol)));
    expect(derived.length).toBeGreaterThanOrEqual(2);
    expect(functions.size).toBeGreaterThanOrEqual(2);
    for (const read of fromRepository(built)) {
      const node = built.externalResources.find(each => each.id === read.resource);
      expect([node?.rid, node?.revision]).toEqual([utils!.rid, utils!.revision]);
    }
    // The canvas draws the repository at that commit, and a line from it to each operation that reads it.
    await editor.showAll();
    await expect(editor.canvas.getByTitle(`${repository}, at commit ${utils!.revision}`)).toBeVisible();
    const repositoryLines = editor.canvas.getByLabel(new RegExp(` reads ${repository}$`));
    await expect(repositoryLines).toHaveCount(fromRepository(built).length);

    // The card of the operation made of calculate_densities names the file and the function it read, which open the
    // repository's page on the file, at the commit Texera refers to it at, scrolled to the function.
    const densities = lastOf(
      derived.filter(operation => fromModule(built, operation).some(read => read.symbol === "calculate_densities")),
      built
    );
    expect(densities, "an operation made of calculate_densities").toBeDefined();
    const name = nameOf(densities!);
    const densitiesFile = (await editor.openCard(name))
      .getByRole("region", { name: "Reads" })
      .getByRole("link", { name: "analysis.py · calculate_densities" });
    await expect(densitiesFile).toHaveAttribute("title", module);
    await densitiesFile.click();
    await expect(page).toHaveURL(
      new RegExp(`/external-resources/${utils!.rid}\\?file=${encodeURIComponent(module)}&symbol=calculate_densities$`)
    );
    await expect(resourcePage.code("analysis.py")).toContainText("def calculate_densities", { timeout: 30_000 });
    await expect(resourcePage.commit(utils!.revision)).toHaveText(utils!.revision.slice(0, 7));

    // Back in the editor, he asks the agent about that operation, from the canvas's menu on it, which puts it with his
    // next message.
    await page.goBack();
    await expect(editor.canvas).toBeVisible();
    await editor.askAgentAbout(name);
    await expect(chat.about(name)).toBeVisible();
    await expect(chat.box).toBeFocused();
    await chat.say(FEEDBACK);
    await expect(chat.messages.last().getByRole("button", { name: `About: ${name}` })).toBeVisible();
    await chat.answered();
    await chat.answerQuestion(/unit/i);

    // That operation's settings changed, its code or its formulas, whichever it has, and it still reads the functions it
    // was made of.
    const after = await asBob.workflowContent(workflow);
    const now = after.operations.find(operation => operation.id === densities!.id);
    expect(now, "the operation that was asked about is still there").toBeDefined();
    expect(now!.settings, `${name} changed`).not.toEqual(densities!.settings);
    expect(madeOf(after, now!)).toEqual(madeOf(built, densities!));
    // Any other operation that changed feeds that one, and changed only to give it what it needs: nothing after it, or
    // off the way to it, changed.
    const feeding = before(densities!.id, after);
    for (const was of built.operations.filter(operation => operation.id !== densities!.id)) {
      const is = after.operations.find(operation => operation.id === was.id);
      if (JSON.stringify(is?.settings) === JSON.stringify(was.settings)) continue;
      expect(
        feeding.has(was.id),
        `${nameOf(was)}, which does not feed ${name}, changed: ${JSON.stringify(was.settings)} -> ${JSON.stringify(is?.settings)}`
      ).toBe(true);
    }
    // The canvas still draws a line from the repository to each operation that reads it, the asked one among them.
    await editor.showAll();
    await expect(repositoryLines).toHaveCount(fromRepository(after).length);
    await expect(editor.canvas.getByLabel(`${name} reads ${repository}`, { exact: true })).toHaveCount(
      fromRepository(after).filter(read => read.operation === now!.id).length
    );

    // The workflow's lineage, from the editor's toolbar: the repository it was made from, with the functions, the data
    // it read, and its executions, each with what it kept.
    await page.getByRole("toolbar", { name: "Workflow" }).getByRole("link", { name: "Lineage" }).click();
    await expect(page).toHaveURL(new RegExp(`/workflows/${workflow.wid}/lineage$`));
    const graph = page.getByRole("figure", { name: "Lineage graph" });
    const code = graph.getByLabel(`Repository ${repository}`, { exact: true });
    await expect(code).toBeVisible({ timeout: 30_000 });
    await expect(code.getByRole("link", { name: /calculate_densities$/ })).toBeVisible();
    await expect(graph.getByLabel(`Dataset ${spots}`, { exact: true })).toBeVisible();
    await expect(graph.getByLabel(/^Execution .*: Completed, version \d+$/).first()).toBeVisible();
    await expect(graph.locator("[data-lineage-arrow=madeFrom]").first()).toBeAttached();
    // From the dataset's side, the same workflow read it: its box, by the link to its page, as another workflow may have
    // its name. Of what the workflow came from, only the dataset is there.
    await graph.getByLabel(`Dataset ${spots}`, { exact: true }).getByRole("link", { name: spots }).click();
    await page.getByRole("link", { name: "Lineage" }).click();
    const ofSpots = page.getByRole("figure", { name: "Lineage graph" });
    await expect(ofSpots.locator(`[data-lineage-box] a[href$="/workflows/${workflow.wid}"]`).first()).toBeVisible({
      timeout: 30_000,
    });
    await expect(ofSpots.getByLabel(/^(Dataset|Model|Repository) /)).toHaveCount(1);
  } finally {
    await context.close();
    // The chat he started, the workflow it made, and the external resource it added, and nothing else of his.
    if (workflow) {
      await asBob.deleteChats(workflow);
      await asBob.deleteWorkflow(workflow);
    }
    if (chatId !== undefined) await asBob.deleteChat(chatId);
    for (const { rid } of await asBob.externalResources()) {
      if (!hadBefore.has(rid)) await asBob.deleteExternalResource(rid);
    }
    await asBob.dispose();
  }
});
