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

import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { env } from "../config/env";
import type { WorkflowContent } from "../types/workflow";
import { changeRoom, readRoom, roomsInUse, tellPresence } from "./room-api";

const TOKEN = "tok-123";
const content = (ids: string[]) =>
  ({
    operators: ids.map(operatorID => ({ operatorID })),
    operatorPositions: {},
    links: [],
    commentBoxes: [],
    settings: { dataTransferBatchSize: 400 },
  }) as unknown as WorkflowContent;

const settings = env as { SHARED_EDITING_ENDPOINT?: string };
let endpoint: string | undefined;

beforeEach(() => {
  endpoint = settings.SHARED_EDITING_ENDPOINT;
  settings.SHARED_EDITING_ENDPOINT = "http://rooms.test:1235";
});
afterEach(() => {
  settings.SHARED_EDITING_ENDPOINT = endpoint;
  mock.restore();
});

describe("roomsInUse", () => {
  test("says whether the deployment has a shared editing service", () => {
    expect(roomsInUse()).toBe(true);
    settings.SHARED_EDITING_ENDPOINT = undefined;
    expect(roomsInUse()).toBe(false);
  });
});

describe("readRoom", () => {
  test("asks for the workflow's room as the user, and gives what it holds", async () => {
    const held = { content: content(["op1"]), readonly: false };
    const fetchSpy = spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify(held)));

    expect(await readRoom(TOKEN, 7)).toEqual(held);

    const [url, init] = fetchSpy.mock.calls[0] as [URL, RequestInit];
    expect(String(url)).toBe("http://rooms.test:1235/rooms/7");
    expect(init.method).toBe("GET");
    expect(init.headers).toMatchObject({ Authorization: `Bearer ${TOKEN}` });
  });

  test("fails with what the service answered, as for a user who may not open the workflow", async () => {
    spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ error: "The backend answered 403 to /workflow/7." }), { status: 403 })
    );

    expect(readRoom(TOKEN, 7)).rejects.toThrow("The shared editing service answered 403: The backend answered 403");
  });
});

describe("changeRoom", () => {
  test("sends what the agent started from with what it made of it, and gives back what the room holds then", async () => {
    const merged = content(["op1", "op2", "theirs"]);
    const fetchSpy = spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify({ content: merged })));

    expect(await changeRoom(TOKEN, 7, content(["op1"]), content(["op1", "op2"]))).toEqual(merged);

    const [url, init] = fetchSpy.mock.calls[0] as [URL, RequestInit];
    expect(String(url)).toBe("http://rooms.test:1235/rooms/7/changes");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual({ base: content(["op1"]), content: content(["op1", "op2"]) });
  });

  test("fails when the room refuses the change, as for a user who may only look at the workflow", async () => {
    spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ error: "This user may only look at the workflow." }), { status: 403 })
    );

    expect(changeRoom(TOKEN, 7, content([]), content(["op1"]))).rejects.toThrow("may only look at the workflow");
  });
});

describe("tellPresence", () => {
  test("shows the agent in the room, and takes it out again with null", async () => {
    const fetchSpy = spyOn(globalThis, "fetch").mockImplementation((async () => new Response("{}")) as any);

    await tellPresence(TOKEN, 7, { name: "Texera Agent", selection: ["op1"], pointer: { x: 1, y: 2 } });
    await tellPresence(TOKEN, 7, null);

    const [[url, shown], [, gone]] = fetchSpy.mock.calls as [URL, RequestInit][];
    expect(String(url)).toBe("http://rooms.test:1235/rooms/7/presence");
    expect(shown.method).toBe("PUT");
    expect(JSON.parse(shown.body as string)).toEqual({
      name: "Texera Agent",
      selection: ["op1"],
      pointer: { x: 1, y: 2 },
    });
    expect(gone.body).toBe("null");
  });

  test("never fails the agent's work: a service that is away is only not told", async () => {
    spyOn(globalThis, "fetch").mockRejectedValue(new Error("connection refused"));

    expect(await tellPresence(TOKEN, 7, { name: "Texera Agent" })).toBeUndefined();
  });
});
