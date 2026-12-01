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

import { describe, expect, it } from "vitest";
import { ApiError } from "@/lib/api-client";
import { admin as bob, reader as alice } from "@/testing/fixtures";
import { db } from "@/testing/mock-api";
import { addWorkflow } from "@/testing/mock-api/workflow";
import { signInAs } from "@/testing/session";
import {
  createConversation,
  deleteConversation,
  findUser,
  getResourceOfKind,
  grantAccess,
  kindPath,
  listAccess,
  listConversations,
  listResources,
  revokeAccess,
  updateResource,
} from "./catalog";

// The sharing of a chat with what the chat made, played through the client generated from the contract against the
// fake catalog, step for step as the service's own test plays it over HTTP (CatalogApiSpec.scala, "Sharing a chat").
// It holds the fake backend to the service, and the client to the way the app sets it up.

/** The status and the message a call is refused with. */
async function refusalOf(call: Promise<unknown>) {
  const error = await call.then(
    () => undefined,
    (failed: unknown) => failed
  );
  expect(error).toBeInstanceOf(ApiError);
  const { status, message } = error as ApiError;
  return { status, message };
}

const rids = (page: { items: { rid: number }[] }) => page.items.map(item => item.rid);

describe("the catalog", () => {
  it("names a kind in a path by its plural", () => {
    expect((["workflow", "dataset", "model", "computing-unit", "conversation"] as const).map(kindPath)).toEqual([
      "workflows",
      "datasets",
      "models",
      "computing-units",
      "conversations",
    ]);
  });

  it("refuses a caller who is not signed in", async () => {
    expect((await refusalOf(listConversations({ throwOnError: true }))).status).toBe(401);
  });

  it("shares the workflow a chat made by sharing the chat, at the chat's level, and takes it back with the chat", async () => {
    signInAs(bob);
    const { data: chat } = await createConversation({ body: { modelType: "claude-haiku-5.5" }, throwOnError: true });
    expect(chat).toMatchObject({
      kind: "conversation",
      name: "New chat",
      accessLevel: "OWN",
      owner: { name: bob.name },
      messageCount: 0,
    });
    expect(chat.workflow).toBeUndefined();
    // The workflow as its own service makes one, for the chat: made in it.
    const { wid } = addWorkflow(db, { name: "Neuron count", ownerUid: bob.uid, createdIn: chat.rid });
    db.conversations[0].wid = wid;
    const theChat = { kind: "conversations", rid: chat.rid } as const;
    const theWorkflow = { kind: "workflows", rid: wid } as const;

    // Before the share Alice has neither.
    signInAs(alice);
    expect(rids((await listConversations({ throwOnError: true })).data)).toEqual([]);
    expect(rids((await listResources({ path: { kind: "workflows" }, throwOnError: true })).data)).toEqual([]);
    expect(await refusalOf(getResourceOfKind({ path: theChat, throwOnError: true }))).toEqual({
      status: 404,
      message: `No resource ${chat.rid}.`,
    });
    expect((await refusalOf(getResourceOfKind({ path: theWorkflow, throwOnError: true }))).status).toBe(404);

    // Bob shares the chat by Alice's email, and nothing else.
    signInAs(bob);
    const { data: found } = await findUser({ query: { email: alice.email }, throwOnError: true });
    expect(found).toEqual({ uid: alice.uid, name: alice.name, email: alice.email });
    const { data: entry } = await grantAccess({
      path: { ...theChat, uid: found.uid },
      body: { privilege: "WRITE" },
      throwOnError: true,
    });
    expect(entry).toEqual({ user: found, privilege: "WRITE" });

    // Alice now has the chat, and the workflow through it.
    signInAs(alice);
    const { data: chats } = await listConversations({ throwOnError: true });
    expect(chats.items).toEqual([
      expect.objectContaining({
        rid: chat.rid,
        accessLevel: "WRITE",
        owner: expect.objectContaining({ name: bob.name }) as unknown,
        modelType: "claude-haiku-5.5",
        workflow: { rid: wid, kind: "workflow", name: "Neuron count" },
      }),
    ]);
    const { data: workflows } = await listResources({ path: { kind: "workflows" }, throwOnError: true });
    expect(workflows.items).toEqual([
      expect.objectContaining({
        rid: wid,
        accessLevel: "WRITE",
        sharedThrough: expect.objectContaining({ rid: chat.rid }) as unknown,
        createdIn: expect.objectContaining({ kind: "conversation" }) as unknown,
      }),
    ]);
    expect(rids((await listConversations({ query: { workflow: wid }, throwOnError: true })).data)).toEqual([chat.rid]);
    expect(
      rids((await listResources({ path: { kind: "workflows" }, query: { shared: true }, throwOnError: true })).data)
    ).toEqual([wid]);

    // The share dialog says what follows the chat, and the workflow says what it follows.
    signInAs(bob);
    const { data: chatAccess } = await listAccess({ path: theChat, throwOnError: true });
    expect(chatAccess).toMatchObject({
      owner: { name: bob.name },
      isPublic: false,
      entries: [{ user: { name: alice.name }, privilege: "WRITE" }],
      follows: [{ rid: wid, kind: "workflow", name: "Neuron count" }],
    });
    signInAs(alice);
    const { data: workflowAccess } = await listAccess({ path: theWorkflow, throwOnError: true });
    expect(workflowAccess).toMatchObject({ through: { rid: chat.rid }, entries: [] });

    // She owns neither: she deletes no chat and makes no workflow public, and with the chat's level she renames it.
    expect(await refusalOf(deleteConversation({ path: { rid: chat.rid }, throwOnError: true }))).toEqual({
      status: 403,
      message: "You need to own access to the conversation New chat.",
    });
    expect(
      (await refusalOf(updateResource({ path: theWorkflow, body: { isPublic: true }, throwOnError: true }))).status
    ).toBe(403);
    const { data: renamed } = await updateResource({
      path: theWorkflow,
      body: { name: "Neurons by region" },
      throwOnError: true,
    });
    expect(renamed.name).toBe("Neurons by region");

    // Bob takes the chat back: the workflow goes with it.
    signInAs(bob);
    await revokeAccess({ path: { ...theChat, uid: alice.uid }, throwOnError: true });
    signInAs(alice);
    expect(rids((await listResources({ path: { kind: "workflows" }, throwOnError: true })).data)).toEqual([]);
    expect((await refusalOf(getResourceOfKind({ path: theWorkflow, throwOnError: true }))).status).toBe(404);
    expect(rids((await listConversations({ throwOnError: true })).data)).toEqual([]);
  });

  it("lets a person give up their own share, and only a writer share", async () => {
    signInAs(bob);
    const { data: chat } = await createConversation({ body: { modelType: "claude-haiku-5.5" }, throwOnError: true });
    const theChat = { kind: "conversations", rid: chat.rid } as const;
    await grantAccess({ path: { ...theChat, uid: alice.uid }, body: { privilege: "READ" }, throwOnError: true });
    // The owner is not one of the people a resource is shared with.
    expect(
      await refusalOf(
        grantAccess({ path: { ...theChat, uid: bob.uid }, body: { privilege: "READ" }, throwOnError: true })
      )
    ).toEqual({ status: 400, message: "The owner already has every access to it." });

    // A reader opens the chat and cannot share it.
    signInAs(alice);
    expect((await getResourceOfKind({ path: theChat, throwOnError: true })).data.accessLevel).toBe("READ");
    expect(
      await refusalOf(grantAccess({ path: { ...theChat, uid: 3 }, body: { privilege: "READ" }, throwOnError: true }))
    ).toEqual({ status: 403, message: "You need edit access to the conversation New chat." });
    await revokeAccess({ path: { ...theChat, uid: alice.uid }, throwOnError: true });
    expect((await refusalOf(getResourceOfKind({ path: theChat, throwOnError: true }))).status).toBe(404);
  });

  it("does not hide the routes every kind has behind the routes of one kind", async () => {
    signInAs(bob);
    const { data: chat } = await createConversation({ body: { modelType: "claude-haiku-5.5" }, throwOnError: true });
    const { wid } = addWorkflow(db, { name: "w", ownerUid: bob.uid });

    expect(
      (await listAccess({ path: { kind: "conversations", rid: chat.rid }, throwOnError: true })).data.isPublic
    ).toBe(false);
    expect((await getResourceOfKind({ path: { kind: "workflows", rid: wid }, throwOnError: true })).data.kind).toBe(
      "workflow"
    );
    // A chat's id is not a workflow's.
    expect(
      (await refusalOf(getResourceOfKind({ path: { kind: "workflows", rid: chat.rid }, throwOnError: true }))).status
    ).toBe(404);
    // A public workflow is anyone's to read, and in nobody else's list.
    await updateResource({
      path: { kind: "workflows", rid: wid },
      body: { isPublic: true, description: "counts neurons" },
      throwOnError: true,
    });
    signInAs(alice);
    expect((await getResourceOfKind({ path: { kind: "workflows", rid: wid }, throwOnError: true })).data).toMatchObject(
      {
        accessLevel: "READ",
        isPublic: true,
        description: "counts neurons",
      }
    );
    expect(rids((await listResources({ path: { kind: "workflows" }, throwOnError: true })).data)).toEqual([]);
    // A chat is deleted by the catalog, with its messages.
    signInAs(bob);
    await deleteConversation({ path: { rid: chat.rid }, throwOnError: true });
    expect(
      (await refusalOf(getResourceOfKind({ path: { kind: "conversations", rid: chat.rid }, throwOnError: true })))
        .status
    ).toBe(404);
  });
});
