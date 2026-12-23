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
import { expect, test } from "../support/fixtures.ts";

// What each execution records of each operation it ran (design/workflow-graph.md, step 4): an operation's card lists
// the executions that ran it, newest first, and one opens to what it read and made, where it ran and who asked; a
// result's card follows where its rows came from back, execution by execution, as the lineage page does from a result.
// The tests sign in as the admin, whose name is "texera".

test("user's executions are records: an operation's card lists them, a result's card follows its history back, and the lineage page opens it", async ({
  editor,
  backend,
}) => {
  test.setTimeout(480_000);
  const workflow = await backend.createWorkflow(backend.workflowName("operation-records"));
  await editor.open(workflow);
  const text = await editor.addOperation("Text Input");
  await text.getByLabel("Text *").fill("ada\ngrace\nlinus");
  const limit = await editor.addOperation("Limit", { resultOf: "Text Input" });
  await limit.getByLabel("Limit *").fill("2");
  await editor.execute();

  // The limit's card lists the execution that ran it: who asked, and how it ended once the service has closed it.
  const card = await editor.openCard("Limit");
  await card.getByRole("tab", { name: "Executions" }).click();
  const executions = card.getByRole("list", { name: "Executions" }).getByRole("listitem");
  await expect(executions).toHaveCount(1);
  await expect(executions.first()).toContainText(/Execution #\d+/);
  await expect(executions.first()).toContainText("Asked by texera");
  await expect(executions.first()).not.toContainText("Approved");
  await expect(executions.first()).toContainText("Completed", { timeout: 90_000 });

  // An execution of the limit changed comes first.
  await card.getByRole("tab", { name: "Settings" }).click();
  await card.getByLabel("Limit *").fill("1");
  await editor.execute();
  await card.getByRole("tab", { name: "Executions" }).click();
  await expect(executions).toHaveCount(2);

  // One opens to all it recorded: how it ended, what it read and where that came from, what it made, where it ran,
  // and its settings as it ran. What it made is counted by the time it says it has ended.
  await executions.first().getByRole("button").click();
  await expect(card).toContainText("Completed", { timeout: 90_000 });
  await expect(card).toContainText(/Version \d+ of the workflow on /);
  await expect(card).toContainText("The result of Text Input · computed in this execution");
  await expect(card).toContainText("1 row");
  await expect(card).toContainText("Settings as it ran");
  await card.getByRole("button", { name: "All executions" }).click();
  await expect(executions).toHaveCount(2);
  await editor.closeCard("Limit");

  // The result's card follows where its rows came from: the limit's execution, then the text's in it.
  await editor.openResult("Limit", "1 row");
  await editor.result.getByRole("tab", { name: "History" }).click();
  const history = editor.result.getByRole("list", { name: "History" }).getByRole("listitem");
  await expect(history).toHaveCount(2);
  await expect(history.first()).toContainText(/^Limit · Execution #\d+/);
  await expect(history.nth(1)).toContainText(/^Text Input · Execution #\d+/);

  // The lineage page opens the same history from a result of the workflow's executions.
  await editor.page.getByRole("toolbar", { name: "Workflow" }).getByRole("link", { name: "Lineage" }).click();
  const graph = editor.page.getByRole("figure", { name: "Lineage graph" });
  await graph.getByRole("button", { name: "Result of Limit" }).first().click();
  const panel = editor.page.getByRole("complementary", { name: "Where Limit came from" });
  await expect(panel.getByRole("list", { name: "History" }).getByRole("listitem")).toHaveCount(2);
});

test("the agent asks before it executes in manual mode, and the execution records the message it answered and who approved it", async ({
  editor,
  backend,
}) => {
  test.setTimeout(900_000);
  const workflow = await backend.createWorkflow(backend.workflowName("agent-records"));
  await editor.open(workflow);
  const text = await editor.addOperation("Text Input");
  await text.getByLabel("Text *").fill("ada\ngrace\nlinus");
  await editor.closeCard("Text Input");
  await editor.saved();

  // In manual mode the agent asks before it executes, as before it makes or changes anything.
  const chat = new AgentChat(editor.page);
  await chat.panel.getByRole("button", { name: "Mode: Auto" }).click();
  await editor.page.getByRole("menuitemradio", { name: /^Manual/ }).click();
  await expect(chat.panel.getByRole("button", { name: "Mode: Manual" })).toBeVisible();
  const asked = "Execute this workflow as it is, and change nothing.";
  await chat.say(asked);
  const approval = chat.panel.getByRole("group", { name: "The agent asks before it goes on" });
  // Where the admin has several units, the agent first asks which to execute on.
  await expect(approval.or(chat.question)).toBeVisible({ timeout: 600_000 });
  if (await chat.question.isVisible()) {
    await chat.question.getByRole("button").first().click();
    await expect(approval).toBeVisible({ timeout: 600_000 });
  }
  await expect(approval).toContainText("Execute the whole workflow?");
  await approval.getByRole("button", { name: "Approve" }).click();
  await chat.answered();

  // The operation's record says the agent asked for it, for whom, who approved it, and the message it answered.
  const card = await editor.openCard("Text Input");
  await card.getByRole("tab", { name: "Executions" }).click();
  const record = card.getByRole("list", { name: "Executions" }).getByRole("listitem").first();
  await expect(record).toContainText("Texera Agent, for texera");
  await expect(record).toContainText("Approved by texera");
  await record.getByRole("button").click();
  await expect(card.getByRole("blockquote")).toHaveText(asked);
});
