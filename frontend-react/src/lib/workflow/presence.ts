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

// Who is at work on a workflow, as everyone in its room sees them. A person tells the others where they are from their
// own page (room.ts); an agent has no page, so the shared editing service tells it for the agent, by its name and
// whom it works for (shared-editing-service/agents.ts).

import type { Point } from "./model";

/** Someone at work on the workflow, as everyone in its room sees them: a person who has it open, or an agent. */
export interface Collaborator {
  /** Their document's id in the room. */
  clientId: number;
  name: string;
  /** For an agent, the name of the person it works for. A person works for nobody. */
  worksFor?: string;
  /** Which of the presence colors they are shown in, for everyone alike: 1 to 6. */
  color: number;
  /** The operators they have selected; for an agent, those it wrote last. */
  selection: string[];
  /** Where their pointer is on the canvas, in the canvas's own coordinates. An agent has none. */
  pointer?: Point;
  /** The operator whose code they have open. */
  code?: string;
  /**
   * The operator whose settings they are editing in its card: whoever began first holds it, and the others open it
   * only to read meanwhile (holds.ts).
   */
  editing?: Claim;
}

/** What someone at work is called where they are shown: an agent with whom it works for, as two people may use one. */
export const collaboratorName = ({ name, worksFor }: Pick<Collaborator, "name" | "worksFor">): string =>
  worksFor === undefined ? name : `${name}, for ${worksFor}`;

/**
 * What someone tells the others they are editing, their claim to it (holds.ts): an operator, and the moment they
 * began, by their own clock. Told again after their connection was away, a claim begins anew.
 */
export interface Claim {
  operatorId: string;
  since: number;
}

/** What each of them tells the others about themselves. */
export interface Presence extends Omit<Collaborator, "clientId" | "name" | "color"> {
  /** Read by the code editor, which shows it beside a person's cursor. */
  user: { name: string; color: string; colorLight: string };
}

const presenceColors = 6;

/** The color someone is shown in follows from their id, so that everyone sees them in the same one. */
const colorOf = (clientId: number): number => (clientId % presenceColors) + 1;

/** What someone whose document has this id tells the others as they enter, before they select or point at anything. */
export function enteringPresence(clientId: number, name: string): Presence {
  const color = `var(--presence-${colorOf(clientId)})`;
  return {
    user: { name, color, colorLight: `color-mix(in oklab, ${color} 30%, transparent)` },
    selection: [],
  };
}

/** Someone in the room, from what they tell the others. */
export function collaboratorOf(clientId: number, { user, ...where }: Presence): Collaborator {
  return { clientId, name: user.name, color: colorOf(clientId), ...where };
}
