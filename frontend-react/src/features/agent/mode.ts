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

// The mode the person works with the agent in: whether it waits for them before it makes, shares or executes something.
// It is theirs to choose, in every chat alike, and this browser keeps it for the next time. It goes with each message
// they send, and a change of it reaches the answer under way (chat-client.ts).

import { useSyncExternalStore } from "react";
import type { AgentMode } from "./protocol";

const key = "texera.agent.mode";
const listeners = new Set<() => void>();

/** The mode the person works in: manual until they choose auto, and in a browser that keeps nothing. */
export function agentMode(): AgentMode {
  try {
    return localStorage.getItem(key) === "auto" ? "auto" : "manual";
  } catch {
    return "manual";
  }
}

/** Changes the mode, here and for the next time. */
export function setAgentMode(mode: AgentMode): void {
  if (mode === agentMode()) return;
  try {
    localStorage.setItem(key, mode);
  } catch {
    // A browser that keeps nothing stays in manual mode.
  }
  for (const listener of listeners) listener();
}

/** Calls listener whenever the mode changes. */
export function subscribeAgentMode(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The mode the person works in, and what changes it. */
export function useAgentMode() {
  return [useSyncExternalStore(subscribeAgentMode, agentMode), setAgentMode] as const;
}
