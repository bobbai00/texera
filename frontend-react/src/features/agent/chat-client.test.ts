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

import { waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { signInWith } from "@/lib/sign-in";
import { admin, reader, type TestUser } from "@/testing/fixtures";
import { db } from "@/testing/mock-api";
import { addChat, cutOff, readOnly } from "@/testing/mock-api/agent";
import { signedInUserFor, signInAs } from "@/testing/sign-in";
import { ChatClient } from "./chat-client";

// A chat's socket against the fake Agent Service, which asks the catalog who may read the chat and who may write in
// it, each time something is asked of the chat, as the real service does.

const open: ChatClient[] = [];
afterEach(() => {
  for (const client of open.splice(0)) client.close();
  vi.useRealTimers();
});

/** Opens the chat of this id as a user, and waits until the service has told the chat or said why it does not. */
async function openAs(user: TestUser, chatId: number): Promise<ChatClient> {
  signInAs(user);
  const client = new ChatClient(chatId);
  open.push(client);
  client.connect();
  await waitFor(() => expect(client.snapshot().chat ?? client.snapshot().problem).toBeDefined());
  return client;
}

/** The grants of a chat, which a test changes as its owner would at the catalog. */
const grantsOf = (chatId: number) => db.resources.find(each => each.id === chatId)!;

describe("ChatClient", () => {
  it("opens the socket of the chat's conversation, by its id, and is told the chat with what the user may do in it", async () => {
    const chat = addChat(db, { by: admin, title: "Screening", grants: [{ uid: reader.uid, privilege: "READ" }] });

    const owner = await openAs(admin, chat.id);
    const watcher = await openAs(reader, chat.id);

    expect(owner.snapshot()).toMatchObject({ connected: true, refused: false });
    expect(owner.snapshot().chat).toMatchObject({
      id: chat.id,
      title: "Screening",
      createdBy: { uid: admin.uid, name: admin.name },
      state: "AVAILABLE",
      accessLevel: "OWN",
    });
    expect(watcher.snapshot().chat).toMatchObject({ id: chat.id, accessLevel: "READ" });
  });

  it("is told the chat again, named by its first message, after the message itself", async () => {
    const chat = addChat(db, { by: admin, grants: [{ uid: reader.uid, privilege: "WRITE" }] });
    const owner = await openAs(admin, chat.id);
    const other = await openAs(reader, chat.id);
    expect(owner.snapshot().chat?.title).toBe("New chat");
    /** What the owner's socket held each time it was told something: the chat's name, and how many steps. */
    const told: [string | undefined, number][] = [];
    owner.subscribe(() => told.push([owner.snapshot().chat?.title, owner.snapshot().steps.length]));

    other.say("How many neurons are there in this mouse brain, and which brain region has the most?");

    const named = "How many neurons are there in this mouse brain, and which…";
    await waitFor(() => expect(owner.snapshot().chat?.title).toBe(named));
    // The agent was answering under the chat's old name before the message was told, and the name came after it.
    expect(told.find(([title]) => title === named)?.[1]).toBeGreaterThan(0);
    expect(told.at(0)).toEqual(["New chat", 0]);
    expect(other.snapshot().chat).toMatchObject({ title: named, accessLevel: "WRITE" });
    expect(db.conversations[0]).toMatchObject({ name: named, messageCount: 1 });
    // The message is its writer's, for both.
    await waitFor(() => expect(owner.snapshot().steps.at(0)?.author).toEqual({ uid: reader.uid, name: reader.name }));
  });

  it("keeps the name someone gave the chat, whatever is said in it next", async () => {
    const chat = addChat(db, { by: admin, title: "Neurons by region" });
    const owner = await openAs(admin, chat.id);

    owner.say("And the other brain?");

    await waitFor(() => expect(owner.snapshot().steps).not.toEqual([]));
    await waitFor(() => expect(owner.snapshot().chat?.state).toBe("AVAILABLE"));
    expect(owner.snapshot().chat?.title).toBe("Neurons by region");
  });

  it("is told why when someone who may only read the chat writes in it or stops its agent, and stays", async () => {
    const chat = addChat(db, { by: admin, grants: [{ uid: reader.uid, privilege: "READ" }] });
    const watcher = await openAs(reader, chat.id);

    watcher.say("Let me in");

    await waitFor(() => expect(watcher.snapshot().problem).toBe(readOnly));
    expect(watcher.snapshot()).toMatchObject({ connected: true, refused: false, steps: [] });
    expect(db.conversations[0].messageCount).toBe(0);

    // Stopping the agent is checked as a message is: it is not a reader's to do either.
    db.agent.stepMs = 200;
    const owner = await openAs(admin, chat.id);
    owner.say("Count slowly");
    await waitFor(() => expect(watcher.snapshot().chat?.state).toBe("GENERATING"));
    signInAs(reader);
    watcher.stop();
    await waitFor(() => expect(watcher.snapshot().problem).toBe(readOnly));
    expect(chat.state).toBe("GENERATING");
    expect(watcher.snapshot().connected).toBe(true);
  });

  it("takes what the user may do from every time the chat is told, as when their share changes while it is open", async () => {
    const chat = addChat(db, { by: admin, grants: [{ uid: reader.uid, privilege: "READ" }] });
    const other = await openAs(reader, chat.id);
    expect(other.snapshot().chat?.accessLevel).toBe("READ");

    // The owner lets them write: the service finds out when they next ask something, and tells them alone.
    grantsOf(chat.id).grants = [{ uid: reader.uid, privilege: "WRITE" }];
    other.say("Now I may");

    await waitFor(() => expect(other.snapshot().chat?.accessLevel).toBe("WRITE"));
    await waitFor(() => expect(other.snapshot().steps.at(0)).toMatchObject({ content: "Now I may" }));
    await waitFor(() => expect(other.snapshot().chat?.state).toBe("AVAILABLE"));

    // And takes it back again: their next message is refused, and they are told that they only read now.
    grantsOf(chat.id).grants = [{ uid: reader.uid, privilege: "READ" }];
    other.say("Still here?");

    await waitFor(() => expect(other.snapshot().problem).toBe(readOnly));
    expect(other.snapshot().chat?.accessLevel).toBe("READ");
    expect(other.snapshot().connected).toBe(true);
  });

  it("is refused a chat that is not shared with the user, as one there is not, and does not ask again", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ["setTimeout", "clearTimeout"] });
    const chat = addChat(db, { by: admin, title: "Private" });
    const sockets = vi.spyOn(window, "WebSocket");

    const stranger = await openAs(reader, chat.id);
    const nowhere = await openAs(reader, 4040);

    for (const client of [stranger, nowhere]) {
      await waitFor(() => expect(client.snapshot().refused).toBe(true));
      expect(client.snapshot()).toMatchObject({ connected: false, steps: [] });
      expect(client.snapshot().chat).toBeUndefined();
      // The service's word of why comes before it closes the socket.
      expect(client.snapshot().problem).toBe("There is no such chat.");
    }
    // However long it waits, the same token is not tried again.
    await vi.advanceTimersByTimeAsync(10_000);
    expect(sockets).toHaveBeenCalledTimes(2);
    sockets.mockRestore();
  });

  it("opens a refused chat again once the sign-in has another token, and not for the same one", async () => {
    const chat = addChat(db, { by: admin, title: "Private" });
    const stranger = await openAs(reader, chat.id);
    await waitFor(() => expect(stranger.snapshot().refused).toBe(true));

    // The owner shares the chat, and the sign-in is told its own token again: nothing is asked for that.
    grantsOf(chat.id).grants = [{ uid: reader.uid, privilege: "READ" }];
    signInWith(localStorage.getItem("access_token")!);
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(stranger.snapshot().refused).toBe(true);

    // They sign in anew, which gives the sign-in another token.
    signInWith(signedInUserFor(reader, { expiresAt: Date.now() + 3_600_000 }).token);

    await waitFor(() => expect(stranger.snapshot().chat).toMatchObject({ title: "Private", accessLevel: "READ" }));
    expect(stranger.snapshot()).toMatchObject({ connected: true, refused: false });
    // What was said of the refusal is over.
    expect(stranger.snapshot().problem).toBeUndefined();
  });

  it("is told and let go when the chat is gone by the time something is asked of it", async () => {
    const chat = addChat(db, { by: admin, grants: [{ uid: reader.uid, privilege: "WRITE" }] });
    const other = await openAs(reader, chat.id);

    // The owner takes the chat back.
    grantsOf(chat.id).grants = [];
    other.say("Still here?");

    await waitFor(() => expect(other.snapshot().refused).toBe(true));
    expect(other.snapshot()).toMatchObject({ connected: false, problem: "There is no such chat." });
  });

  it("opens the socket again a little later when the service could not open the chat for a reason that may pass", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ["setTimeout", "clearTimeout"] });
    const chat = addChat(db, { by: admin, title: "Screening" });
    db.agent.catalogDown = true;

    const owner = await openAs(admin, chat.id);

    // The service says why and closes the socket as one that failed: that is no refusal.
    await waitFor(() => expect(owner.snapshot().connected).toBe(false));
    expect(owner.snapshot()).toMatchObject({ refused: false, problem: "The catalog could not be reached." });
    expect(owner.snapshot().chat).toBeUndefined();

    db.agent.catalogDown = false;
    await vi.advanceTimersByTimeAsync(3_000);

    await waitFor(() => expect(owner.snapshot().chat?.title).toBe("Screening"));
    expect(owner.snapshot()).toMatchObject({ connected: true, refused: false });
    expect(owner.snapshot().problem).toBeUndefined();
  });

  it("stays in a chat whose service cannot ask the catalog when something is asked of it, and is told why", async () => {
    const chat = addChat(db, { by: admin });
    const owner = await openAs(admin, chat.id);

    db.agent.catalogDown = true;
    owner.say("Hello?");

    await waitFor(() => expect(owner.snapshot().problem).toBe("The catalog could not be reached."));
    expect(owner.snapshot()).toMatchObject({ connected: true, refused: false, steps: [] });
  });

  it("takes the whole chat anew when it is told again on an open socket, and keeps what was just said of why", async () => {
    const chat = addChat(db, { by: admin });
    db.agent.answer = () => [{ content: "Let me look" }];
    db.agent.stopsWith = "Someone else wrote in this chat while the agent was answering, so the answer stops here.";
    const owner = await openAs(admin, chat.id);

    owner.say("How many neurons are there?");

    // The answer stopped without an end: the chat is told anew, with a last step that says the answer was cut off.
    await waitFor(() => expect(owner.snapshot().steps.at(-1)?.id).toMatch(/-cut-off$/));
    const { steps, problem, chat: told } = owner.snapshot();
    expect(steps.map(({ role, content, isEnd }) => [role, content, isEnd])).toEqual([
      ["user", "How many neurons are there?", true],
      ["agent", "Let me look", false],
      ["agent", cutOff, true],
    ]);
    // No step is there twice: what the socket held was replaced, not added to.
    expect(new Set(steps.map(step => step.id)).size).toBe(steps.length);
    expect(problem).toBe(db.agent.stopsWith);
    await waitFor(() => expect(owner.snapshot().chat?.state).toBe("AVAILABLE"));
    expect(told?.id).toBe(chat.id);
  });
});
