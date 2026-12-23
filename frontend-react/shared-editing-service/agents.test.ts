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

import { describe, expect, it, onTestFinished, vi } from "vitest";
import type { WorkflowEdit } from "@/lib/contract/gen/types.gen";
import { WorkflowDocument } from "@/lib/workflow/document";
import { WorkflowRoom } from "@/lib/workflow/room";
import { admin, reader, type TestUser } from "@/testing/fixtures";
import { db } from "@/testing/mock-api";
import { askSharedEditing, startSharedEditing } from "@/testing/mock-api/shared-editing";
import { addWorkflow } from "@/testing/mock-api/workflow";
import { signedInUserFor, signInAs } from "@/testing/sign-in";
import { operation, read, workflowContent } from "@/testing/workflow";

// An agent at work on a workflow is seen by whoever is in its room, though all it does is ask over HTTP: here the
// service is asked as an agent asks it, and the person in the room is there with the app's own WorkflowRoom.

const content = workflowContent([operation("Limit", "limit"), operation("Sort", "sort")], [read("limit", "sort")]);

const workflow = () =>
  addWorkflow(db, { name: "Heavy penguins", content, grants: [{ uid: reader.uid, privilege: "WRITE" }] }).wid;

/** Someone who opens a workflow, and leaves it when the test ends. */
async function open(user: TestUser, workflowId: number) {
  signInAs(user);
  const room = new WorkflowRoom(new WorkflowDocument(), workflowId, user.name);
  onTestFinished(() => room.leave());
  room.enter();
  await vi.waitFor(() => expect(room.state().entry).toBe("entered"));
  /** Everyone else in the room, each with whom they work for. */
  const others = () => room.state().collaborators.map(({ name, worksFor }) => [name, worksFor]);
  return { room, others };
}

/** An agent of a user's reads a workflow, or makes a batch of changes to it. */
const agentAsks = (agent: string, user: TestUser, wid: number, batch?: WorkflowEdit) =>
  askSharedEditing({
    method: batch ? "PATCH" : "GET",
    path: `/rooms/${wid}/graph`,
    authorization: `Bearer ${signedInUserFor(user).token}`,
    agent: { name: agent, mode: "manual" },
    ...(batch && { body: JSON.stringify(batch) }),
  });

describe("an agent at work on a workflow", () => {
  it("is seen in the room from its first request on, by its name and whom it works for", async () => {
    const wid = workflow();
    const ada = await open(admin, wid);
    expect(ada.others()).toEqual([]);

    await agentAsks("Claude Code", reader, wid);

    await vi.waitFor(() => expect(ada.others()).toEqual([["Claude Code", reader.name]]));
    // A request that no agent makes is a person's own, whose page is what shows them.
    await askSharedEditing({
      method: "GET",
      path: `/rooms/${wid}/graph`,
      authorization: `Bearer ${signedInUserFor(reader).token}`,
    });
    expect(ada.others()).toHaveLength(1);
  });

  it("is seen at the operations it wrote last, and has no pointer", async () => {
    const wid = workflow();
    const ada = await open(admin, wid);

    await agentAsks("Claude Code", admin, wid, { operations: [{ id: "sort", name: "Sort by mass" }] });

    await vi.waitFor(() => expect(ada.room.state().collaborators[0]?.selection).toEqual(["sort"]));
    expect(ada.room.state().collaborators[0].pointer).toBeUndefined();
    // Reading the workflow leaves it there.
    await agentAsks("Claude Code", admin, wid);
    expect(ada.room.state().collaborators[0].selection).toEqual(["sort"]);
  });

  it("is seen by someone who opens the workflow after it began", async () => {
    const wid = workflow();
    await agentAsks("Claude Code", admin, wid);

    const ada = await open(admin, wid);

    await vi.waitFor(() => expect(ada.others()).toEqual([["Claude Code", admin.name]]));
  });

  it("is one of several, by its name and by whom it works for", async () => {
    const wid = workflow();
    const ada = await open(admin, wid);

    await agentAsks("Claude Code", admin, wid);
    await agentAsks("Claude Code", reader, wid);
    await agentAsks("Texera Agent", admin, wid);
    await agentAsks("Claude Code", admin, wid);

    await vi.waitFor(() =>
      expect(ada.others().toSorted()).toEqual([
        ["Claude Code", reader.name],
        ["Claude Code", admin.name],
        ["Texera Agent", admin.name],
      ])
    );
  });

  it("leaves a while after its last request, and not while it goes on asking", async () => {
    startSharedEditing({ agentStaysMs: 120 });
    const wid = workflow();
    const ada = await open(admin, wid);

    for (let asked = 0; asked < 4; asked += 1) {
      await agentAsks("Claude Code", admin, wid);
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    expect(ada.others()).toHaveLength(1);

    await vi.waitFor(() => expect(ada.others()).toEqual([]));
  });

  it("is not seen on a workflow it may not open", async () => {
    const { wid } = addWorkflow(db, { name: "Own", content });
    const ada = await open(admin, wid);

    expect((await agentAsks("Claude Code", reader, wid)).status).toBeGreaterThanOrEqual(400);

    expect(ada.others()).toEqual([]);
  });
});
