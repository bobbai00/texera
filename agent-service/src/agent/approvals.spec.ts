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

import { describe, expect, test } from "bun:test";
import { APPROVE_OR_DECLINE, Approvals } from "./approvals";

const asked = { question: "Start a new workflow?", options: APPROVE_OR_DECLINE };
/** Lets what was asked reach the person: a question is made, and waited for, a step after it is asked. */
const settle = () => new Promise(resolve => setTimeout(resolve, 0));

describe("what the agent asks before it makes or changes something", () => {
  test("asks nothing in auto mode: the first option is taken, by no one, and no question is made", async () => {
    const approvals = new Approvals();
    let made = 0;

    const picked = await approvals.ask(async () => {
      made++;
      return asked;
    });

    expect(picked).toEqual({ option: 0 });
    expect(made).toBe(0);
    expect(approvals.asking).toBeUndefined();
  });

  test("waits in manual mode for a person's pick, which names what is asked and one of its options, with who picked", async () => {
    const approvals = new Approvals();
    approvals.setMode("manual");
    let told = 0;
    approvals.onChange = () => told++;

    const picked = approvals.ask(asked);
    await settle();

    const asking = approvals.asking!;
    expect(asking).toMatchObject(asked);
    expect(told).toBe(1);
    // A pick of something else, or of no option of it, is not taken.
    expect(approvals.decide("another", 0)).toBe(false);
    expect(approvals.decide(asking.id, 2)).toBe(false);
    expect(approvals.decide(asking.id, 1, 7)).toBe(true);
    expect(await picked).toEqual({ option: 1, by: 7 });
    expect(approvals.asking).toBeUndefined();
    expect(told).toBe(2);
    expect(approvals.decide(asking.id, 0)).toBe(false);
  });

  test("asks one thing at a time, in the order asked", async () => {
    const approvals = new Approvals();
    approvals.setMode("manual");

    const first = approvals.ask({ ...asked, question: "First?" });
    const second = approvals.ask({ ...asked, question: "Second?" });
    await settle();

    expect(approvals.asking?.question).toBe("First?");
    approvals.decide(approvals.asking!.id, 0);
    expect(await first).toEqual({ option: 0 });
    await settle();
    expect(approvals.asking?.question).toBe("Second?");
    approvals.decide(approvals.asking!.id, 1);
    expect(await second).toEqual({ option: 1 });
  });

  test("takes the first option of what is waited for, and of what is asked next, once the mode is auto", async () => {
    const approvals = new Approvals();
    approvals.setMode("manual");

    const waited = approvals.ask(asked);
    const next = approvals.ask(asked);
    await settle();
    approvals.setMode("auto");

    // No one picked it.
    expect(await waited).toEqual({ option: 0 });
    expect(await next).toEqual({ option: 0 });
    expect(approvals.asking).toBeUndefined();
  });

  test("ends the wait when the answer is stopped", async () => {
    const approvals = new Approvals();
    approvals.setMode("manual");
    const stop = new AbortController();

    const waited = approvals.ask(asked, stop.signal);
    await settle();
    stop.abort(new Error("stopped"));

    expect(waited).rejects.toThrow("stopped");
    expect(approvals.asking).toBeUndefined();
    // What is asked after a stop is still asked.
    const after = approvals.ask(asked);
    await settle();
    expect(approvals.decide(approvals.asking!.id, 0)).toBe(true);
    expect(await after).toEqual({ option: 0 });
  });
});
