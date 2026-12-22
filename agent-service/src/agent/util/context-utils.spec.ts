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
import { endedWith, messageFrom, picked, unexecutedToolCallsMessage } from "./context-utils";

describe("unexecutedToolCallsMessage", () => {
  const calls = [
    { toolCallId: "c1", toolName: "edit_workflow" },
    { toolCallId: "c2", toolName: "execute_workflow" },
  ];

  test("gives a failed result to each call that has none, and says why", () => {
    expect(unexecutedToolCallsMessage(calls, new Map([["c1", {}]]), endedWith("length"))).toEqual({
      role: "tool",
      content: [
        {
          type: "tool-result",
          toolCallId: "c2",
          toolName: "execute_workflow",
          output: {
            type: "error-text",
            value: 'This call was not executed: the response that made it ended with finish reason "length".',
          },
        },
      ],
    });
  });

  test("is nothing when every call has a result", () => {
    expect(unexecutedToolCallsMessage(calls, new Set(["c1", "c2"]), endedWith("tool-calls"))).toBeNull();
    expect(unexecutedToolCallsMessage([], new Set(), endedWith("stop"))).toBeNull();
  });

  test("tells a question as asked, not as a call that failed", () => {
    const asked = [{ toolCallId: "q1", toolName: "ask_user" }, calls[0]];

    expect(unexecutedToolCallsMessage(asked, new Set(), endedWith("tool-calls"))).toEqual({
      role: "tool",
      content: [
        {
          type: "tool-result",
          toolCallId: "q1",
          toolName: "ask_user",
          output: { type: "text", value: "The person was asked. Their answer is their next message." },
        },
        {
          type: "tool-result",
          toolCallId: "c1",
          toolName: "edit_workflow",
          output: {
            type: "error-text",
            value: 'This call was not executed: the response that made it ended with finish reason "tool-calls".',
          },
        },
      ],
    });
  });
});

describe("messageFrom", () => {
  test("puts a person's message under their name", () => {
    expect(messageFrom("Alice Liddell", "Apply this model\nto this dataset")).toBe(
      "Alice Liddell: Apply this model\nto this dataset"
    );
  });

  test("keeps the name on one line, so that it reads as one name", () => {
    expect(messageFrom(" Alice\nBob:  hello ", "Hi")).toBe("Alice Bob: hello: Hi");
  });

  test("says what they picked to go with it, each with its rid, its owner and, where it has one, its newest version's vno", () => {
    expect(
      messageFrom("Alice Liddell", "Apply this model to this dataset", [
        {
          kind: "model",
          id: 1,
          name: "Onset-risk",
          ownerEmail: "alice@example.com",
          version: "v1 - fitted",
          vno: 1,
        },
        { kind: "dataset", id: 2, name: "Cohort", ownerEmail: "bob@example.com" },
      ])
    ).toBe(
      "Alice Liddell: Apply this model to this dataset\n\n" +
        "Picked to go with this message:\n" +
        '- model Onset-risk (rid 1, owner: alice@example.com), newest version: vno 1 "v1 - fitted"\n' +
        "- dataset Cohort (rid 2, owner: bob@example.com)"
    );
  });

  test("names a newest version by its vno alone where its name did not come with it", () => {
    expect(
      messageFrom("Bob", "Use this", [
        { kind: "dataset", id: 2, name: "Cohort", ownerEmail: "bob@example.com", vno: 3 },
      ])
    ).toBe(
      "Bob: Use this\n\nPicked to go with this message:\n- dataset Cohort (rid 2, owner: bob@example.com), newest version: vno 3"
    );
  });
});

describe("picked", () => {
  const densities = {
    kind: "operator" as const,
    workflowId: 8,
    operatorId: "op6",
    name: "Calculate densities",
    operatorType: "PythonUDFV2",
  };
  const counts = { ...densities, operatorId: "op4", name: "Count points\nper region" };
  const cohort = { kind: "dataset" as const, id: 2, name: "Cohort", ownerEmail: "bob@example.com" };

  test("is what a person picked, as the model reads it, and nothing when they picked nothing", () => {
    expect(picked([cohort])).toBe("Picked to go with this message:\n- dataset Cohort (rid 2, owner: bob@example.com)");
    expect(picked([])).toBeUndefined();
    expect(picked()).toBeUndefined();
  });

  test("says plainly which operation of the chat's workflow a message is about, by its name and its id", () => {
    expect(picked([densities])).toBe(
      'This message is about the operation "Calculate densities" (id op6, type PythonUDFV2) of this chat\'s workflow.'
    );
    // Several, each on a line of its own, its name on one line whatever it holds; then what else was picked.
    expect(picked([cohort, densities, counts])).toBe(
      "This message is about these operations of this chat's workflow:\n" +
        '- "Calculate densities" (id op6, type PythonUDFV2)\n' +
        '- "Count points per region" (id op4, type PythonUDFV2)\n\n' +
        "Picked to go with this message:\n- dataset Cohort (rid 2, owner: bob@example.com)"
    );
    expect(messageFrom("Bob", "Also give the density of both sides together.", [densities])).toBe(
      "Bob: Also give the density of both sides together.\n\n" +
        'This message is about the operation "Calculate densities" (id op6, type PythonUDFV2) of this chat\'s workflow.'
    );
  });
});
