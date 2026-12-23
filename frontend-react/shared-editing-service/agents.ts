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

// The agents at work on workflows, as those in each workflow's room see them (design/workflow-graph.md, "Step 5"). A
// person is in a room by the page they have open. An agent has none: it reads the workflow, changes it and executes it
// over HTTP. So the service tells the room about it, by its name and whom it works for: at the operations it wrote
// last, from its first request on until a while after its last one. Two agents are two of those at work, and so are the
// same agent working for two people.

import type { Document } from "@hocuspocus/server";
import { applyAwarenessUpdate, Awareness, encodeAwarenessUpdate } from "y-protocols/awareness";
import * as Y from "yjs";
import { readToken } from "@/lib/sign-in";
import { enteringPresence, type Presence } from "@/lib/workflow/presence";

/** An agent in a room: what it tells the others, and the timer that has it leave. */
interface Present {
  room: string;
  awareness: Awareness;
  leaving?: NodeJS.Timeout;
}

export class AgentsAtWork {
  private readonly documentOf: (room: string) => Document | undefined;
  private readonly stayMs: number;
  /** Each agent in a room, by the room, the agent's name and the person it works for. */
  private readonly present = new Map<string, Present>();

  /**
   * @param documentOf the document of a room, while the room is open
   * @param stayMs     how long an agent stays in a room after its last request about the workflow
   */
  constructor(documentOf: (room: string) => Document | undefined, stayMs: number) {
    this.documentOf = documentOf;
    this.stayMs = stayMs;
  }

  /**
   * Has those in a room see an agent there, which works for the person whose token it is: at the operations it wrote
   * just now, by their ids, or else where it was.
   */
  see(room: string, agent: string, token: string, wrote: string[] = []): void {
    const person = readToken(token);
    const key = JSON.stringify([room, agent, person?.userId]);
    const present = this.present.get(key) ?? this.enter(key, room, agent, person?.name);
    clearTimeout(present.leaving);
    present.leaving = setTimeout(() => this.leave(key), this.stayMs);
    present.leaving.unref();
    if (wrote.length > 0) present.awareness.setLocalStateField("selection", wrote);
  }

  /** Tells a room that is just opened of the agents at work there. */
  tell(document: Document): void {
    for (const { room, awareness } of this.present.values()) if (room === document.name) tellOf(document, awareness);
  }

  /** Has every agent leave, as when the service stops. */
  leaveAll(): void {
    for (const key of [...this.present.keys()]) this.leave(key);
  }

  private enter(key: string, room: string, agent: string, worksFor: string | undefined): Present {
    const awareness = new Awareness(new Y.Doc());
    // Whatever changes of it is told to the room as it is open then: that it is still here too, which everyone in a
    // room has to say again now and then, and at last that it has left.
    awareness.on("update", () => {
      const document = this.documentOf(room);
      if (document) tellOf(document, awareness);
    });
    awareness.setLocalState({ ...enteringPresence(awareness.clientID, agent), worksFor } satisfies Presence);
    const present: Present = { room, awareness };
    this.present.set(key, present);
    return present;
  }

  private leave(key: string): void {
    const present = this.present.get(key);
    this.present.delete(key);
    clearTimeout(present?.leaving);
    present?.awareness.doc.destroy();
  }
}

/** Tells those in a room what an agent's own presence says, as if it were connected. */
function tellOf(document: Document, awareness: Awareness): void {
  applyAwarenessUpdate(document.awareness, encodeAwarenessUpdate(awareness, [awareness.clientID]), awareness);
}
