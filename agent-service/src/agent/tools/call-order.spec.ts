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
import { CallOrder } from "./call-order";

/** A piece of work that ends when it is told to, and says when it starts and ends. */
function work(name: string, log: string[]) {
  let end!: (value: string) => void;
  const ended = new Promise<string>(resolve => {
    end = resolve;
  });
  return {
    start: () => {
      log.push(`${name} starts`);
      return ended.then(value => {
        log.push(`${name} ends`);
        return value;
      });
    },
    end: () => end(name),
  };
}

/** Lets everything that can go on without a new event go on. */
const settle = async () => {
  for (let turn = 0; turn < 10; turn++) await Promise.resolve();
};

describe("the order of a step's tool calls", () => {
  test("executes lookups at the same time", async () => {
    const order = new CallOrder();
    const log: string[] = [];
    const [a, b, c] = ["a", "b", "c"].map(name => work(name, log));
    for (const id of ["a", "b", "c"]) order.arrive(id, false);

    const all = Promise.all([
      order.run("a", false, a.start),
      order.run("b", false, b.start),
      order.run("c", false, c.start),
    ]);
    await settle();

    // None waits for another: all three have started before any has ended.
    expect(log).toEqual(["a starts", "b starts", "c starts"]);
    c.end();
    a.end();
    b.end();
    expect(await all).toEqual(["a", "b", "c"]);
  });

  test("executes a change alone, after every call written before it and before every call written after it", async () => {
    const order = new CallOrder();
    const log: string[] = [];
    const calls = {
      read1: work("read1", log),
      read2: work("read2", log),
      edit: work("edit", log),
      read3: work("read3", log),
    };
    // As the SDK tells them: in the order the model wrote them, before any is executed.
    order.arrive("read1", false);
    order.arrive("read2", false);
    order.arrive("edit", true);
    order.arrive("read3", false);

    // The SDK then starts every call at once, here in another order than they were written.
    const all = Promise.all([
      order.run("read3", false, calls.read3.start),
      order.run("edit", true, calls.edit.start),
      order.run("read2", false, calls.read2.start),
      order.run("read1", false, calls.read1.start),
    ]);
    await settle();
    expect(log).toEqual(["read2 starts", "read1 starts"]);

    calls.read1.end();
    await settle();
    // The change waits for both lookups before it.
    expect(log).toEqual(["read2 starts", "read1 starts", "read1 ends"]);

    calls.read2.end();
    await settle();
    expect(log.slice(3)).toEqual(["read2 ends", "edit starts"]);

    calls.edit.end();
    await settle();
    // The lookup written after the change reads what the change made.
    expect(log.slice(5)).toEqual(["edit ends", "read3 starts"]);

    calls.read3.end();
    expect(await all).toEqual(["read3", "edit", "read2", "read1"]);
  });

  test("executes two changes one after the other, in the order they were written", async () => {
    const order = new CallOrder();
    const log: string[] = [];
    const first = work("first", log);
    const second = work("second", log);
    order.arrive("first", true);
    order.arrive("second", true);

    const all = Promise.all([order.run("second", true, second.start), order.run("first", true, first.start)]);
    await settle();
    expect(log).toEqual(["first starts"]);

    first.end();
    await settle();
    expect(log).toEqual(["first starts", "first ends", "second starts"]);
    second.end();
    await all;
  });

  test("gives a call's place up when it fails, so that the calls after it are executed", async () => {
    const order = new CallOrder();
    const log: string[] = [];
    const after = work("after", log);
    order.arrive("failing", true);
    order.arrive("after", false);

    const failing = order.run("failing", true, async () => {
      throw new Error("the change failed");
    });
    const next = order.run("after", false, after.start);

    await expect(failing).rejects.toThrow("the change failed");
    await settle();
    expect(log).toEqual(["after starts"]);
    after.end();
    expect(await next).toBe("after");
  });

  test("takes a place for a call that was never told, behind the calls that have one", async () => {
    const order = new CallOrder();
    const log: string[] = [];
    const told = work("told", log);
    const untold = work("untold", log);
    order.arrive("told", true);

    const all = Promise.all([order.run("untold", true, untold.start), order.run("told", true, told.start)]);
    await settle();
    expect(log).toEqual(["told starts"]);
    told.end();
    await settle();
    untold.end();
    await all;
    expect(log).toEqual(["told starts", "told ends", "untold starts", "untold ends"]);
  });

  test("executes a call without an id in its turn", async () => {
    const order = new CallOrder();

    expect(await order.run(undefined, true, () => "done")).toBe("done");
    expect(await order.run(undefined, false, () => "again")).toBe("again");
  });

  test("does not execute a call whose turn comes after its answer was stopped", async () => {
    const order = new CallOrder();
    const log: string[] = [];
    const first = work("first", log);
    const stopping = new AbortController();
    order.arrive("first", true);
    order.arrive("second", true);

    const running = order.run("first", true, first.start);
    const waiting = order.run("second", true, () => log.push("second starts"), stopping.signal);
    await settle();
    stopping.abort();
    first.end();
    await running;

    await expect(waiting).rejects.toMatchObject({
      name: "AbortError",
      message: "This call was not executed: the answer was stopped before its turn came.",
    });
    await settle();
    expect(log).toEqual(["first starts", "first ends"]);
  });

  test("forgets the calls that took a place and were never executed, so that the next step's are not kept waiting", async () => {
    const order = new CallOrder();
    // A step whose response was cut off: its calls were told, and none was executed.
    order.arrive("cut-off-1", true);
    order.arrive("cut-off-2", false);

    order.clear();

    order.arrive("next", true);
    expect(await order.run("next", true, () => "executed")).toBe("executed");
  });

  test("lets a call that still waits go on when the order is cleared under it", async () => {
    const order = new CallOrder();
    order.arrive("never-executed", true);
    order.arrive("waiting", false);
    const waiting = order.run("waiting", false, () => "went on");
    await settle();

    order.clear();

    expect(await waiting).toBe("went on");
  });
});
