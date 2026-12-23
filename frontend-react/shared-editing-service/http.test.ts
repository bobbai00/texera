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
import { askSharedEditing } from "@/testing/mock-api/shared-editing";
import { agentOf } from "./http";

describe("the agent a request says makes it", () => {
  it("is named by its header, and works in manual mode unless the request says auto", () => {
    expect(agentOf({})).toBeUndefined();
    expect(agentOf({ "texera-agent": " " })).toBeUndefined();
    expect(agentOf({ "texera-agent": "Claude Code" })).toEqual({ name: "Claude Code", mode: "manual" });
    expect(agentOf({ "texera-agent": "Claude Code", "texera-agent-mode": "auto" })?.mode).toBe("auto");
    expect(agentOf({ "texera-agent": "Claude Code", "texera-agent-mode": "Auto" })?.mode).toBe("manual");
    // The database keeps a name of 100 characters.
    expect(agentOf({ "texera-agent": "a".repeat(120) })?.name).toHaveLength(100);
  });

  it("answers a chat's message where the request names both the chat and the message", () => {
    const answering = (headers: Record<string, string>) => agentOf({ "texera-agent": "Texera Agent", ...headers });

    expect(answering({ "texera-conversation": "12", "texera-message": "4" })?.askedIn).toEqual({
      conversation: 12,
      seq: 4,
    });
    expect(answering({ "texera-conversation": "12" })).not.toHaveProperty("askedIn");
    expect(answering({ "texera-conversation": "12", "texera-message": "the last" })).not.toHaveProperty("askedIn");
  });
});

describe("the service's HTTP APIs", () => {
  it("say in the Texera API's shape that there is nothing at an address", async () => {
    expect(await askSharedEditing({ method: "GET", path: "/rooms/heavy-penguins/graph" })).toEqual({
      status: 404,
      body: { code: "not_found", message: "There is nothing at this address." },
    });
  });
});
