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

import { expect, type Locator, type Page } from "@playwright/test";
import type { Workflow } from "../backend.ts";

/** Where a new operation comes from: the version it reads a file of, or the operation whose result it reads. */
export type AddedFrom = { version: string; file?: string } | { resultOf: string };

/**
 * The React app's workflow editor, used as a person would: found by roles, labels and text alone. Its canvas is a
 * graph of what the workflow reads (versions, as capsules), its operations (a mark each, named as the operation is,
 * which for a new one is its type's name) and their results (a tile each, under the operation's name). A version is
 * named on the canvas by its dataset's or model's name and the version's: "flowers v1".
 */
export class WorkflowEditor {
  readonly page: Page;
  readonly canvas: Locator;
  readonly toolbar: Locator;
  /** The workspace panel's first view: the resources the workflow reads, and the results its operations make. */
  readonly contents: Locator;
  /**
   * The panel docked to the canvas's bottom edge, with what the last execution printed and why it failed. It is
   * minimized to a button until the user shows it, or an execution fails.
   */
  readonly execution: Locator;
  /** What the last execution is doing, as its panel says, shown or minimized: "Running", "Completed", "Failed". */
  readonly executionState: Locator;
  /** The card of the result that is open, under its tile: it is drawn in front of the canvas, not in it. */
  readonly result: Locator;
  /** The others at work on the workflow: the people who have it open, and the agents. */
  readonly alsoEditing: Locator;
  /** What an agent asks to execute, while it waits for a person to approve it: the page says it over the canvas. */
  readonly approval: Locator;
  /** The bar that says which version is shown in place of the workflow. */
  readonly versionBar: Locator;
  /** The choice, on the card of a result the workflow keeps, of which of its versions the card shows. */
  readonly versionChoice: Locator;

  constructor(page: Page) {
    this.page = page;
    this.canvas = page.getByLabel("Workflow canvas");
    this.toolbar = page.getByRole("toolbar", { name: "Workflow" });
    this.contents = page.getByRole("region", { name: "On this workflow", exact: true });
    this.execution = this.panel("Execution");
    // The minimized panel's button is named by its title and its status, as two words.
    this.executionState = page
      .getByRole("button", { name: /^Execution( |$)/ })
      .or(this.execution)
      .getByRole("status");
    this.result = page.getByRole("region", { name: /^(Earlier result|Result) of / });
    this.alsoEditing = this.toolbar.getByRole("list", { name: "Also editing" });
    this.approval = page.getByRole("group", { name: "An execution waits for approval" });
    this.versionBar = page.getByRole("toolbar", { name: "Version" });
    this.versionChoice = this.result.getByRole("combobox", { name: "Version" });
  }

  /** Opens a workflow's page, on its canvas. */
  async open({ wid }: Workflow): Promise<void> {
    await this.page.goto(`workflows/${wid}`);
    // A first load brings the app, the workflow and its room: on a machine busy with the other tests it has taken
    // longer than the five seconds an expectation waits by default.
    await expect(this.canvas).toBeVisible({ timeout: 20_000 });
  }

  /** Waits until the toolbar says that everything on the canvas is saved. */
  async saved(): Promise<void> {
    await expect(this.toolbar.getByRole("status")).toHaveText("Saved");
  }

  /** The mark of an operation on the canvas, by its name. A click opens its card. */
  operation(name: string): Locator {
    return this.canvas.getByRole("button", { name, exact: true });
  }

  /** Moves the pointer onto an operation as a hand moves it: through many places in a moment, not in one jump. */
  async pointAt(name: string): Promise<void> {
    const mark = await box(this.operation(name));
    await this.page.mouse.move(mark.x + mark.width / 2, mark.y + mark.height / 2, { steps: 10 });
  }

  /** Whether someone else's pointer is shown on an operation: its tip, where they left it, inside the operation's mark. */
  async isPointerOn(person: string, name: string): Promise<boolean> {
    const tip = await this.canvas.getByRole("img", { name: `Pointer of ${person}` }).boundingBox();
    const mark = await this.operation(name).boundingBox();
    if (!tip || !mark) return false;
    return tip.x >= mark.x && tip.x <= mark.x + mark.width && tip.y >= mark.y && tip.y <= mark.y + mark.height;
  }

  /** The capsule of a version the workflow reads, by its dataset's or model's name and the version's. */
  version(name: string, version: string): Locator {
    return this.canvas.getByTitle(`${name} · ${version}`, { exact: true });
  }

  /** Puts a version of a dataset or a model on the workflow, from the workspace panel's view of what is on it. */
  async putVersion(resource: string, version: string, kind: "Datasets" | "Models" = "Datasets"): Promise<void> {
    await this.page.getByRole("tablist", { name: "Workspace" }).getByRole("tab", { name: "On this workflow" }).click();
    await this.page.getByRole("button", { name: "Put a resource on this workflow" }).click();
    const dialog = this.page.getByRole("dialog", { name: "Put a resource on this workflow" });
    if (kind === "Models") await dialog.getByRole("tab", { name: "Models" }).click();
    await dialog.getByRole("searchbox", { name: `Search ${kind.toLowerCase()}` }).fill(resource);
    await dialog.getByRole("button", { name: new RegExp(`^${escaped(resource)}`) }).click();
    await dialog.getByRole("button", { name: new RegExp(`^${escaped(version)}`) }).click();
    await expect(dialog).toBeHidden();
    await expect(this.version(resource, version)).toBeVisible();
  }

  /**
   * Adds an operation of a type, with its card open, and returns the card. From a version on the canvas it reads one of
   * its files, the first unless another is named; from a result it reads the result; from nothing it is picked in the
   * workspace panel's list of operators, and reads nothing yet.
   */
  async addOperation(typeName: string, from?: AddedFrom): Promise<Locator> {
    if (from) {
      const what = "version" in from ? from.version : `the result of ${from.resultOf}`;
      // The button shows while the pointer is over the node, at the right edge where its lines leave.
      await this.showAll();
      await this.outEdge(what).hover();
      await this.canvas.getByRole("button", { name: `Add an operation that reads ${what}`, exact: true }).click();
      const dialog = this.page.getByRole("dialog", { name: "Add an operation" });
      if ("version" in from && from.file) await dialog.getByRole("button", { name: from.file, exact: true }).click();
      await dialog.getByRole("button", { name: typeName, exact: true }).click();
      await expect(dialog).toBeHidden();
    } else {
      await this.page.getByRole("tablist", { name: "Workspace" }).getByRole("tab", { name: "Operators" }).click();
      await this.page.getByRole("searchbox", { name: "Search operators" }).fill(typeName);
      await this.page.getByRole("button", { name: typeName, exact: true }).click();
    }
    const card = this.card(typeName);
    await expect(card).toBeVisible();
    return card;
  }

  /**
   * Draws a line from what an operation is to read to the operation, as a pointer does: from the handle of a version
   * ("flowers v1") or of a result ("the result of Filter"). Where the operation could read it into more than one port,
   * or the version's file is to be chosen, a dialog asks which; `choice` answers it.
   */
  async read(what: string, into: string, choice?: { port?: string; file?: string }): Promise<void> {
    await this.showAll();
    // Each read is a line into the operation, which the canvas names by what the operation reads.
    const lines = this.canvas.getByLabel(new RegExp(`^${escaped(into)} reads `));
    const drawn = await lines.count();
    // Pointed at first, which waits until the canvas holds still: the drag starts where the handle is then.
    const handle = this.outEdge(what);
    await handle.hover();
    const from = await box(handle);
    const to = await box(this.operation(into));
    await this.page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await this.page.mouse.down();
    // Onto the operation's left edge, where what it reads comes in.
    await this.page.mouse.move(to.x + 2, to.y + to.height / 2, { steps: 12 });
    await this.page.mouse.up();
    if (choice) {
      // Named "<operation> reads …", where a version is "this version" and a result is named as on the canvas.
      const dialog = this.page.getByRole("dialog", { name: new RegExp(`^${escaped(into)} reads `) });
      if (choice.port) {
        await dialog.getByRole("list", { name: "Into" }).getByRole("button", { name: choice.port }).click();
      }
      if (choice.file) await dialog.getByRole("button", { name: choice.file, exact: true }).click();
      await dialog.getByRole("button", { name: "Read" }).click();
      await expect(dialog).toBeHidden();
    }
    await expect(lines).toHaveCount(drawn + 1);
  }

  /** The right edge of a version or a result on the canvas, where the lines to what reads it leave. */
  private outEdge(what: string): Locator {
    return this.canvas.getByTitle(`Drag a line from here to an operation, for it to read ${what}`, { exact: true });
  }

  /**
   * Closes the card that is open, and brings the whole workflow onto the screen, clear of the docked panels: what is
   * under a card, out of view or under a panel cannot be clicked, and a card covers the canvas's controls too. A click
   * on an empty spot of the canvas closes a card.
   */
  async showAll(): Promise<void> {
    await this.canvas.click({ position: await this.emptySpot() });
    await this.canvas.getByRole("button", { name: "Fit View" }).click();
  }

  /** The card of an operation, while it is open: how the operation is made, and what it reads. */
  card(name: string): Locator {
    return this.page.getByRole("region", { name, exact: true });
  }

  /**
   * Opens an operation's card from its mark, unless it is open, and returns it. On a workflow that is only looked at,
   * the card opens to read.
   */
  async openCard(name: string): Promise<Locator> {
    const card = this.card(name);
    if (await card.isVisible()) return card;
    await this.showAll();
    await this.operation(name).click();
    await expect(card).toBeVisible();
    return card;
  }

  /** Closes an operation's card. */
  async closeCard(name: string): Promise<void> {
    await this.card(name)
      .getByRole("button", { name: `Close ${name}` })
      .click();
    await expect(this.card(name)).toBeHidden();
  }

  /** Keeps an operation's result after each execution, from the canvas's menu on the operation. */
  async keepResult(name: string): Promise<void> {
    const keep = (await this.openMenu(name)).getByRole("menuitemcheckbox", { name: "Keep the result" });
    await expect(keep).not.toBeChecked();
    await keep.click();
    await expect(this.page.getByRole("menu")).toBeHidden();
  }

  /**
   * Keeps an operation's result from the result's card, which its tile opens on a workflow the user may change, and
   * leaves the card open.
   */
  async keepFromCard(name: string): Promise<void> {
    await this.showAll();
    await this.resultTile(name).click();
    const keep = this.result.getByRole("checkbox", { name: "Keep" });
    await expect(keep).not.toBeChecked();
    await keep.click();
    await expect(keep).toBeChecked();
  }

  /** Shows a version of the result whose card is open, chosen by its number: "v1". */
  async chooseVersion(version: string): Promise<void> {
    await this.versionChoice.click();
    await this.page.getByRole("option", { name: new RegExp(`^${escaped(version)} · `) }).click();
    await expect(this.versionChoice).toHaveText(new RegExp(`^${escaped(version)} · `));
  }

  /**
   * Puts a version of a result another workflow keeps on this one, from the workspace panel's view of what is on it:
   * the workflow is found among those the user may open, and the version among the results it keeps. It is named on the
   * canvas as a version is, by the result's name and its own: "Limit v2".
   */
  async putResultVersion(workflow: string, result: string, version: string): Promise<void> {
    await this.page.getByRole("tablist", { name: "Workspace" }).getByRole("tab", { name: "On this workflow" }).click();
    await this.page.getByRole("button", { name: "Put a resource on this workflow" }).click();
    const dialog = this.page.getByRole("dialog", { name: "Put a resource on this workflow" });
    await dialog.getByRole("tab", { name: "Results" }).click();
    await dialog.getByRole("searchbox", { name: "Search workflows" }).fill(workflow);
    await dialog.getByRole("button", { name: new RegExp(`^${escaped(workflow)}`) }).click();
    await dialog
      .getByRole("list", { name: `Versions of ${result}` })
      .getByRole("button")
      .filter({ has: this.page.getByText(version, { exact: true }) })
      .click();
    await expect(dialog).toBeHidden();
    await expect(this.canvas.getByTitle(new RegExp(`^${escaped(result)} · ${escaped(version)}, kept `))).toBeVisible();
  }

  /** Asks the agent about an operation, from the canvas's menu on it: the operation goes with the next message. */
  async askAgentAbout(name: string): Promise<void> {
    await (await this.openMenu(name)).getByRole("menuitem", { name: "Ask the agent about this" }).click();
    await expect(this.page.getByRole("menu")).toBeHidden();
  }

  /**
   * The tile of an operation's result: it says how many rows the result has, or where it stands. One that an execution
   * kept opens the result.
   */
  resultTile(name: string): Locator {
    return this.canvas
      .getByRole("button", { name: new RegExp(`^Result of ${escaped(name)}, `) })
      .or(this.canvas.getByTitle(new RegExp(`^Result of ${escaped(name)}: `)));
  }

  /** The tile of a result the execution shown kept, by what it says: "2 rows", or "Visualization". */
  keptResult(name: string, kept: string): Locator {
    return this.canvas.getByRole("button", { name: new RegExp(`^Result of ${escaped(name)}, kept: ${escaped(kept)}`) });
  }

  /**
   * The tile of a result an earlier execution kept of an operation that the execution shown left out: shown while the
   * operation and everything it reads from are as they were then.
   */
  earlierResult(name: string, kept: string): Locator {
    return this.keptResult(name, kept).and(this.canvas.getByTitle("From an earlier execution"));
  }

  /** Opens the result the execution shown kept of an operation, in the card under its tile. */
  async openResult(name: string, kept: string): Promise<void> {
    await this.showAll();
    await this.keptResult(name, kept).click();
    await expect(this.result).toBeVisible();
  }

  /** The chart of the result that is open, once it is drawn: its page fetches what draws it from outside Texera. */
  get drawnChart(): Locator {
    return this.result.frameLocator('iframe[title="Visualization"]').locator(".main-svg").first();
  }

  /** A cell of the result that is open, by its text. */
  resultCell(text: string): Locator {
    return this.result.getByRole("cell", { name: text, exact: true });
  }

  /** Picks one of the options of a field that offers a choice. */
  async choose(field: Locator, option: string): Promise<void> {
    await field.click();
    await this.page.getByRole("option", { name: option, exact: true }).click();
  }

  /** The options a field offers, such as the columns of an operation's input. */
  async options(field: Locator): Promise<string[]> {
    await field.click();
    const options = await this.page.getByRole("option").allInnerTexts();
    await this.page.keyboard.press("Escape");
    return options;
  }

  /** The panel with an operation's code, once it is open. */
  code(name: string): Locator {
    return this.page.getByRole("region", { name: `Code of ${name}` });
  }

  /** The text of an operation's code, where it is typed. */
  codeText(name: string): Locator {
    return this.code(name).getByRole("textbox");
  }

  /** Opens an operation's code, from its card while the card is open: to edit, or, where it cannot be changed, to read. */
  async openCode(name: string): Promise<void> {
    await this.card(name)
      .getByRole("button", { name: /^(Edit|View) the .+ code$/ })
      .click();
    await expect(this.codeText(name)).toBeVisible();
  }

  /** Types into an operation's code where its cursor is, as a keyboard does. */
  async typeCode(name: string, text: string): Promise<void> {
    await this.codeText(name).click();
    await this.page.keyboard.insertText(text);
  }

  /** Replaces all of an operation's code. */
  async replaceCode(name: string, code: string): Promise<void> {
    await this.codeText(name).click();
    await this.page.keyboard.press("ControlOrMeta+a");
    await this.page.keyboard.insertText(code);
  }

  /** Closes an operation's code. */
  async closeCode(name: string): Promise<void> {
    await this.code(name).getByRole("button", { name: "Close the code" }).click();
  }

  /** Executes the whole workflow, and waits until the execution has ended as it should. */
  async execute(end: "Completed" | "Failed" = "Completed"): Promise<void> {
    await this.toolbar.getByRole("button", { name: "Execute" }).click();
    await this.ended(end);
  }

  /** Executes the workflow up to one result, from its tile, and waits until the execution has ended as it should. */
  async executeUpTo(name: string, end: "Completed" | "Failed" = "Completed"): Promise<void> {
    await this.showAll();
    // The button shows while the pointer is over the result, and can be pressed once the execution before has ended.
    await this.resultTile(name).hover();
    const upTo = this.canvas.getByRole("button", { name: `Execute up to ${name}`, exact: true });
    await expect(upTo).toHaveAttribute("aria-disabled", "false", { timeout: 60_000 });
    await upTo.click();
    await this.ended(end);
  }

  private async ended(end: "Completed" | "Failed"): Promise<void> {
    // A computing unit that has been idle takes a while to start its workers.
    await expect(this.executionState).toHaveText(end, { timeout: 120_000 });
  }

  /**
   * A place on the canvas that is empty and that no panel covers: the middle of its top edge, above the room the
   * canvas keeps around the workflow. Its corners are where the panels are docked.
   */
  async emptySpot(): Promise<{ x: number; y: number }> {
    const { width } = await box(this.canvas);
    return { x: Math.round(width / 2), y: 24 };
  }

  /** Opens the canvas's menu on an operation, or on an empty spot of the canvas, and returns it. */
  async openMenu(on?: string): Promise<Locator> {
    await this.showAll();
    if (on) await this.operation(on).click({ button: "right" });
    else await this.canvas.click({ button: "right", position: await this.emptySpot() });
    const menu = this.page.getByRole("menu");
    await expect(menu).toBeVisible();
    return menu;
  }

  /** A note on the canvas, by who started it: a click opens its comments. */
  comment(by: string): Locator {
    return this.canvas.getByRole("button", { name: `Open the comment by ${by}` });
  }

  /** Shows the workflow's versions in the workspace panel, and returns their list. */
  async openHistory(): Promise<Locator> {
    await this.page.getByRole("tab", { name: "Versions" }).click();
    const versions = this.page.getByRole("list", { name: "Versions" });
    await expect(versions).toBeVisible();
    return versions;
  }

  /** Opens the workflow's executions, newest first, whoever asked for each, and returns their list. */
  async openExecutions(): Promise<Locator> {
    await this.page.getByRole("tablist", { name: "Workspace" }).getByRole("tab", { name: "Executions" }).click();
    const executions = this.page.getByRole("list", { name: "Executions" });
    await expect(executions).toBeVisible();
    return executions;
  }

  /**
   * A panel that floats over the canvas, by its title: "On this workflow" (or the workspace's other views),
   * "Comments", "Execution", and so on.
   */
  panel(title: string): Locator {
    return this.page.getByRole("region", { name: title, exact: true });
  }

  /** Where a panel is on the page, and how wide, in whole pixels. */
  async panelBox(title: string): Promise<{ x: number; y: number; width: number }> {
    const { x, y, width } = await box(this.panel(title));
    return { x: Math.round(x), y: Math.round(y), width: Math.round(width) };
  }

  /** Drags a panel by its header, this far across and down. */
  async movePanel(title: string, dx: number, dy: number): Promise<void> {
    const heading = await box(this.panel(title).getByRole("heading", { name: title, exact: true }));
    await this.drag({ x: heading.x + 8, y: heading.y + heading.height / 2 }, dx, dy);
  }

  /** Drags the right edge of a panel, to make it this much wider, or narrower. */
  async widenPanel(title: string, by: number): Promise<void> {
    const panel = await box(this.panel(title));
    await this.drag({ x: panel.x + panel.width - 2, y: panel.y + panel.height / 2 }, by, 0);
  }

  /** The views of the workspace panel's rail, from top to bottom. */
  async railOrder(): Promise<string[]> {
    return this.page
      .getByRole("tablist", { name: "Workspace" })
      .getByRole("tab")
      .evaluateAll(tabs => tabs.map(tab => tab.getAttribute("aria-label") ?? ""));
  }

  /** Drags the icon of a view in the workspace panel's rail onto the place of another's. */
  async dragRailIcon(view: string, onto: string): Promise<void> {
    const rail = this.page.getByRole("tablist", { name: "Workspace" });
    const from = await box(rail.getByRole("tab", { name: view, exact: true }));
    const to = await box(rail.getByRole("tab", { name: onto, exact: true }));
    await this.drag({ x: from.x + from.width / 2, y: from.y + from.height / 2 }, 0, to.y - from.y);
  }

  private async drag(from: { x: number; y: number }, dx: number, dy: number): Promise<void> {
    await this.page.mouse.move(from.x, from.y);
    await this.page.mouse.down();
    await this.page.mouse.move(from.x + dx, from.y + dy, { steps: 8 });
    await this.page.mouse.up();
  }

  /** The button that follows someone else at work on the workflow; an agent goes by "<its name>, for <whose>". */
  follow(name: string): Locator {
    return this.alsoEditing.getByRole("button", { name: `Follow ${name}` });
  }
}

/** Where something is on the page. */
async function box(locator: Locator): Promise<{ x: number; y: number; width: number; height: number }> {
  const found = await locator.boundingBox();
  if (!found) throw new Error(`${locator.toString()} is not on the page.`);
  return found;
}

/** Text to be matched as it is, inside a regular expression. */
const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
