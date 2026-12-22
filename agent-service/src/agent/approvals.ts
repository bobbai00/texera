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

// What the agent asks a person before it makes or changes something of theirs, and the mode that says whether it
// asks. In manual mode a tool that makes or changes something waits here for the person's pick before it does
// anything. In auto mode nothing is asked: the first option, which is what the agent would do, is taken at once.

import type { AgentMode, Approval } from "../types/chat";

/** What is asked of the person, before it is named for them to answer. */
export type Asked = Omit<Approval, "id">;

/** The options of a plain approval: to go on, or not. */
export const APPROVE_OR_DECLINE: Approval["options"] = [{ label: "Approve" }, { label: "Decline" }];

/** The person's pick: the place of the option among the options, and who picked it. */
export interface Picked {
  option: number;
  /** The uid of whoever picked it: none where nothing was asked, as in auto mode. */
  by?: number;
}

/** Who approved what the agent goes on with: no one where nothing was asked, as in auto mode. */
export interface Approved {
  by?: number;
}

export class Approvals {
  private current: AgentMode = "auto";
  private waiting: { approval: Approval; pick: (picked: Picked) => void } | undefined;
  /** The question before, which the next one waits for: one thing is asked at a time. */
  private last: Promise<unknown> = Promise.resolve();
  private count = 0;
  /** Told whenever what the person is waited on for changes. */
  onChange: (() => void) | undefined;

  get mode(): AgentMode {
    return this.current;
  }

  /** What the person is waited on for now. */
  get asking(): Approval | undefined {
    return this.waiting?.approval;
  }

  /** The mode from here on. Auto takes what is waited for: its first option. */
  setMode(mode: AgentMode): void {
    this.current = mode;
    if (mode === "auto") this.waiting?.pick({ option: 0 });
  }

  /**
   * In manual mode, asks the person and waits for their pick. In auto mode asks nothing.
   *
   * @param asked what to ask, or what makes it, which is called only when the person is asked
   * @param signal ends the wait, as when the answer is stopped: the wait then fails with the signal's reason
   * @returns the pick: the first option, by no one, where nothing is asked
   */
  ask(asked: Asked | (() => Promise<Asked>), signal?: AbortSignal): Promise<Picked> {
    // Asked each time: the person may switch while a question is made, or while another is waited for.
    const auto = () => this.current === "auto";
    const answer = this.last.then(async (): Promise<Picked> => {
      if (auto()) return { option: 0 };
      signal?.throwIfAborted();
      const made = typeof asked === "function" ? await asked() : asked;
      if (auto()) return { option: 0 };
      return new Promise<Picked>((resolve, reject) => {
        const over = () => {
          signal?.removeEventListener("abort", stopped);
          this.waiting = undefined;
          this.onChange?.();
        };
        const stopped = () => {
          over();
          reject(signal?.reason ?? new Error("The answer was stopped."));
        };
        signal?.addEventListener("abort", stopped, { once: true });
        this.waiting = {
          approval: { id: `ask-${++this.count}`, ...made },
          pick: picked => {
            over();
            resolve(picked);
          },
        };
        this.onChange?.();
      });
    });
    this.last = answer.catch(() => undefined);
    return answer;
  }

  /**
   * Takes a person's pick of what is waited for.
   *
   * @param by the uid of whoever picked
   * @returns whether it was taken: it names what is waited for now, and one of its options
   */
  decide(id: string, option: number, by?: number): boolean {
    const waiting = this.waiting;
    if (!waiting || waiting.approval.id !== id) return false;
    if (!Number.isInteger(option) || option < 0 || option >= waiting.approval.options.length) return false;
    waiting.pick({ option, ...(by !== undefined && { by }) });
    return true;
  }
}
