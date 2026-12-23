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

import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { admin, reader, type TestUser } from "@/testing/fixtures";
import { db } from "@/testing/mock-api";
import { addExecutionRecord, type MockExecutionRecord } from "@/testing/mock-api/execution";
import { addWorkflow } from "@/testing/mock-api/workflow";
import { renderWithProviders } from "@/testing/render";
import { signedInUserFor } from "@/testing/sign-in";
import { useAgentExecutions } from "../use-agent-executions";
import { ExecutionApprovalNotice } from "./execution-approval";

const unit = 9;

/** An execution of the admin's workflow that Claude Code asked for in the admin's name, and that waits. */
function addWaiting(wid: number, seed: Partial<MockExecutionRecord> = {}) {
  return addExecutionRecord(db, {
    wid,
    cuid: unit,
    status: 7,
    agent: "Claude Code",
    target: "count:output-0",
    ...seed,
  });
}

function Notice({ workflowId, user }: { workflowId: number; user: TestUser }) {
  const agents = useAgentExecutions(workflowId, undefined, user.uid, user === admin);
  return (
    <ExecutionApprovalNotice
      agents={agents}
      operatorNames={{ count: "Count by island" }}
      unitNames={user === admin ? { [unit]: "Small unit" } : {}}
    />
  );
}

/** Opens what the canvas of a workflow says of the executions that wait: for the admin, who alone may change it. */
const open = (workflowId: number, user: TestUser = admin) =>
  renderWithProviders(
    <Notice
      workflowId={workflowId}
      user={user}
    />,
    { signedIn: signedInUserFor(user) }
  );

const workflow = () => addWorkflow(db, { name: "Penguins", grants: [{ uid: reader.uid, privilege: "READ" }] }).wid;
const cards = () => screen.queryAllByRole("group", { name: "An execution waits for approval" });
const card = () => screen.findByRole("group", { name: "An execution waits for approval" });

describe("an execution that waits for approval", () => {
  it("says which agent asks for it, for whom, up to which result and where, and starts once it is approved", async () => {
    const wid = workflow();
    const started: number[] = [];
    const waiting = addWaiting(wid);
    waiting.start = () => started.push(waiting.eid);
    const { user } = open(wid);

    expect(await card()).toHaveTextContent("Claude Code asks to execute this workflow");
    expect(await card()).toHaveTextContent("For texera, up to the result of Count by island, on Small unit.");
    await user.click(within(await card()).getByRole("button", { name: "Approve" }));

    await waitFor(() => expect(cards()).toEqual([]));
    expect(started).toEqual([waiting.eid]);
  });

  it("ends once it is declined, and says who declined it", async () => {
    const wid = workflow();
    const waiting = addWaiting(wid, { target: null });
    const { user } = open(wid);

    expect(await card()).toHaveTextContent("For texera, all of it, on Small unit.");
    await user.click(within(await card()).getByRole("button", { name: "Decline" }));

    await waitFor(() => expect(cards()).toEqual([]));
    expect(waiting).toMatchObject({ status: 5, reason: "declined by texera", awaitsApproval: true });
  });

  it("is not approved while another execution is under way on its unit, but can be declined", async () => {
    const wid = workflow();
    addExecutionRecord(db, { wid, cuid: unit, status: 1 });
    addWaiting(wid);
    open(wid);

    expect(within(await card()).getByRole("button", { name: "Approve" })).toBeDisabled();
    expect(within(await card()).getByRole("button", { name: "Decline" })).toBeEnabled();
    expect(await card()).toHaveTextContent("This one can be approved once that has ended.");
  });

  it("can be approved while the workflow is under way on another unit", async () => {
    const wid = workflow();
    addExecutionRecord(db, { wid, cuid: unit + 1, status: 1 });
    addWaiting(wid);
    open(wid);

    expect(within(await card()).getByRole("button", { name: "Approve" })).toBeEnabled();
  });

  it("says whom it is up to, to someone who may only view the workflow and whom it was not asked for", async () => {
    const wid = workflow();
    addWaiting(wid);
    open(wid, reader);

    // The unit is not theirs either: it has no name for them.
    expect(await card()).toHaveTextContent(`on computing unit ${unit}.`);
    expect(await card()).toHaveTextContent("It is up to texera, or to someone who may change the workflow.");
    for (const button of within(await card()).getAllByRole("button")) expect(button).toBeDisabled();
  });

  it("is up to the person it was asked for, who may only view the workflow", async () => {
    const wid = workflow();
    const waiting = addWaiting(wid, { uid: reader.uid });
    const { user } = open(wid, reader);

    await user.click(within(await card()).getByRole("button", { name: "Decline" }));

    await waitFor(() => expect(waiting.reason).toBe(`declined by ${reader.name}`));
  });

  it("says why an answer was not taken, as when someone else was first, until that is closed", async () => {
    const wid = workflow();
    const waiting = addWaiting(wid);
    const { user } = open(wid);
    const approve = within(await card()).getByRole("button", { name: "Approve" });
    Object.assign(waiting, { status: 5, reason: "declined by someone else" });

    await user.click(approve);

    expect(await screen.findByRole("alert")).toHaveTextContent(`Execution ${waiting.eid} does not wait for approval.`);
    await waitFor(() => expect(cards()).toEqual([]));
    await user.click(screen.getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("names an operation that is no longer on the workflow by its id, and shows one of each agent", async () => {
    const wid = workflow();
    addWaiting(wid, { target: "gone:output-0" });
    addWaiting(wid, { agent: "Texera Agent" });
    open(wid);

    await waitFor(() => expect(cards()).toHaveLength(2));
    expect(cards().map(each => within(each).getByText(/asks to execute/).textContent)).toEqual([
      "Texera Agent asks to execute this workflow",
      "Claude Code asks to execute this workflow",
    ]);
    expect(cards()[1]).toHaveTextContent("up to the result of gone");
  });
});
