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

// The order in which the tool calls of one step are executed, when the model writes several in it. A call is a
// lookup, which changes nothing, or a change: to the workflow, the chat or a resource. One rule orders them:
//
//   Lookups are executed at the same time. A change is executed alone, after every call written before it, and
//   before every call written after it.
//
// So three datasets are read about in the time of one, and a step that edits the workflow and then reads it reads
// what the edit made, as it would call by call.
//
// The AI SDK tells each tool of a call to it before it executes any (a tool's `onInputAvailable`), one call after
// another in the order the model wrote them: that is when a call takes its place (`arrive`). It then starts every
// call at once, and each waits here for its turn (`run`).

/** A call's place in the order. */
interface Place {
  /** Whether the call is a change, which nothing is executed beside. */
  alone: boolean;
  /** Tells the call, while it waits here, to look whether its turn has come. */
  look?: () => void;
}

/** What a call fails with when the answer it is part of was stopped before its turn came: it changed nothing. */
const stoppedFirst = (): Error =>
  Object.assign(new Error("This call was not executed: the answer was stopped before its turn came."), {
    name: "AbortError",
  });

export class CallOrder {
  /** The calls that wait or are executed, by their ids, in the order the model wrote them. */
  private readonly places = new Map<string, Place>();
  private unnamed = 0;

  /**
   * Takes a call's place, behind the calls that took theirs before it. A call that never took one takes it when it
   * is executed.
   */
  arrive(toolCallId: string, alone: boolean): void {
    if (!this.places.has(toolCallId)) this.places.set(toolCallId, { alone });
  }

  /**
   * Executes a call when its turn comes, and gives its place up when it is done, however it ends.
   *
   * @param abortSignal a call whose turn comes after its answer was stopped is not executed
   */
  async run<T>(
    toolCallId: string | undefined,
    alone: boolean,
    work: () => T | PromiseLike<T>,
    abortSignal?: AbortSignal
  ): Promise<T> {
    const id = toolCallId ?? `unnamed-${++this.unnamed}`;
    this.arrive(id, alone);
    const place = this.places.get(id)!;
    try {
      while (!this.isTurnOf(id)) {
        await new Promise<void>(look => {
          place.look = look;
        });
      }
      if (abortSignal?.aborted) throw stoppedFirst();
      return await work();
    } finally {
      this.places.delete(id);
      for (const waiting of this.places.values()) waiting.look?.();
    }
  }

  /**
   * Forgets the calls that took a place and were never executed, as those of a step whose answer was stopped: they
   * would keep the next step's calls waiting.
   */
  clear(): void {
    const waiting = [...this.places.values()];
    this.places.clear();
    for (const place of waiting) place.look?.();
  }

  /** A change goes once every call before it is done; a lookup, once every change before it is. */
  private isTurnOf(id: string): boolean {
    const own = this.places.get(id);
    if (!own) return true;
    for (const [each, place] of this.places) {
      if (each === id) return true;
      if (own.alone || place.alone) return false;
    }
    return true;
  }
}
