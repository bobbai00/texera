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

import { AgentChat } from "../support/apps/agent-chat.ts";
import { ExternalResourcePage } from "../support/apps/external-resource.ts";
import { WorkflowEditor } from "../support/apps/workflow-editor.ts";
import { Backend, type Derivation, type Workflow, type WorkflowContent } from "../support/backend.ts";
import { expect, signedIn, test } from "../support/fixtures.ts";

// A repository on GitHub turned into a workflow, through a real model, on the data of bin/texera-2-0/examples/
// brain-imaging. Bob names brainglobe-utils to the agent in a new chat and asks for its summary of cells by brain
// region on his spots, with the regions' volumes. The agent adds the repository as an external resource, pinned at its
// commit, which its card in the chat shows, starts a workflow, and the page moves to it. Operators it made of the
// repository's functions carry chips of where they came from: a chip opens the repository's page on that file, at
// that commit. Back in the editor, Bob asks the agent about the operator that computes the densities, from the
// canvas's menu, and the agent changes that operator, which keeps its chip, and an operator before it only when the
// change needs it, never one after it.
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

type Operator = WorkflowContent["operators"][number];

/** What an operator was made from of the repository's module, by the functions it names. */
const fromModule = (operator: Operator): Derivation[] =>
  (operator.derivedFrom ?? []).filter(each => each.name === repository && each.path === module);

/** The name an operator goes by on the canvas: the one the agent gave it. */
const nameOf = (operator: Operator) => operator.customDisplayName ?? operator.operatorType;

/** The operators of a workflow that lead to one, through its links: those whose results reach it. */
function before(id: string, content: WorkflowContent): Set<string> {
  const previous = new Map<string, string[]>();
  for (const link of content.links as { source: { operatorID: string }; target: { operatorID: string } }[]) {
    previous.set(link.target.operatorID, [...(previous.get(link.target.operatorID) ?? []), link.source.operatorID]);
  }
  const seen = new Set<string>();
  const visit = (at: string) => {
    for (const each of previous.get(at) ?? []) {
      if (!seen.has(each)) {
        seen.add(each);
        visit(each);
      }
    }
  };
  visit(id);
  return seen;
}

/**
 * Of some operators of a workflow, the one furthest along the flow: none of the others is after it. A function of the
 * repository may be built of several operators, such as a join that brings in what it reads and the step that computes
 * from it, and what it gives is the last one's.
 */
function lastOf(operators: Operator[], content: WorkflowContent): Operator | undefined {
  const next = new Map<string, string[]>();
  for (const link of content.links as { source: { operatorID: string }; target: { operatorID: string } }[]) {
    next.set(link.source.operatorID, [...(next.get(link.source.operatorID) ?? []), link.target.operatorID]);
  }
  const after = (id: string, seen = new Set<string>()): Set<string> => {
    for (const each of next.get(id) ?? []) {
      if (!seen.has(each)) {
        seen.add(each);
        after(each, seen);
      }
    }
    return seen;
  };
  const ids = new Set(operators.map(operator => operator.operatorID));
  return operators.find(operator => ![...after(operator.operatorID)].some(id => ids.has(id)));
}

test("a repository turned into a workflow: the agent adds it, operators made of its functions say so on the canvas, feedback on one changes that one and what feeds it, and the lineage page draws it all", async ({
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
    await expect(editor.canvas).toBeVisible({ timeout: 20_000 });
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

    // At least two of its operators were made of different functions of the module, and each says so above its card.
    const built = await asBob.workflowContent(workflow);
    const derived = built.operators.filter(operator => fromModule(operator).length > 0);
    const functions = new Set(derived.flatMap(operator => fromModule(operator).map(each => each.symbol)));
    expect(derived.length).toBeGreaterThanOrEqual(2);
    expect(functions.size).toBeGreaterThanOrEqual(2);
    for (const derivation of derived.flatMap(fromModule)) {
      expect(derivation.rid).toBe(utils!.rid);
      expect(derivation.revision).toBe(utils!.revision);
    }
    await editor.showAll();
    const chips = editor.madeFrom(repository);
    await expect(chips.first()).toBeVisible({ timeout: 30_000 });
    expect(await chips.count()).toBeGreaterThanOrEqual(2);
    const said = await chips.allInnerTexts();
    expect(new Set(said.map(text => text.replace(/\s+/g, " ").trim())).size).toBeGreaterThanOrEqual(2);
    for (const title of await chips.evaluateAll(links => links.map(link => link.getAttribute("title") ?? ""))) {
      if (title.startsWith(module)) expect(title).toContain(utils!.revision);
    }

    // A chip opens the repository's page on the file, at the commit Texera refers to it at, scrolled to the function.
    const densities = lastOf(
      derived.filter(operator => fromModule(operator).some(each => each.symbol === "calculate_densities")),
      built
    );
    expect(densities, "an operator made of calculate_densities").toBeDefined();
    const densitiesChip = chips.filter({ hasText: "calculate_densities" }).first();
    await densitiesChip.click();
    await expect(page).toHaveURL(
      new RegExp(`/external-resources/${utils!.rid}\\?file=${encodeURIComponent(module)}&symbol=calculate_densities$`)
    );
    await expect(resourcePage.code("analysis.py")).toContainText("def calculate_densities", { timeout: 30_000 });
    await expect(resourcePage.commit(utils!.revision)).toHaveText(utils!.revision.slice(0, 7));

    // Back in the editor, he asks the agent about that operator, from the canvas's menu on it, which puts it with his
    // next message.
    await page.goBack();
    await expect(editor.canvas).toBeVisible({ timeout: 20_000 });
    const name = nameOf(densities!);
    await editor.askAgentAbout(name);
    await expect(chat.about(name)).toBeVisible();
    await expect(chat.box).toBeFocused();
    await chat.say(FEEDBACK);
    await expect(chat.messages.last().getByRole("button", { name: `About: ${name}` })).toBeVisible();
    await chat.answered();
    await chat.answerQuestion(/unit/i);

    // That operator's settings changed, its code or its formulas, whichever it has, and it still says what it was made
    // from, on the canvas too.
    const after = await asBob.workflowContent(workflow);
    const now = after.operators.find(operator => operator.operatorID === densities!.operatorID);
    expect(now, "the operator that was asked about is still there").toBeDefined();
    expect(now!.operatorProperties, `${name} changed`).not.toEqual(densities!.operatorProperties);
    expect(fromModule(now!)).toEqual(fromModule(densities!));
    // Any other operator that changed feeds that one, and changed only to give it what it needs: nothing after it, or
    // off the way to it, changed.
    const feeding = before(densities!.operatorID, after);
    for (const was of built.operators.filter(operator => operator.operatorID !== densities!.operatorID)) {
      const is = after.operators.find(operator => operator.operatorID === was.operatorID);
      if (JSON.stringify(is?.operatorProperties) === JSON.stringify(was.operatorProperties)) continue;
      expect(
        feeding.has(was.operatorID),
        `${nameOf(was)}, which does not feed ${name}, changed: ${JSON.stringify(was.operatorProperties)} -> ${JSON.stringify(is?.operatorProperties)}`
      ).toBe(true);
    }
    // The canvas draws a chip for each function an operator was made from: as many of calculate_densities as the
    // workflow has, the asked operator's among them. A join that brings in what the function reads may have one too.
    const madeOfDensities = after.operators.flatMap(fromModule).filter(each => each.symbol === "calculate_densities");
    await editor.showAll();
    await expect(editor.madeFrom(repository).filter({ hasText: "calculate_densities" })).toHaveCount(
      madeOfDensities.length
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
