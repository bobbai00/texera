// What the demos' scenarios share (bin/texera-2-0/examples): a second person's own browser, a
// project emptied after the scenario, waiting for a turn to end, and two people on one workflow.
import { type Browser, expect, type Page } from "@playwright/test";
import { type Caller, cleanups, operatorList, signIn } from "./support";

/** Another person's own browser, signed in. */
export async function browserOf(browser: Browser, user: string) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  await signIn(page, user);
  cleanups.push(() => context.close());
  return page;
}

/** Everything the project holds goes, then the project. */
export async function emptied(as: Caller, project: string) {
  const items = ((await as("GET", `/resources?project=${project}&limit=500`)) as { items: { kind: string; metadata: { rid: string } }[] }).items;
  const of = (kind: string) => items.filter(r => r.kind === kind);
  for (const u of of("computing-unit")) await as.attempt("POST", `/computing-units/${u.metadata.rid}/terminate`, {});
  for (const w of of("workflow")) {
    const runs = (await as("GET", `/workflows/${w.metadata.rid}/executions?limit=50`)) as { items: { metadata: { rid: string } }[] };
    for (const e of runs.items) await as.attempt("DELETE", `/workflows/${w.metadata.rid}/executions/${e.metadata.rid}`);
  }
  // What the project's settings name cannot go while they do.
  await as.attempt("PUT", `/projects/${project}`, { spec: {} });
  for (const kind of ["workflow", "conversation", "dataset", "model", "operator", "computing-unit", "agent-template"])
    for (const r of of(kind)) await as.attempt("DELETE", `/resources/${r.metadata.rid}`);
  await as.attempt("DELETE", `/projects/${project}`);
}

/** Waits for a turn that has started to end: the composer offers to stop it, then to send again. */
export async function turnEnds(page: Page) {
  await expect(page.getByLabel("Stop generating")).toBeVisible({ timeout: 60_000 });
  await expect(page.getByLabel("Stop generating")).toBeHidden({ timeout: 900_000 });
}

export const shot = (page: Page, name: string) => page.screenshot({ path: `test-results/demo-${name}.png` });

/** Makes a project the one the person works in, as its page offers. */
export async function workHere(page: Page, as: Caller, project: string) {
  await page.goto(`/projects/${project}`);
  await page.locator("[data-work-here]").click();
  await expect(page.locator("[data-working-here]")).toBeVisible();
  // The badge is the app following at once; the catalog keeps the pick a moment later.
  await expect.poll(async () => ((await as("GET", "/me")) as { preferences: { project?: string } }).preferences.project).toBe(project);
}

/**
 * Two people open a workflow: they see each other, each other's pointers, and what the second
 * adds appears on the first's canvas. `as` is the first person's caller, `names` their display
 * names as the pointers carry them.
 */
export async function together(first: Page, second: Page, as: Caller, workflow: string, name: string, names: { first: string; second: string }) {
  await first.goto(`/workflows/${workflow}`);
  await second.goto(`/workflows/${workflow}`);
  await expect(first.locator("[data-workflow-canvas]")).toHaveAttribute("data-editable", "true", { timeout: 30_000 });
  await expect(second.locator("[data-workflow-canvas]")).toHaveAttribute("data-editable", "true", { timeout: 30_000 });
  const present = (on: Page) => on.locator("[data-presence] [data-present]");
  await expect(present(first)).toHaveCount(2, { timeout: 15_000 });
  await expect(present(second)).toHaveCount(2, { timeout: 15_000 });

  // Each sees where the other points.
  const point = async (on: Page, dx: number) => {
    const box = (await on.locator("[data-workflow-canvas]").boundingBox()) as { x: number; y: number; width: number; height: number };
    // Near the top: the results of the execution float over the bottom of the canvas.
    await on.mouse.move(box.x + box.width / 2 + dx, box.y + 130, { steps: 5 });
  };
  await point(first, -80);
  await expect(second.locator(`[data-cursor="${names.first}"]`)).toBeVisible({ timeout: 10_000 });
  await point(second, 80);
  await expect(first.locator(`[data-cursor="${names.second}"]`)).toBeVisible({ timeout: 10_000 });
  await shot(first, `${name}-each-others-pointers`);

  // What the second adds appears on the first's canvas, with no reload, and goes into the next version.
  // The agent may have put a Limit there already, as for a top ten.
  const limits = (on: Page) => on.locator('.react-flow__node [data-operator-type="Limit"]');
  const before = await first.locator(".react-flow__node-operator").count();
  const limitsBefore = await limits(first).count();
  const palette = await operatorList(second);
  await palette.getByPlaceholder("Search operators").fill("Limit");
  await palette.locator('[data-palette-operator="Limit"]').click();
  await expect(first.locator(".react-flow__node-operator")).toHaveCount(before + 1, { timeout: 15_000 });
  await expect(limits(first)).toHaveCount(limitsBefore + 1);
  await second.locator("[data-operator-done]").click();
  const saved = async () =>
    ((await as("GET", `/workflows/${workflow}`)) as { spec: { operators: { operatorType: string }[] } }).spec.operators.filter(o => o.operatorType === "Limit").length;
  await expect.poll(saved, { timeout: 30_000 }).toBe(limitsBefore + 1);
  await shot(first, `${name}-edited-together`);
}
