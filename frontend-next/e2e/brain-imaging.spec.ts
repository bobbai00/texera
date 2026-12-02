import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, type Page, test } from "@playwright/test";
import { browserOf, emptied, shot, together, turnEnds } from "./demo";
import { api, ask, cleanups, conversationOf, say, signIn, tidyUp } from "./support";

// The demo in the README of bin/texera-2-0/examples/brain-imaging, whole, through the real model and
// in two browsers. Bob lands on his lab's chat and asks which models and data are related to brain
// imaging; he picks the spots and the model from the agent's cards and asks how many neurons there
// are and where, and the agent builds the workflow that counts them, on the Public unit. He shares
// the chat with Alice, who finds it with his messages and cards, and asks for a bar chart: he sees
// her words and that the agent answers her. She opens the chart on the workflow's canvas, and
// they work on the canvas together: each sees the other's pointer, and what she adds appears on his.

test.afterEach(tidyUp);

const REPO = fileURLToPath(new URL("../../", import.meta.url));
const EXAMPLE = `${REPO}bin/texera-2-0/examples/brain-imaging`;
const DATA = process.env.TEXERA_BRAIN_DATA ?? join(homedir(), "texera-prototype-brain-imaging");

const RELATED = "Which models and data are related to brain imaging?";
const COUNT = "Use this model to find the real neurons among these spots. How many are there, and which brain region has the most?";
const CHART = "Show the ten regions with the most neurons as a bar chart.";
// Bob works in the browser the scenario starts with, Alice in the second.
const PEOPLE = { first: "Bob Builder", second: "Alice Liddell" };

/** What load.py made: a lab of the test's own, Bob's, with Alice on its team. Bob works in it. */
function lab(): string {
  const gw = process.env.TEXERA_BASE_URL ?? "http://localhost:8088";
  const name = `Brain imaging lab ${Date.now()}`;
  const out = execFileSync("python3", [`${EXAMPLE}/load.py`, "--data", DATA, "--gw", gw, "--project", name], { encoding: "utf8", timeout: 300_000 });
  return (out.trim().split("\n").at(-1) as string).split("/").at(-1) as string;
}

type Operator = { operatorID: string; operatorType: string };
type Execution = { status: { phase: string; operators?: Record<string, { rowsOut?: number }> } };

test("the brain-imaging demo: the data and model related to brain imaging, neurons counted with the two picked from their cards, and the chat shared with a colleague who asks for a chart and edits with him", async ({ page, browser, request }) => {
  test.skip(!!process.env.TEXERA_E2E_SKIP_MODEL, "needs the real model");
  test.skip(!existsSync(join(DATA, "datasets", "mouse-brain-spots")), `run prepare.py first: no ${DATA}`);
  test.setTimeout(2_400_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const bob = await api(request, "bob");
  const alice = await api(request, "alice");
  // load.py makes Bob work in the new lab: where he worked comes back after, as it was.
  const before = ((await bob("GET", "/me")) as { preferences: Record<string, unknown> }).preferences;
  cleanups.push(async () => {
    await bob("PUT", "/me/preferences", before);
  });
  const project = lab();
  cleanups.push(() => emptied(bob, project));

  // Bob lands on the lab's chat: its cards roll through the lab's datasets and its model.
  await signIn(page, "bob");
  await page.goto("/");
  await expect(page.locator("[data-project-deck] [data-deck-card]").first()).toBeVisible();
  await expect(page.locator("[data-project-deck]")).toContainText("Neuron-finder");
  await shot(page, "brain-1-landing");

  // He asks what is related to brain imaging: the two datasets and the model come back as cards.
  await ask(page, RELATED);
  const chat = conversationOf(page);
  await turnEnds(page);
  const card = (kind: string, name: string) => page.locator(`[data-part="resources"] [data-resource-card="${kind}"]`).filter({ hasText: name }).last();
  await expect(card("dataset", "Mouse-brain-spots")).toBeVisible();
  await expect(card("dataset", "Checked-spots")).toBeVisible();
  await expect(card("model", "Neuron-finder")).toBeVisible();
  await expect(page.locator('[data-message-role="assistant"]').last()).not.toContainText("texera://");
  await shot(page, "brain-2-related");

  // He picks the spots and the model, and asks how many neurons there are and where.
  await card("dataset", "Mouse-brain-spots").locator("[data-card-pick]").click();
  await card("model", "Neuron-finder").locator("[data-card-pick]").click();
  await expect(page.locator("[data-composer-pick]")).toHaveCount(2);
  await shot(page, "brain-3-picked");
  await say(page, COUNT);
  await expect(page.locator("[data-composer-pick]")).toHaveCount(0);
  await turnEnds(page);

  // Where the model's first run goes is his to say: the Public unit, ready now.
  const where = page.locator('[data-part="ask"]').last();
  await expect(where).toBeVisible();
  await shot(page, "brain-4-where-it-runs");
  await where.locator("[data-ask-option]").filter({ hasText: "Public unit" }).first().click();
  await turnEnds(page);

  // The answer: 5,909 of the 21,715 spots are neurons, and CA3 has the most of them, 3,075.
  const answer = page.locator('[data-message-role="assistant"]').last();
  await expect(answer).toContainText(/5,?909/);
  await expect(answer).toContainText(/CA3[^.]*3,?075|3,?075[^.]*CA3/);
  // Beside the chat, the graph: the spots and the model, the workflow, its results.
  const graph = page.locator("[data-resource-graph]");
  await expect(graph).toBeVisible({ timeout: 60_000 });
  await expect(graph).toContainText("Mouse-brain-spots");
  await expect(graph).toContainText("Neuron-finder");
  await shot(page, "brain-5-the-answer");
  type Made = { resource: { kind: string; metadata: { rid: string; name: string } }; made: boolean };
  const made = (await bob("GET", `/conversations/${chat}/resources`)) as Made[];
  const workflow = made.find(m => m.made && m.resource.kind === "workflow")?.resource.metadata.rid as string;
  expect(workflow, "the workflow the chat made").toBeDefined();
  const operators = async () => ((await bob("GET", `/workflows/${workflow}`)) as { spec: { operators: Operator[] } }).spec.operators;
  const predict = (await operators()).find(o => o.operatorType === "predict") as Operator;
  expect(predict, "the model runs in the workflow").toBeDefined();
  const executions = async () => ((await bob("GET", `/workflows/${workflow}/executions?limit=10`)) as { items: Execution[] }).items;
  const done = (await executions()).find(e => e.status.phase === "completed") as Execution;
  expect(done.status.operators?.[predict.operatorID]?.rowsOut, "the spots it scored").toBe(21_715);

  // He shares the chat with Alice, who may edit.
  const header = page.locator("[data-chat-header]");
  const chatName = ((await bob("GET", `/resources/${chat}`)) as { metadata: { name: string } }).metadata.name;
  await header.locator("[data-share]").click();
  const dialog = page.locator("[data-share-dialog]");
  await dialog.getByLabel("Principal").fill("alice");
  await dialog.locator(`[data-principal="${PEOPLE.second}"]`).click();
  await dialog.getByLabel("Relation").selectOption("editor");
  await dialog.locator("[data-grant-button]").click();
  await expect(dialog.locator("[data-grants] [data-grant]").filter({ hasText: PEOPLE.second })).toHaveAttribute("data-grant", "editor");
  await shot(page, "brain-6-shared");
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);

  // Alice finds it under Shared with me: his messages, under his name, and the cards.
  const alices = await browserOf(browser, "alice");
  await alices.goto("/shared");
  await alices.locator("[data-shared-with-me] [data-resource-row]").filter({ hasText: chatName }).getByRole("button", { name: chatName }).click();
  await expect(alices).toHaveURL(new RegExp(chat));
  await expect(alices.locator('[data-message-role="user"]')).toHaveCount(await page.locator('[data-message-role="user"]').count(), { timeout: 30_000 });
  await expect(alices.locator('[data-part="resources"] [data-resource-card="model"]').filter({ hasText: "Neuron-finder" }).first()).toBeVisible();
  await shot(alices, "brain-7-alice-finds-it");

  // She asks for a chart. He sees her words under her name, and that the agent answers her.
  const alicePid = ((await alice("GET", "/me")) as { principal: { pid: string } }).principal.pid;
  const said = (on: Page, text: string) => on.locator('[data-message-role="user"]').filter({ hasText: text });
  await say(alices, CHART);
  await expect(said(page, CHART)).toBeVisible({ timeout: 20_000 });
  await expect(said(page, CHART).locator(`[data-message-author="${alicePid}"]`)).toBeVisible();
  await expect(page.locator(`[data-turn-of="${alicePid}"]`)).toBeVisible({ timeout: 20_000 });
  await turnEnds(alices);
  await expect(page.locator(`[data-turn-of="${alicePid}"]`)).toHaveCount(0, { timeout: 30_000 });
  const lastAnswer = (on: Page) => on.locator('[data-message-role="assistant"]').last();
  const answered = ((await lastAnswer(alices).textContent()) ?? "").replace(/\s+/g, " ").trim();
  expect(answered.length).toBeGreaterThan(20);
  await expect(lastAnswer(page)).toContainText(answered.slice(-60), { timeout: 30_000 });
  await shot(page, "brain-8-both-see-the-answer");

  // The chart is in the workflow and was executed: on her canvas, its result opens as a chart.
  const chart = (await operators()).find(o => o.operatorType === "BarChart") as Operator;
  expect(chart, "a bar chart in the workflow").toBeDefined();
  await expect.poll(async () => (await executions())[0]?.status.phase, { timeout: 120_000 }).toBe("completed");
  await alices.goto(`/workflows/${workflow}`);
  const chip = alices.locator(`[data-result-chip="${chart.operatorID}:output-0"]`);
  await expect(chip).toBeVisible({ timeout: 30_000 });
  await chip.click();
  await expect(alices.locator("[data-results]")).toHaveAttribute("data-result-open", `${chart.operatorID}:output-0`);
  await expect(alices.locator("[data-port-chart]")).toBeVisible({ timeout: 30_000 });
  // The chart is the operator's own page in a sandboxed frame: Plotly, loaded from its CDN, draws its bars.
  const bars = alices.frameLocator('[data-port-chart] iframe[title="Visualization"]').locator(".main-svg .bars path");
  await expect(bars.first()).toBeVisible({ timeout: 60_000 });
  expect(await bars.count(), "a bar for each of the ten regions").toBe(10);
  await shot(alices, "brain-9-the-chart");

  // They work on the workflow together: each sees the other, and what she adds appears on his canvas.
  await together(page, alices, bob, workflow, "brain-10", PEOPLE);
});
