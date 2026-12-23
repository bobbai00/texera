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

/**
 * The React app's chat with the agent, on the page the app opens on and in the workflow editor's Agent panel, used as
 * a person would: found by roles, labels and text alone. A real model answers, so an answer takes as long as it
 * takes: every wait for one is long.
 */
export class AgentChat {
  readonly page: Page;
  readonly panel: Locator;
  /** Where a message is written. */
  readonly box: Locator;
  /** Every message a person said, first to last: "You said", or "<their name> said". */
  readonly messages: Locator;
  /** The agent's answer to each message, first to last. */
  readonly answers: Locator;
  /** The datasets and models picked to go with the next message. */
  readonly picked: Locator;
  /** What waits for a person in manual mode: a question of the agent's own, or an execution it asks for. */
  readonly waiting: Locator;

  constructor(page: Page) {
    this.page = page;
    this.panel = page.getByRole("region", { name: "Agent", exact: true });
    this.box = this.panel.getByRole("textbox", { name: "Message the agent" });
    this.messages = this.panel.getByRole("region", { name: / said$/ });
    this.answers = this.panel.getByRole("region", { name: "Texera Agent answered" });
    this.picked = this.panel.getByRole("list", { name: "Picked to go with your message" }).getByRole("listitem");
    this.waiting = this.panel.getByRole("group", {
      name: /^(The agent asks before it goes on|An execution waits for approval)$/,
    });
  }

  /** Says something in the chat, and waits until the chat shows it. */
  async say(message: string): Promise<void> {
    const before = await this.messages.count();
    await this.box.fill(message);
    await this.box.press("Enter");
    await expect(this.messages).toHaveCount(before + 1, { timeout: 30_000 });
  }

  /**
   * Waits until the agent's answer to the last message is over, whoever said it. An answer may end on a question:
   * see `question`.
   */
  async answered(timeout = 900_000): Promise<Locator> {
    const answer = this.answers.nth((await this.messages.count()) - 1);
    await expect(answer).toHaveAttribute("aria-busy", "false", { timeout });
    return answer;
  }

  /**
   * Asks the agent for a dataset or a model and waits for its card. An answer that names it in a sentence only, as a
   * model gives now and then, is followed by asking to see it.
   */
  async askFor(message: string, kind: "Dataset" | "Model", name: string): Promise<void> {
    await this.ask(message);
    if (!(await this.card(kind, name).isVisible())) await this.ask(`Show me ${name} as a card, please.`);
    await expect(this.card(kind, name)).toBeVisible();
  }

  /** Says whether the agent waits for a person before it makes or executes something, or goes ahead. */
  async setMode(mode: "Manual" | "Auto"): Promise<void> {
    await this.panel.getByRole("button", { name: /^Mode: / }).click();
    await this.page.getByRole("menuitemradio", { name: new RegExp(`^${mode}`) }).click();
    await expect(this.panel.getByRole("button", { name: `Mode: ${mode}` })).toBeVisible();
  }

  /**
   * Waits until the agent's answer to the last message is over, and lets it go on whenever it waits for a person: the
   * first choice of what it asks is what it would do, and of an execution, to approve it.
   */
  async approveUntilAnswered(timeout = 900_000): Promise<Locator> {
    const answer = this.answers.nth((await this.messages.count()) - 1);
    const over = answer.and(this.page.locator('[aria-busy="false"]'));
    for (;;) {
      await expect(over.or(this.waiting).first()).toBeVisible({ timeout });
      if ((await this.waiting.count()) === 0) return answer;
      await this.waiting.first().getByRole("button").first().click();
      await expect(this.waiting).toHaveCount(0, { timeout: 60_000 });
    }
  }

  /** Says something and waits for the agent's whole answer to it. */
  async ask(message: string, timeout?: number): Promise<Locator> {
    await this.say(message);
    return this.answered(timeout);
  }

  /**
   * Brings a file to the chat with its paperclip, and waits until it stands among what is picked: it is a dataset of
   * the user's by then.
   */
  async attach(file: string): Promise<void> {
    const before = await this.picked.count();
    await this.panel.getByLabel("File to attach").setInputFiles(file);
    await expect(this.picked).toHaveCount(before + 1, { timeout: 60_000 });
  }

  /** Opens the list of what the agent did for its last answer, which folds away once the answer is over. */
  async steps(): Promise<Locator> {
    await this.answers
      .last()
      .getByRole("button", { name: /^\d+ steps?/ })
      .click();
    return this.answers.last().getByRole("list", { name: "What the agent did" });
  }

  /**
   * The card of a dataset or a model the agent recommended, or of an external resource it added, in its last answer
   * that shows one: an answer has a card where it links to a resource on a line of its own, and for nothing else it
   * found.
   */
  card(kind: "Dataset" | "Model" | "External resource", name: string): Locator {
    return this.panel.getByRole("article", { name: `${kind} ${name}`, exact: true }).last();
  }

  /** The operator the next message is about, among what is picked to go with it, by the name the canvas gives it. */
  about(name: string): Locator {
    return this.picked.filter({ hasText: `About: ${name}` });
  }

  /** Picks a dataset or a model from its card, to go with the next message. */
  async pick(kind: "Dataset" | "Model", name: string): Promise<void> {
    const add = this.card(kind, name).getByRole("button", { name: `Add ${name} to your message` });
    await add.click();
    await expect(this.card(kind, name).getByRole("button", { pressed: true })).toBeVisible();
  }

  /**
   * Shares the chat from the chat itself, with its Share button, with the account that has this email, and waits until
   * the dialog lists them. Whoever the chat is shared with has what the chat made too. It returns the dialog, open.
   */
  async share(email: string, access: "Can view" | "Can edit"): Promise<Locator> {
    await this.panel.getByRole("button", { name: "Share this chat" }).click();
    const dialog = this.page.getByRole("dialog", { name: /^Share / });
    await dialog.getByLabel("Email").fill(email);
    await dialog.getByRole("combobox", { name: "Access" }).click();
    await this.page.getByRole("option", { name: access }).click();
    await dialog.getByRole("button", { name: "Share", exact: true }).click();
    const people = dialog.getByRole("list", { name: "People with access" }).getByRole("listitem");
    await expect(people.filter({ hasText: email })).toContainText(access);
    return dialog;
  }

  /** The question the last answer ended on, with its choices as buttons. */
  get question(): Locator {
    return this.answers.last().getByRole("group", { name: "The agent asks" });
  }

  /**
   * Answers the question the last answer ended on, if it ended on one, with the first choice that matches, or else
   * its first choice, and waits for the answer that follows.
   *
   * @returns whether there was a question
   */
  async answerQuestion(choice: RegExp): Promise<boolean> {
    if ((await this.question.count()) === 0) return false;
    const choices = this.question.getByRole("button");
    const matching = choices.filter({ hasText: choice });
    const before = await this.messages.count();
    await ((await matching.count()) > 0 ? matching.first() : choices.first()).click();
    // The choice is said in the chat as the person's next message, which the agent then answers.
    await expect(this.messages).toHaveCount(before + 1, { timeout: 30_000 });
    await this.answered();
    return true;
  }
}
