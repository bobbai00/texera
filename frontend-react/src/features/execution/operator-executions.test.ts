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
import type { OperatorRead } from "@/components/resource/catalog";
import { operatorNames, records } from "@/testing/operator-executions";
import {
  approvedWords,
  askedWords,
  historyNames,
  madeWords,
  messageText,
  operationNameOf,
  outcomeOf,
  outputWords,
  readWords,
} from "./operator-executions";

describe("the words of what an execution recorded of an operation", () => {
  it("say how it ended: reused, completed, failed or killed, still running, or ended in a way not known", () => {
    const { count } = records.failed;
    expect(outcomeOf(records.charted.count).label).toBe("Reused");
    expect(outcomeOf(records.asked.count).label).toBe("Completed");
    expect(outcomeOf(count).label).toBe("Failed");
    expect(outcomeOf({ ...count, outcome: "killed" }).label).toBe("Killed");
    expect(outcomeOf({ ...count, outcome: undefined, endedAt: undefined }).label).toBe("Running");
    expect(outcomeOf({ ...count, outcome: undefined }).label).toBe("Ended, how is not known");
  });

  it("say who asked for it and, for the agent, who approved it", () => {
    expect(askedWords(records.failed.count)).toBe("Asked by Alice");
    expect(approvedWords(records.failed.count)).toBeUndefined();
    expect(askedWords(records.asked.count)).toBe("Texera Agent, for Alice");
    expect(approvedWords(records.asked.count)).toBe("Approved by Alice");
    expect(approvedWords({ ...records.asked.count, approvedBy: undefined })).toBe(
      "Approved by no one: the agent ran it without asking"
    );
  });

  it("say the chat message the agent answered, as text, and nothing of a message the reader may not read", () => {
    const { askedIn } = records.asked.count;
    if (!askedIn?.message) throw new Error("The fixture has the message.");
    expect(messageText(askedIn)).toBe("Count the penguins on each island.");
    expect(messageText({ ...askedIn, message: { ...askedIn.message, content: "Chart them." } })).toBe("Chart them.");
    expect(messageText({ conversation: askedIn.conversation, seq: askedIn.seq })).toBeUndefined();
  });

  it("say what the operation read, and where rows of the workflow came from", () => {
    const [penguins] = records.asked.scan.reads;
    expect(readWords(penguins, operatorNames)).toBe("penguins v2 · biscoe.csv");
    expect(readWords({ ...penguins, name: undefined }, operatorNames)).toBe(
      "A dataset you may not read v2 · biscoe.csv"
    );
    const code: OperatorRead = {
      port: "code",
      node: "cellpose",
      rid: 9,
      kind: "external-resource",
      name: "cellpose",
      revision: "3f9c2e1d8a",
      file: "segment.py",
      symbol: "segment",
    };
    expect(readWords(code, operatorNames)).toBe("cellpose @ 3f9c2e1 · segment.py · segment");
    expect(readWords({ port: "input-0", node: "counts-61", rid: 61, kind: "result", vno: 1 }, operatorNames)).toBe(
      "A kept result you may not read v1"
    );

    const [counts] = records.charted.chart.reads;
    expect(readWords(counts, operatorNames)).toBe("The result of Count by island");
    // A read in an execution that reused the operation names what makes it, though nothing made rows for it there.
    expect(readWords(records.charted.count.reads[0], operatorNames)).toBe("The result of Penguins");
    expect(readWords({ port: "input-0", node: "r" }, operatorNames)).toBe("A result of the workflow");
    expect(madeWords(counts, records.charted.chart.eid)).toBe("made by execution #101");
    expect(madeWords(records.asked.count.reads[0], records.asked.count.eid)).toBe("computed in this execution");
    expect(madeWords(records.charted.count.reads[0], records.charted.count.eid)).toBeUndefined();
  });

  it("name the operations of each workflow in a history as they ran, else as the canvas has them", () => {
    const names = historyNames(
      [
        { ...records.charted.chart, name: undefined },
        { ...records.asked.count, workflow: 35 },
      ],
      34,
      { chart: "Chart on the canvas", scan: "Penguins" }
    );
    expect(names.get(34)).toEqual({ chart: "BarChart", scan: "Penguins" });
    expect(names.get(35)).toEqual({ count: "Count by island" });
  });

  it("say what each output gave, and name the operation as it ran", () => {
    expect(outputWords(records.asked.count.outputs[0])).toBe("3 rows · kept as v1");
    expect(outputWords(records.charted.count.outputs[0])).toBe("3 rows · reused from execution #101");
    expect(outputWords({ node: "count:output-0", port: 0 })).toBe("No rows counted");
    expect(operationNameOf(records.asked.count, {})).toBe("Count by island");
    expect(operationNameOf({ ...records.asked.count, name: undefined }, operatorNames)).toBe("Count by island");
    expect(operationNameOf({ ...records.asked.count, name: undefined }, {})).toBe("PythonUDFV2");
  });
});
