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
import { defaultSettings } from "./model";
import { link, operator, workflowContent } from "@/testing/workflow";
import { executablePart, sentWorkflow, upstreamFirst } from "./plan";

const content = workflowContent(
  [
    operator("CSVFileScan", "scan", { fileName: "iris.csv" }),
    operator("Filter", "filter"),
    { ...operator("Limit", "limit", { limit: 10 }), viewResult: true },
    operator("HashJoin", "join"),
    operator("Sort", "sort"),
  ],
  [
    link("scan", "filter"),
    link("filter", "limit"),
    link("scan", "join", 0),
    link("filter", "join", 1),
    link("join", "sort"),
  ]
);

const disabled = (ids: string[]) =>
  executablePart(sentWorkflow(content), Object.fromEntries(ids.map(id => [id, "It cannot be executed."])));
const disabledIds = (workflow: ReturnType<typeof sentWorkflow>) =>
  workflow.operations.filter(operation => operation.disabled === true).map(operation => operation.id);

describe("sentWorkflow", () => {
  it("makes each operator an operation, with its settings, its ports and its place, and nothing else", () => {
    const limit = { ...operator("Limit", "limit", { limit: 10 }), customDisplayName: "First ten" };

    const [, sent] = sentWorkflow(workflowContent([operator("CSVFileScan", "scan"), limit])).operations;

    expect(sent).toEqual({
      id: "limit",
      operatorType: "Limit",
      operatorVersion: limit.operatorVersion,
      name: "First ten",
      settings: limit.operatorProperties,
      inputPorts: [{ portID: "input-0", displayName: "", disallowMultiInputs: false, isDynamicPort: false }],
      outputPorts: [{ portID: "output-0", displayName: "", disallowMultiInputs: false, isDynamicPort: false }],
      position: { x: 300, y: 0 },
    });
  });

  it("sends the services nothing of what an operator was made from, which only the app and the agent read", () => {
    const madeFrom = {
      ...operator("Limit", "limit", { limit: 10 }),
      derivedFrom: [{ rid: 21, name: "brainglobe-utils", revision: "9f3b2c1", path: "analysis.py" }],
    };

    const [limit] = sentWorkflow(workflowContent([madeFrom])).operations;

    expect(JSON.stringify(limit)).not.toContain("brainglobe-utils");
  });

  it("makes the result of each output port, kept where its operator keeps its result", () => {
    const { results } = sentWorkflow(content);

    expect(results.map(result => result.id)).toEqual([
      "scan:output-0",
      "filter:output-0",
      "limit:output-0",
      "join:output-0",
      "sort:output-0",
    ]);
    expect(results.find(result => result.operation === "limit")).toEqual({
      id: "limit:output-0",
      operation: "limit",
      port: "output-0",
      kept: true,
      position: { x: 600, y: 0 },
    });
    expect(results.filter(result => result.kept).map(result => result.operation)).toEqual(["limit"]);
  });

  it("makes each link a read of the result its source port makes, into its target port", () => {
    expect(sentWorkflow(content).reads).toContainEqual({
      id: "filter->join:1",
      resource: "filter:output-0",
      operation: "join",
      port: "input-1",
    });
  });

  it("makes a link whose port is gone no read: the services refuse a read of a result no port makes", () => {
    const dangling = { ...content, links: [...content.links, link("scan", "sort", 0, 3)] };

    expect(sentWorkflow(dangling).reads.map(read => read.id)).not.toContain("scan->sort:0");
  });

  it("marks an operator left out of executions disabled, and still sends it", () => {
    const left = {
      ...content,
      operators: content.operators.map(each => (each.operatorID === "filter" ? { ...each, isDisabled: true } : each)),
    };

    const workflow = sentWorkflow(left);

    expect(disabledIds(workflow)).toEqual(["filter"]);
    expect(workflow.reads).toHaveLength(content.links.length);
  });

  it("sends the batch size, and a mode only where it names one the engine has", () => {
    expect(sentWorkflow(content).settings).toEqual({ dataTransferBatchSize: defaultSettings.dataTransferBatchSize });
    const materialized = { ...content, settings: { ...content.settings, executionMode: "MATERIALIZED" } };
    expect(sentWorkflow(materialized).settings).toEqual({
      dataTransferBatchSize: defaultSettings.dataTransferBatchSize,
      executionMode: "MATERIALIZED",
    });
  });
});

describe("executablePart", () => {
  it("disables an operation that cannot be executed and every operation that reads from it", () => {
    // The limit and the join read from the filter, and the sort from the join.
    expect(disabledIds(disabled(["filter"]))).toEqual(["filter", "limit", "join", "sort"]);
  });

  it("keeps what does not read from the operation, as a branch beside it", () => {
    expect(disabledIds(disabled(["limit"]))).toEqual(["limit"]);
  });

  it("is the workflow itself when each of its operations can be executed", () => {
    const workflow = sentWorkflow(content);

    // A problem of an operation the workflow does not have, as one that is gone, takes nothing away.
    expect(executablePart(workflow, { elsewhere: "It is not in the workflow." })).toBe(workflow);
  });
});

describe("upstreamFirst", () => {
  it("lists the operations that are executed, each after those whose results it reads", () => {
    const backwards = workflowContent([...content.operators].reverse(), content.links);

    expect(upstreamFirst(sentWorkflow(backwards))).toEqual(["scan", "filter", "join", "sort", "limit"]);
  });

  it("up to an operation, lists only it and those it needs, the operation last", () => {
    expect(upstreamFirst(sentWorkflow(content), "join")).toEqual(["scan", "filter", "join"]);
  });

  it("leaves out an operation that is disabled, and lists nothing up to one", () => {
    expect(upstreamFirst(disabled(["limit"]))).toEqual(["scan", "filter", "join", "sort"]);
    expect(upstreamFirst(disabled(["limit"]), "limit")).toEqual([]);
  });
});
