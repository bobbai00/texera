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

import { act, renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { Collaborator } from "@/lib/workflow/presence";
import { useFollowing } from "./use-following";

const grace: Collaborator = { clientId: 7, name: "Grace", color: 2, selection: ["scan"] };
const agentOf = (worksFor: string, selection: string[]): Collaborator => ({
  clientId: 8,
  name: "Claude Code",
  worksFor,
  color: 3,
  selection,
});

/** Whom Ada follows, while these are in the room with her. */
const followingOf = (collaborators: Collaborator[]) =>
  renderHook(({ others }) => useFollowing(others, "Ada"), { initialProps: { others: collaborators } });

describe("useFollowing", () => {
  it("follows no one of itself, but whom the user chose, while they are there", () => {
    const { result, rerender } = followingOf([grace]);
    expect(result.current.followed).toBeUndefined();

    act(() => result.current.follow(grace.clientId));
    expect(result.current.followed).toBe(grace);

    rerender({ others: [] });
    expect(result.current.followed).toBeUndefined();
  });

  it("follows the agent that works for the user as soon as it wrote something, and nobody else's", () => {
    const { result, rerender } = followingOf([agentOf("Grace", ["sort"])]);
    expect(result.current.followed).toBeUndefined();

    // Their own agent has only read the workflow yet: it has nothing to show.
    rerender({ others: [agentOf("Ada", [])] });
    expect(result.current.followed).toBeUndefined();

    const writing = agentOf("Ada", ["sort"]);
    rerender({ others: [grace, writing] });
    expect(result.current.followed).toBe(writing);

    act(() => result.current.follow(grace.clientId));
    expect(result.current.followed).toBe(grace);
  });

  it("does not follow the agent again once the user goes their own way, until it comes anew", () => {
    const { result, rerender } = followingOf([agentOf("Ada", ["sort"])]);

    act(() => result.current.goOwnWay());
    expect(result.current.followed).toBeUndefined();
    rerender({ others: [agentOf("Ada", ["filter"])] });
    expect(result.current.followed).toBeUndefined();

    rerender({ others: [] });
    const anew = agentOf("Ada", ["limit"]);
    rerender({ others: [anew] });
    expect(result.current.followed).toBe(anew);
  });
});
