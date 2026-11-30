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

import { expect, type Download, type FrameLocator, type Locator, type Page } from "@playwright/test";
import type { Credentials, Dataset, FilePayload, Privilege, Workflow } from "../backend.ts";
import type { DatasetApp } from "./dataset-app.ts";

/**
 * The Angular app in frontend/, which the React app replaces. Where it has no role or name to find an element
 * by, a comment says so and a CSS selector is used. Paths are absolute: the app is at the root of the gateway.
 */
export class AngularApp implements DatasetApp {
  readonly landed: Locator;
  readonly signInError: Locator;
  readonly datasetsHeading: Locator;
  /** Where the user writes to the agent whose chat is shown: enabled only while the agent is not working. */
  readonly agentInput: Locator;
  /** What the agent whose chat is shown said, a message for each of its steps, oldest first. */
  readonly agentMessages: Locator;
  private readonly page: Page;
  /** ng-zorro's dialogs have no accessible name, so they are told apart by their text. */
  private readonly shareDialog: Locator;

  constructor(page: Page) {
    this.page = page;
    // A paragraph, not an alert, and in the page, empty, until a sign-in fails.
    this.signInError = page.locator("p.error").filter({ hasText: /\S/ });
    this.datasetsHeading = page.getByRole("heading", { name: "Datasets", exact: true });
    // The app opens on the user's datasets.
    this.landed = this.datasetsHeading;
    this.shareDialog = page.getByRole("dialog").filter({ hasText: "Share this dataset with others" });
    // The panel of agents has no role, but an id. Each agent it lists has a tab, whose panel holds its chat: the
    // tab panels not shown are hidden from the accessibility tree, and so left out by getByRole.
    const agentChat = page.locator("#agent-container").getByRole("tabpanel");
    // The input has a placeholder but no label.
    this.agentInput = agentChat.getByPlaceholder("Ask me anything about your data science tasks...");
    // The messages have no role. While the agent works, one more says "Thinking...".
    this.agentMessages = agentChat.locator(".message.ai-message:not(.loading-message)");
  }

  async signIn({ username, password }: Credentials): Promise<void> {
    // Sign-in with Google is on in the stack, and its button loads a script from Google: block it.
    await this.page.route("https://accounts.google.com/**", route => route.abort());
    // After signing in, the app opens the workflows unless it is told to return to the datasets.
    await this.page.goto("/login?returnUrl=/user/dataset");
    // The inputs have placeholders but no labels.
    await this.page.getByPlaceholder("Username").fill(username);
    await this.page.getByPlaceholder("Password").fill(password);
    await this.page.getByRole("button", { name: "Sign in", exact: true }).click();
  }

  async openDatasets(): Promise<void> {
    await this.page.goto("/user/dataset");
  }

  async createDataset({ name, description }: { name: string; description: string }): Promise<void> {
    await this.openDatasets();
    // Its name is "file-add Create Dataset": an icon takes its key as its name.
    await this.page.getByRole("button", { name: "Create Dataset" }).click();
    const dialog = this.page.getByRole("dialog").filter({ hasText: "Create New Dataset" });
    await dialog.getByLabel("Name", { exact: true }).fill(name);
    await dialog.getByLabel("Description").fill(description);
    await dialog.getByRole("button", { name: "Create", exact: true }).click();
  }

  async openDataset({ did }: Dataset): Promise<void> {
    await this.page.goto(`/user/dataset/${did}`);
    await this.page.getByRole("tab", { name: "Versions & Files" }).click();
  }

  datasetHeading(name: string): Locator {
    return this.page.getByRole("heading", { name: `Dataset: ${name}`, exact: true });
  }

  datasetDescription(description: string): Locator {
    return this.page.getByText(description, { exact: true });
  }

  async uploadFiles(files: FilePayload[]): Promise<void> {
    // The button opens a hidden file input.
    const fileChooser = this.page.waitForEvent("filechooser");
    await this.page.getByRole("button", { name: "Upload Files" }).click();
    await (await fileChooser).setFiles(files);
    // "Submit" shows as soon as one file is there, so wait for all of them.
    await this.page.getByText(`Finished: ${files.length} file(s)`).waitFor();
  }

  async createVersion(description: string): Promise<void> {
    // The label "Version:" is not linked to the input.
    await this.page.getByPlaceholder("Describe the new version (Optional)").fill(description);
    await this.page.getByRole("button", { name: "Submit" }).click();
  }

  file(name: string): Locator {
    // The file tree has no roles; each row is a span with the file's name as its title.
    return this.page.getByTitle(name, { exact: true });
  }

  async downloadFile(name: string): Promise<Download> {
    await this.file(name).click();
    const download = this.page.waitForEvent("download");
    // The file chosen shows in a card, whose button is named after its "download" icon. The button of the same
    // name beside the versions downloads the whole version.
    await this.page.locator("nz-card").getByRole("button", { name: "download", exact: true }).click();
    return download;
  }

  async previewFile(name: string): Promise<Locator> {
    // The file chosen shows in a card, whose renderer has no role or name.
    await this.file(name).click();
    return this.page.locator("texera-user-dataset-file-renderer");
  }

  async shareDataset(dataset: Dataset, email: string, privilege: Privilege): Promise<void> {
    // Sharing also emails the person through Gmail: answer that call here, so no test sends mail.
    await this.page.route("**/api/gmail/send", route => route.fulfill({ status: 200 }));
    // Only a dataset's card on the list can share it. A card has no role or name; its share button is named
    // after its icon.
    await this.openDatasets();
    const card = this.page.locator(".card-item").filter({ hasText: dataset.name });
    await card.getByRole("button", { name: "share-alt" }).click();
    await this.shareDialog.getByLabel("E-mails").fill(email);
    // The access select has no label.
    await this.shareDialog.locator("select[formcontrolname=accessLevel]").selectOption(privilege);
    await this.shareDialog.getByRole("button", { name: "Share", exact: true }).click();
  }

  personWithAccess(email: string): Locator {
    return this.shareDialog.getByRole("listitem").filter({ hasText: email });
  }

  /** Opens a workflow in the workspace, which connects to the first running computing unit and its first warehouse. */
  async openWorkflow({ wid }: Workflow): Promise<void> {
    await this.page.goto(`/user/workflow/${wid}`);
  }

  /** Opens the panel of AI agents and creates an agent on the workflow that answers with the model named. */
  async createAgent(model: string): Promise<void> {
    // The button that opens the panel is named after its "robot" icon, as the agents' own icons are.
    await this.page.locator("#agent-docked-button").click();
    // The models are cards, which have no role, under the names the panel gives the model list's ids.
    await this.page.locator(".model-card").filter({ hasText: model }).click();
    // The new agent's chat takes a message at once, but drops it, with no word on the page, until the agent's socket
    // is open: wait for the socket's first frame, which the agent service sends as it opens.
    let opened: Promise<unknown> = Promise.resolve();
    const socket = this.page.waitForEvent("websocket", webSocket => {
      const ours = /\/api\/agents\/[^/]+\/react$/.test(new URL(webSocket.url()).pathname);
      if (ours) opened = webSocket.waitForEvent("framereceived");
      return ours;
    });
    // The button is enabled once the workspace has connected to its computing unit.
    await this.page.getByRole("button", { name: "Create Agent" }).click();
    await socket;
    await opened;
    await expect(this.agentInput).toBeEnabled();
  }

  /** Asks the agent something, and waits until it has answered: its last message is then the answer. */
  async askAgent(request: string): Promise<void> {
    await this.agentInput.fill(request);
    // Enter sends it. The panel can reach below the window, out of reach of a click on the send button.
    await this.agentInput.press("Enter");
    await this.agentAnswered();
  }

  /**
   * Tells the agent something about an operator on the canvas, in the box the operator's chat button opens, and
   * waits until the agent has answered.
   */
  async sendFeedback(operatorId: string, feedback: string): Promise<void> {
    // The canvas is JointJS's SVG: an operator is a group with its id, and has no role. The mini-map draws it too.
    // Selecting it shows its buttons, which are drawn as SVG as well.
    const operator = this.page.locator("texera-workflow-editor").locator(`g[model-id="${operatorId}"]`);
    await operator.click();
    await operator.locator(".chat-button").click();
    // The box has a placeholder but no label. It sends to the agent whose chat is open.
    const box = this.page.getByPlaceholder("Send feedback to agent about this operator...");
    await box.fill(feedback);
    await box.press("Control+Enter");
    await this.agentAnswered();
  }

  /**
   * Has the AI make a workflow of a Jupyter notebook with the model named, from the button on the workflows page.
   * Once the workflow is made and saved, it opens in the workspace.
   */
  async generateWorkflowFromNotebook(notebook: FilePayload, model: string): Promise<void> {
    await this.page.goto("/user/workflow");
    // The button is named after its "robot" icon; its title says what it does.
    await this.page.getByTitle("AI generate a workflow from source code").click();
    // ng-zorro's dialogs have no accessible name.
    const dialog = this.page.getByRole("dialog").filter({ hasText: "AI Generate Workflow from Source Code" });
    const fileChooser = this.page.waitForEvent("filechooser");
    // ng-zorro's upload wraps the labelled button in another element of the same role and name.
    await dialog.locator('button[aria-label="Upload notebook"]').click();
    await (await fileChooser).setFiles(notebook);
    // The select has no label, and its options open outside the dialog.
    await dialog.locator('nz-select[formcontrolname="model"]').click();
    await this.page.locator("nz-option-item").filter({ hasText: model }).click();
    await dialog.getByRole("button", { name: "Submit" }).click();
  }

  /** Opens the panel beside a workflow made of a notebook, and returns the frame in which Jupyter shows the notebook. */
  async openNotebook(): Promise<FrameLocator> {
    // The button is named after its "code" icon; its title says what it does.
    await this.page.getByTitle("expand uploaded source code").click();
    return this.page.frameLocator('iframe[title="Uploaded Source Code"]');
  }

  /** Waits for the agent to start on what it was sent and finish: its input is disabled while it works. */
  private async agentAnswered(): Promise<void> {
    await expect(this.agentInput).toBeDisabled();
    // It calls its model several times, and its tools in between, such as executing the workflow.
    await expect(this.agentInput).toBeEnabled({ timeout: 240_000 });
  }
}
