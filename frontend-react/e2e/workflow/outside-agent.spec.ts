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

import type { EditedWorkflow, Execution } from "../../src/lib/contract/gen/types.gen.ts";
import { OutsideAgent } from "../support/apps/outside-agent.ts";
import { reader } from "../support/backend.ts";
import { expect, test } from "../support/fixtures.ts";

test("an agent outside Texera joins a workflow over MCP: everyone sees it and its edits at once, and what it executes waits for one of them", async ({
  editor,
  readerEditor,
  backend,
  playwright,
}) => {
  const workflow = await backend.createWorkflow(backend.workflowName("outside-agent"));
  await backend.shareWorkflow(workflow, reader.email, "WRITE");
  const { cuid: computingUnit, name: unitName } = await backend.testUnit();
  await editor.open(workflow);
  await readerEditor.open(workflow);

  const agent = await OutsideAgent.connect(playwright.request, "Claude Code", backend.token);
  const { operations } = await agent.call<EditedWorkflow>("edit_workflow", {
    rid: workflow.wid,
    operations: [
      { id: "new1", operatorType: "TextInput", name: "People", settings: { textInput: "ada\ngrace\nlinus" } },
      {
        id: "new2",
        operatorType: "Limit",
        name: "First two",
        settings: { limit: 2 },
        reads: { "input-0": [{ result: "new1" }] },
      },
    ],
  });

  const named = "Claude Code, for texera";
  for (const each of [editor, readerEditor]) {
    await expect(each.operation("People")).toBeVisible();
    await expect(each.operation("First two")).toBeVisible();
    await expect(each.follow(named)).toBeVisible();
  }
  // It works for the admin: it leads the admin's canvas to what it wrote, and nobody else's.
  await expect(editor.follow(named)).toHaveAttribute("aria-pressed", "true");
  await expect(readerEditor.follow(named)).toHaveAttribute("aria-pressed", "false");

  // It names no mode, so a person approves what it asks to execute: anyone who may change the workflow.
  const result = operations.find(({ name }) => name === "First two")!.results[0].id;
  const execute = { rid: workflow.wid, computingUnit, result };
  const asked = agent.call<Execution>("execute_workflow", { ...execute, waitSeconds: 50 });
  await expect(editor.approval).toContainText("Claude Code asks to execute this workflow");
  await expect(editor.approval).toContainText(`For texera, up to the result of First two, on ${unitName}.`);
  await readerEditor.approval.getByRole("button", { name: "Approve" }).click();
  await expect(editor.approval).toBeHidden();

  // The agent, which waited, is told how it went, with the first rows.
  const execution = await agent.ended(await asked);
  expect(execution).toMatchObject({ state: "completed", startedBy: "texera", agent: "Claude Code", target: result });
  expect(execution.result?.rows).toEqual([{ line: "ada" }, { line: "grace" }]);
  // The admin's page went to it, on the admin's unit, and has its results. The reader, who has no unit there, has it
  // among the workflow's executions.
  await expect(editor.executionState).toHaveText("Completed");
  await expect(editor.resultTile("First two")).toContainText("2 rows");
  const listed = (await readerEditor.openExecutions()).getByRole("listitem").first();
  await expect(listed).toContainText(`Completed · by ${named}`);
  const card = await editor.openCard("First two");
  await card.getByRole("tab", { name: "Executions" }).click();
  const record = card.getByRole("list", { name: "Executions" }).getByRole("listitem").first();
  await expect(record).toContainText(named);
  await expect(record).toContainText(`Approved by ${reader.username}`);

  // What is declined is not executed, and the agent is told by whom.
  const refused = agent.call<Execution>("execute_workflow", { ...execute, waitSeconds: 50 });
  await readerEditor.approval.getByRole("button", { name: "Decline" }).click();
  expect(await refused).toMatchObject({ state: "killed", error: `declined by ${reader.username}` });
  await agent.dispose();
});
