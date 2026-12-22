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
import { createEditWorkflowTool, type ToolContext } from "./workflow-edit-tools";
import type { EditArguments } from "./workflow-edit-batch";
import { toolResultText, type RichToolResult } from "./tools-utility";
import { WorkflowState } from "../workflow-state";
import type { ExternalResource } from "../../api/v1/gen";
import type { WorkflowContent } from "../../types/workflow";
import {
  anyVersion,
  externalResource,
  operation,
  read,
  readsOf,
  resultVersion,
  testMetadata,
  version,
  workflowOf,
} from "../../testing/workflow.fixture";

// The resources a batch of edit_workflow makes an operation read besides results (workflow-edit-reads.ts): a version
// of a dataset or of a model, named by its rid and its vno, into a setting or a UDF's parameter, with the file read of
// it where the setting names a file; and the code it does the work of. No path is written anywhere. How a batch reads
// results is in workflow-edit-batch.spec.ts.

const metadataStore = testMetadata();
const context: ToolContext = { metadataStore, version: anyVersion };

/** What the tool answers: a mistake's words, or the change's words with the operations it wrote. */
type Answer = string | RichToolResult;
type Execute = (args: EditArguments, options: { toolCallId: string; messages: [] }) => Promise<Answer>;

/** Calls the tool as the SDK does, with what it gives every call. */
async function edit(state: WorkflowState, args: EditArguments, toolContext: ToolContext = context): Promise<Answer> {
  const execute = createEditWorkflowTool(state, toolContext).execute as unknown as Execute;
  return await execute(args, { toolCallId: "test-call", messages: [] });
}

const textOf = (answer: Answer): string => toolResultText(answer);
/** The operations an answer says the batch wrote, by their ids on the workflow, in the batch's order. */
const writtenBy = (answer: Answer): string[] => (typeof answer === "string" ? [] : (answer.operations as string[]));

function stateOf(content: WorkflowContent): WorkflowState {
  const state = new WorkflowState();
  state.setWorkflowContent(content);
  return state;
}

/** A scan that loads sales.csv of version 3 of the dataset 12, which keep reads. */
function scanned(): WorkflowContent {
  return workflowOf({
    operations: [operation("scan", "TestFileScan", { name: "Load sales" }), operation("keep")],
    versions: [version("v1", 12, 3)],
    reads: [read("v1", "scan", "setting:fileName", { file: "sales.csv" }), read("scan:output-0", "keep")],
  });
}

/** A UDF's parameter that takes a version of a model or of a dataset, with no value of its own. */
const parameter = (name: string, inputType: "model" | "dataset") => ({
  attribute: { attributeName: name, attributeType: "string" },
  inputType,
  value: "",
});

describe("edit_workflow: reading versions", () => {
  test("reads a file of a version into a scan's file setting, and puts the version on the workflow once, by its rid and vno", async () => {
    const state = new WorkflowState();

    const answer = await edit(state, {
      operations: [
        {
          id: "op1",
          operatorType: "TestFileScan",
          name: "Load sales",
          reads: { "setting:fileName": [{ rid: 12, vno: 3, file: "sales.csv" }] },
        },
        {
          id: "op2",
          operatorType: "TestFileScan",
          name: "Load regions",
          reads: { "setting:fileName": [{ rid: 12, vno: 3, file: " regions.csv " }] },
        },
      ],
    });

    const [sales, regions] = writtenBy(answer);
    expect(textOf(answer)).toBe(
      "Changed the workflow:\n" +
        `- op1 (TestFileScan): added as ${sales}, makes ${sales}:output-0\n` +
        "  setting:fileName reads rid 12 vno 3, file sales.csv\n" +
        `- op2 (TestFileScan): added as ${regions}, makes ${regions}:output-0\n` +
        "  setting:fileName reads rid 12 vno 3, file regions.csv"
    );
    const content = state.getWorkflowContent();
    expect(content.versions).toEqual([
      { id: expect.stringMatching(/^version-[0-9a-f-]{36}$/), rid: 12, vno: 3, position: expect.any(Object) },
    ]);
    const [shared] = content.versions;
    expect(content.reads.map(({ resource, operation: reader, port, file }) => [resource, reader, port, file])).toEqual([
      [shared.id, sales, "setting:fileName", "sales.csv"],
      [shared.id, regions, "setting:fileName", "regions.csv"],
    ]);
    // The scans hold no path: the compiler fills their file in from what they read.
    expect(content.operations.map(each => each.settings)).toEqual([{}, {}]);
  });

  test("reads a version the workflow has already by the node it has", async () => {
    const state = stateOf(scanned());

    const answer = await edit(state, {
      operations: [
        {
          id: "op1",
          operatorType: "TestFileScan",
          reads: { "setting:fileName": [{ rid: 12, vno: 3, file: "regions.csv" }] },
        },
      ],
    });

    const [regions] = writtenBy(answer);
    expect(textOf(answer)).toBe(
      `Changed the workflow:\n- op1 (TestFileScan): added as ${regions}, makes ${regions}:output-0\n` +
        "  setting:fileName reads rid 12 vno 3, file regions.csv"
    );
    const content = state.getWorkflowContent();
    expect(content.versions.map(each => each.id)).toEqual(["v1"]);
    expect(readsOf(content)).toContain(`v1→${regions}:setting:fileName`);
  });

  test("reads a version as a whole into a file lister's setting, and into a UDF's parameter, without a file", async () => {
    const state = new WorkflowState();
    const model = parameter("model", "model");

    const answer = await edit(state, {
      operations: [
        {
          id: "op1",
          operatorType: "TestLister",
          name: "List images",
          reads: { "setting:datasetVersionPath": [{ rid: 5, vno: 2 }] },
        },
        {
          id: "op2",
          operatorType: "TestUDF",
          name: "Apply the model",
          settings: { uiParameters: [model] },
          reads: { "input-0": [{ result: "op1" }], "parameter:model": [{ rid: 7, vno: 1 }] },
        },
      ],
    });

    const [lister, udf] = writtenBy(answer);
    expect(textOf(answer)).toBe(
      "Changed the workflow:\n" +
        `- op1 (TestLister): added as ${lister}, makes ${lister}:output-0\n` +
        "  setting:datasetVersionPath reads rid 5 vno 2\n" +
        `- op2 (TestUDF): added as ${udf}, makes ${udf}:output-0\n` +
        `  input-0 reads ${lister}:output-0\n  parameter:model reads rid 7 vno 1`
    );
    const content = state.getWorkflowContent();
    expect(content.versions.map(({ rid, vno }) => [rid, vno])).toEqual([
      [5, 2],
      [7, 1],
    ]);
    expect(content.reads.filter(each => each.port !== "input-0").map(each => each.file)).toEqual([
      undefined,
      undefined,
    ]);
    // The parameter keeps no value of its own: the compiler fills it in from what is read into it.
    expect(content.operations.find(each => each.id === udf)?.settings).toEqual({ uiParameters: [model] });
  });

  test("names a version by its rid and its vno, with a file only where the setting reads one", async () => {
    const state = stateOf(scanned());
    const before = state.getWorkflowContent();

    const answer = await edit(state, {
      operations: [
        { id: "op1", operatorType: "TestFileScan", reads: { "setting:fileName": [{ rid: 12, vno: 3 }] } },
        { id: "op2", operatorType: "TestFileScan", reads: { "setting:fileName": [{ rid: 12, file: "sales.csv" }] } },
        {
          id: "op3",
          operatorType: "TestLister",
          reads: { "setting:datasetVersionPath": [{ rid: 5, vno: 2, file: "a.png" }] },
        },
        {
          id: "op4",
          operatorType: "TestUDF",
          settings: { uiParameters: [parameter("model", "model")] },
          reads: { "input-0": [{ result: "scan" }], "parameter:model": [{ result: "scan" }] },
        },
        // A new lister reads the version it lists: its type requires it.
        { id: "op5", operatorType: "TestLister" },
      ],
    });

    expect(textOf(answer).split("\n")).toEqual([
      "[ERROR] Nothing was changed: the batch has 5 mistakes.",
      "- op1: setting:fileName reads a file of a version: give the file, as describe_resource lists the version's files.",
      "- op2: setting:fileName reads a version of a dataset or of a model: give its rid and vno, and the file, as " +
        "the version lists give them.",
      "- op3: setting:datasetVersionPath reads a version as a whole, not a file of it: leave file out.",
      "- op4: parameter:model reads a version of a dataset or of a model: give its rid and vno, as the version lists " +
        "give them.",
      '- op5: reads the version it lists into setting:datasetVersionPath: give {"setting:datasetVersionPath": ' +
        '[{"rid": …, "vno": …}]} in its reads.',
      "Fix them and send the whole batch again.",
    ]);
    expect(state.getWorkflowContent()).toEqual(before);
  });

  test("refuses a path written where a version is read: in a file setting, or as the value of a dataset's parameter", async () => {
    const cohort = parameter("cohort", "dataset");
    const content = scanned();
    content.operations.push(operation("udf", "TestUDF", { settings: { uiParameters: [cohort] } }));
    content.results.push({
      id: "udf:output-0",
      operation: "udf",
      port: "output-0",
      kept: false,
      position: { x: 0, y: 0 },
    });
    content.versions.push(version("v2", 9, 1));
    content.reads.push(read("keep:output-0", "udf"), read("v2", "udf", "parameter:cohort"));
    const state = stateOf(content);

    const answer = await edit(state, {
      operations: [
        { id: "scan", settings: { fileName: "/dataset/alice@example.com/sales/v3/sales.csv" } },
        { id: "udf", settings: { uiParameters: [{ ...cohort, value: "/dataset/alice@example.com/cohort/v1" }] } },
      ],
    });

    expect(textOf(answer).split("\n")).toEqual([
      "[ERROR] Nothing was changed: the batch has 2 mistakes.",
      "- scan: fileName holds a value of its own. A file of a version is read into setting:fileName instead: leave " +
        "fileName out of the settings.",
      "- udf: cohort holds a value of its own. A version is read into parameter:cohort instead: leave the " +
        'parameter\'s value empty ("").',
      "Fix them and send the whole batch again.",
    ]);
    expect(state.getWorkflowContent()).toEqual(content);
  });

  test("takes a file setting given empty as none, and leaves it out of the settings", async () => {
    const state = stateOf(scanned());

    const answer = await edit(state, { operations: [{ id: "scan", settings: { fileName: "", title: "sales" } }] });

    expect(textOf(answer)).toBe("Changed the workflow:\n- scan (TestFileScan): changed");
    expect(state.getWorkflowContent().operations.find(each => each.id === "scan")?.settings).toEqual({
      title: "sales",
    });
    expect(readsOf(state.getWorkflowContent())).toEqual(["v1→scan:setting:fileName", "scan:output-0→keep:input-0"]);
  });

  test("reads another version in place of the one a port read, and takes the one nothing reads now off the workflow", async () => {
    const state = stateOf(scanned());

    const kept = await edit(state, { operations: [{ id: "scan", name: "Load all sales" }] });
    expect(textOf(kept)).toBe("Changed the workflow:\n- scan (TestFileScan): changed");
    expect(readsOf(state.getWorkflowContent())).toEqual(["v1→scan:setting:fileName", "scan:output-0→keep:input-0"]);

    const moved = await edit(state, {
      operations: [{ id: "scan", reads: { "setting:fileName": [{ rid: 12, vno: 4, file: "sales.csv" }] } }],
    });

    expect(textOf(moved)).toBe(
      "Changed the workflow:\n- scan (TestFileScan): changed\n  setting:fileName reads rid 12 vno 4, file sales.csv\n" +
        "- v1 (version 3 of resource 12): taken off the workflow, as nothing reads it now"
    );
    const { versions } = state.getWorkflowContent();
    expect(versions.map(({ rid, vno }) => [rid, vno])).toEqual([[12, 4]]);
    expect(readsOf(state.getWorkflowContent())).toEqual([
      "scan:output-0→keep:input-0",
      `${versions[0].id}→scan:setting:fileName`,
    ]);
  });

  test("asks the person who approves a batch about the version it takes off, beside the operation it changes", async () => {
    const state = stateOf(scanned());
    const asked: [string, string[]][] = [];
    const approving: ToolContext = {
      ...context,
      approve: async (question, details) => {
        asked.push([question, details]);
        return true;
      },
    };

    await edit(
      state,
      { operations: [{ id: "scan", reads: { "setting:fileName": [{ rid: 12, vno: 4, file: "sales.csv" }] } }] },
      approving
    );

    expect(asked).toEqual([
      [
        "Make 2 changes to the workflow?",
        ["Change Load sales (TestFileScan)", "Take off version 3 of resource 12, which nothing reads now"],
      ],
    ]);
  });

  test("refuses a version that is not there, or that the person may not read, in the catalog's words, asking once for each", async () => {
    const state = stateOf(scanned());
    const before = state.getWorkflowContent();
    const looked: string[] = [];
    const catalog: ToolContext = {
      ...context,
      version: async (rid, vno) => {
        looked.push(`${rid}/${vno}`);
        if (vno === 4) throw new Error("The dataset sales has no version 4.");
        return anyVersion(rid, vno);
      },
    };

    const answer = await edit(
      state,
      {
        operations: [
          { id: "scan", reads: { "setting:fileName": [{ rid: 12, vno: 4, file: "sales.csv" }] } },
          {
            id: "regions",
            operatorType: "TestFileScan",
            reads: { "setting:fileName": [{ rid: 12, vno: 4, file: "regions.csv" }] },
          },
          {
            id: "older",
            operatorType: "TestFileScan",
            reads: { "setting:fileName": [{ rid: 12, vno: 2, file: "sales.csv" }] },
          },
        ],
      },
      catalog
    );

    const unread =
      "reads version 4 of resource 12, which cannot be read: The dataset sales has no version 4. describe_resource " +
      "lists the versions of a dataset or a model.";
    expect(textOf(answer)).toBe(
      "[ERROR] Nothing was changed: the batch has 2 mistakes.\n" +
        `- scan: ${unread}\n- regions: ${unread}\n` +
        "Fix them and send the whole batch again."
    );
    expect(looked).toEqual(["12/4", "12/2"]);
    expect(state.getWorkflowContent()).toEqual(before);
  });

  test("refuses the same thing read twice into one port, however the batch names it", async () => {
    const state = stateOf(scanned());

    const answer = await edit(state, {
      operations: [
        { id: "both", operatorType: "TestOp", reads: { "input-0": [{ result: "scan" }, { result: "scan:output-0" }] } },
      ],
    });

    expect(textOf(answer)).toBe(
      "[ERROR] Nothing was changed: the batch has 1 mistake.\n" +
        '- both: reads {"result":"scan:output-0"} into input-0 twice. Give each read once.\n' +
        "Fix it and send the whole batch again."
    );
  });

  test("refuses a parameter that takes a version which the batch gives a UDF without reading one, and leaves one it had alone", async () => {
    const content = scanned();
    content.operations.push(
      operation("udf", "TestUDF", { settings: { uiParameters: [parameter("cohort", "dataset")] } })
    );
    const state = stateOf(content);

    const answer = await edit(state, {
      operations: [
        { id: "udf", name: "Fit the risk" },
        {
          id: "fit",
          operatorType: "TestUDF",
          settings: { uiParameters: [parameter("cohort", "dataset")] },
          reads: { "input-0": [{ result: "scan" }] },
        },
        {
          id: "score",
          operatorType: "TestUDF",
          settings: { uiParameters: [parameter("cohort", "dataset"), parameter("risk", "model")] },
          reads: { "input-0": [{ result: "scan" }], "parameter:cohort": [{ rid: 12, vno: 3 }] },
        },
      ],
    });

    expect(textOf(answer)).toBe(
      "[ERROR] Nothing was changed: the batch has 2 mistakes.\n" +
        "- fit: reads the version of a dataset that its parameter cohort takes into parameter:cohort: give " +
        '{"parameter:cohort": [{"rid": …, "vno": …}]} in its reads.\n' +
        "- score: reads the version of a model that its parameter risk takes into parameter:risk: give " +
        '{"parameter:risk": [{"rid": …, "vno": …}]} in its reads.\n' +
        "Fix them and send the whole batch again."
    );
  });

  test("keeps a version on the workflow while another operation reads it", async () => {
    const content = scanned();
    content.operations.push(operation("regions", "TestFileScan"));
    content.reads.push(read("v1", "regions", "setting:fileName", { file: "regions.csv" }));
    const state = stateOf(content);

    const answer = await edit(state, {
      operations: [{ id: "scan", reads: { "setting:fileName": [{ rid: 12, vno: 4, file: "sales.csv" }] } }],
    });

    expect(textOf(answer)).toBe(
      "Changed the workflow:\n- scan (TestFileScan): changed\n  setting:fileName reads rid 12 vno 4, file sales.csv"
    );
    expect(state.getWorkflowContent().versions.map(({ rid, vno }) => [rid, vno])).toEqual([
      [12, 3],
      [12, 4],
    ]);
  });

  test("deletes a version with the reads of it, and says which operation reads nothing since", async () => {
    const state = stateOf(scanned());
    const asked: [string, string[]][] = [];
    const approving: ToolContext = {
      ...context,
      approve: async (question, details) => {
        asked.push([question, details]);
        return true;
      },
    };

    const answer = await edit(state, { delete: ["v1"] }, approving);

    expect(answer).toEqual({
      text: "Changed the workflow:\n- v1: deleted. scan now reads nothing into setting:fileName",
      operations: [],
    });
    expect(asked).toEqual([["Make 1 change to the workflow?", ["Delete version 3 of resource 12"]]]);
    expect(state.getWorkflowContent().versions).toEqual([]);
    expect(readsOf(state.getWorkflowContent())).toEqual(["scan:output-0→keep:input-0"]);
  });

  test("takes a version off the workflow with the last operation that reads it", async () => {
    const state = stateOf(scanned());

    const answer = await edit(state, { delete: ["scan"] });

    expect(textOf(answer)).toBe(
      "Changed the workflow:\n- scan: deleted, with 1 result. keep now reads nothing into input-0\n" +
        "- v1 (version 3 of resource 12): taken off the workflow, as nothing reads it now"
    );
    const content = state.getWorkflowContent();
    expect([content.operations.map(each => each.id), content.versions, content.reads]).toEqual([["keep"], [], []]);
  });

  test("reads nothing into a parameter a UDF no longer has, and takes the version it read off the workflow", async () => {
    const state = stateOf(
      workflowOf({
        operations: [
          operation("scan", "TestScan"),
          operation("udf", "TestUDF", { settings: { uiParameters: [parameter("model", "model")] } }),
        ],
        versions: [version("v7", 7, 1)],
        reads: [read("scan:output-0", "udf"), read("v7", "udf", "parameter:model")],
      })
    );

    const reread = await edit(state, {
      operations: [{ id: "udf", settings: { uiParameters: [] }, reads: { "parameter:model": [{ rid: 7, vno: 2 }] } }],
    });
    expect(textOf(reread)).toContain("\n- udf: has no port parameter:model. Its ports are input-0, code.\n");

    const answer = await edit(state, { operations: [{ id: "udf", settings: { uiParameters: [] } }] });
    expect(textOf(answer)).toBe(
      "Changed the workflow:\n- udf (TestUDF): changed\n" +
        "- v7 (version 1 of resource 7): taken off the workflow, as nothing reads it now"
    );
    expect(readsOf(state.getWorkflowContent())).toEqual(["scan:output-0→udf:input-0"]);
    expect(state.getWorkflowContent().versions).toEqual([]);
  });
});

// With `externalResource` in the context, an operation reads into its `code` port the files of an external resource's
// code whose work it does, each with its function or class. The resource goes on the workflow once, by its rid, with
// its name and the revision its files are read at, as the catalog says them to the person.
/** Version 2 of the kept result 81, which a person put on the workflow and keep reads, beside a scan. */
function readingKept(): WorkflowContent {
  return workflowOf({
    operations: [operation("scan", "TestScan"), operation("keep")],
    resultVersions: [resultVersion("result-version-1", 81, 2)],
    reads: [read("result-version-1", "keep")],
  });
}

describe("edit_workflow: reading versions of kept results", () => {
  test("reads a version of a kept result the workflow has into a data port, by its id there", async () => {
    const state = stateOf(readingKept());

    const answer = await edit(state, {
      operations: [{ id: "op1", operatorType: "TestOp", reads: { "input-0": [{ result: "result-version-1" }] } }],
    });

    const [added] = writtenBy(answer);
    expect(textOf(answer)).toBe(
      "Changed the workflow:\n" +
        `- op1 (TestOp): added as ${added}, makes ${added}:output-0\n` +
        "  input-0 reads result-version-1 (version 2 of kept result 81)"
    );
    expect(readsOf(state.getWorkflowContent())).toContain(`result-version-1→${added}:input-0`);
  });

  test("refuses an output port with a version of a kept result, which has none", async () => {
    const state = stateOf(readingKept());

    const answer = await edit(state, {
      operations: [
        {
          id: "op1",
          operatorType: "TestOp",
          reads: { "input-0": [{ result: "result-version-1", outputPort: "output-0" }] },
        },
      ],
    });

    expect(textOf(answer)).toBe(
      "[ERROR] Nothing was changed: the batch has 1 mistake.\n" +
        "- op1: reads result-version-1, which is a version of a kept result: outputPort goes with an operation's id.\n" +
        "Fix it and send the whole batch again."
    );
  });

  test("takes a version of a kept result off the workflow once nothing reads it, and deletes one by its id", async () => {
    const rewired = stateOf(readingKept());

    const answer = await edit(rewired, { operations: [{ id: "keep", reads: { "input-0": [{ result: "scan" }] } }] });

    expect(textOf(answer)).toContain(
      "- result-version-1 (version 2 of kept result 81): taken off the workflow, as nothing reads it now"
    );
    expect(rewired.getWorkflowContent().resultVersions).toEqual([]);

    const deleting = stateOf(readingKept());
    await edit(deleting, { delete: ["result-version-1"] });
    expect(deleting.getWorkflowContent().resultVersions).toEqual([]);
    expect(readsOf(deleting.getWorkflowContent())).toEqual([]);
  });
});

describe("edit_workflow: reading code", () => {
  const commit = "4bd7d1c2e5a0b1f3c6d9e8a7b6c5d4e3f2a1b0c9";
  const analysis = "brainglobe_utils/brainmapper/analysis.py";
  const brainglobe: ExternalResource = {
    rid: 21,
    kind: "external-resource",
    name: "brainglobe-utils",
    creationTime: "2026-12-01T09:00:00Z",
    owner: { uid: 3, name: "Alice", email: "alice@example.com" },
    isPublic: false,
    accessLevel: "OWN",
    provider: "github",
    url: "https://github.com/brainglobe/brainglobe-utils",
    revision: commit,
    fileCount: 120,
  };
  const from = (symbol: string) => `rid 21 (brainglobe-utils, revision ${commit}), file ${analysis}, symbol ${symbol}`;

  /** A scan that reads the code of brainglobe-utils, on the workflow as e1. */
  function counting(): WorkflowContent {
    return workflowOf({
      operations: [operation("count", "TestScan")],
      externalResources: [externalResource("e1", 21, "brainglobe-utils", commit)],
      reads: [read("e1", "count", "code", { file: analysis, symbol: "count_points_per_brain_region" })],
    });
  }

  /**
   * A context whose catalog holds brainglobe-utils as the external resource 21 and nothing else for the person, and
   * that records, in order, each resource it was asked for, each batch committed with the symbols its operations read
   * then, and each execution.
   */
  function lineageContext(state: WorkflowState) {
    const did: string[] = [];
    const lineage: ToolContext = {
      ...context,
      externalResource: async rid => {
        did.push(`look up ${rid}`);
        if (rid === brainglobe.rid) return brainglobe;
        throw new Error(`No external resource ${rid}.`);
      },
      commitChange: async operationIds => {
        const { reads } = state.getWorkflowContent();
        const symbols = operationIds.map(id =>
          reads.filter(each => each.operation === id && each.port === "code").map(each => each.symbol ?? null)
        );
        did.push(`commit ${JSON.stringify(symbols)}`);
        return undefined;
      },
      executeWritten: async operationIds => {
        did.push(`execute ${operationIds.length}`);
        return { text: "Executed." };
      },
    };
    return { did, context: lineage };
  }

  test("reads the code an operation does the work of, and puts its external resource on the workflow once, looked up once", async () => {
    const state = new WorkflowState();
    const { did, context: lineage } = lineageContext(state);

    const answer = await edit(
      state,
      {
        operations: [
          {
            id: "op1",
            operatorType: "TestScan",
            name: "Count points",
            settings: { title: "counts" },
            reads: {
              code: [
                { rid: 21, file: analysis, symbol: "count_points_per_brain_region" },
                { rid: 21, file: analysis, symbol: "combine_df_hemispheres" },
              ],
            },
          },
          {
            id: "op2",
            operatorType: "TestOp",
            name: "Densities",
            reads: {
              "input-0": [{ result: "op1" }],
              code: [{ rid: 21, file: analysis, symbol: "calculate_densities" }],
            },
          },
          // One that only loads the person's data reads no code.
          { id: "op3", operatorType: "TestScan", name: "Load cells", reads: { code: [] } },
        ],
      },
      lineage
    );

    const [count, densities, cells] = writtenBy(answer);
    expect(textOf(answer)).toBe(
      "Changed the workflow:\n" +
        `- op1 (TestScan): added as ${count}, makes ${count}:output-0\n` +
        `  code reads ${from("count_points_per_brain_region")}; ${from("combine_df_hemispheres")}\n` +
        `- op2 (TestOp): added as ${densities}, makes ${densities}:output-0\n` +
        `  input-0 reads ${count}:output-0\n  code reads ${from("calculate_densities")}\n` +
        `- op3 (TestScan): added as ${cells}, makes ${cells}:output-0\n  code reads nothing\n\nExecuted.`
    );
    const content = state.getWorkflowContent();
    expect(content.externalResources).toEqual([
      {
        id: expect.stringMatching(/^external-resource-[0-9a-f-]{36}$/),
        rid: 21,
        name: "brainglobe-utils",
        revision: commit,
        position: expect.any(Object),
      },
    ]);
    // What an operation reads is beside its settings, which the engine is given, and not among them.
    expect(content.operations.find(each => each.id === count)?.settings).toEqual({ title: "counts" });
    // The resource was asked for once, however many reads name it, before the batch was made where the workflow is
    // kept, with what each operation reads.
    expect(did).toEqual([
      "look up 21",
      'commit [["count_points_per_brain_region","combine_df_hemispheres"],["calculate_densities"],[]]',
      "execute 3",
    ]);
  });

  test("leaves out a symbol that is not given, or blank", async () => {
    const state = new WorkflowState();
    const { context: lineage } = lineageContext(state);

    await edit(
      state,
      {
        operations: [
          { id: "op1", operatorType: "TestScan", reads: { code: [{ rid: 21, file: analysis }] } },
          { id: "op2", operatorType: "TestScan", reads: { code: [{ rid: 21, file: analysis, symbol: " " }] } },
        ],
      },
      lineage
    );

    const { reads } = state.getWorkflowContent();
    expect(reads.map(each => Object.keys(each).sort())).toEqual([
      ["file", "id", "operation", "port", "resource"],
      ["file", "id", "operation", "port", "resource"],
    ]);
  });

  test("reads code anew in place of what an operation read, keeps it when the batch leaves code out, and reads none for an empty list", async () => {
    const state = stateOf(counting());
    const { did, context: lineage } = lineageContext(state);

    const replaced = await edit(
      state,
      {
        operations: [
          {
            id: "count",
            name: "Calculate densities",
            reads: { code: [{ rid: 21, file: analysis, symbol: "calculate_densities" }] },
          },
        ],
      },
      lineage
    );
    expect(textOf(replaced)).toBe(
      `Changed the workflow:\n- count (TestScan): changed\n  code reads ${from("calculate_densities")}\n\nExecuted.`
    );
    // The external resource the workflow has is read again, by its rid.
    expect(state.getWorkflowContent().externalResources.map(each => each.id)).toEqual(["e1"]);

    const kept = await edit(state, { operations: [{ id: "count", settings: { title: "both sides" } }] }, lineage);
    expect(textOf(kept)).toBe("Changed the workflow:\n- count (TestScan): changed\n\nExecuted.");
    expect(state.getWorkflowContent().operations.find(each => each.id === "count")?.settings).toEqual({
      title: "both sides",
    });

    const cleared = await edit(state, { operations: [{ id: "count", reads: { code: [] } }] }, lineage);
    expect(textOf(cleared)).toBe(
      "Changed the workflow:\n- count (TestScan): changed\n  code reads nothing\n" +
        "- e1 (the code of brainglobe-utils): taken off the workflow, as nothing reads it now\n\nExecuted."
    );
    expect(state.getWorkflowContent().externalResources).toEqual([]);

    expect(did).toEqual([
      "look up 21",
      'commit [["calculate_densities"]]',
      "execute 1",
      'commit [["calculate_densities"]]',
      "execute 1",
      "commit [[]]",
      "execute 1",
    ]);
  });

  test("refuses, as a mistake of the batch, the code of a resource the person may not read, or code without its file", async () => {
    const state = stateOf(workflowOf({ operations: [operation("scan", "TestScan")] }));
    const before = state.getWorkflowContent();
    const { did, context: lineage } = lineageContext(state);
    let changes = 0;
    const subscription = state.getWorkflowChangedStream().subscribe(() => changes++);

    const answer = await edit(
      state,
      {
        operations: [
          {
            id: "op1",
            operatorType: "TestOp",
            reads: {
              "input-0": [{ result: "scan" }],
              code: [
                { rid: 21, file: analysis, symbol: "count_points_per_brain_region" },
                { rid: 41, file: "src/other.py" },
              ],
            },
          },
          { id: "op2", operatorType: "TestOp", reads: { code: [{ rid: 21, symbol: "fit" }] } },
        ],
      },
      lineage
    );
    subscription.unsubscribe();

    expect(textOf(answer).split("\n")).toEqual([
      "[ERROR] Nothing was changed: the batch has 2 mistakes.",
      "- op1: reads the code of resource 41, which could not be read as an external resource: No external resource " +
        "41. The rid is an external resource's, as adding it gave back.",
      "- op2: code reads a file of an external resource's code: give the resource's rid, the file in it, and the " +
        "symbol where one function or class is meant.",
      "Fix them and send the whole batch again.",
    ]);
    expect(state.getWorkflowContent()).toEqual(before);
    expect(changes).toBe(0);
    // Neither committed nor executed.
    expect(did).toEqual(["look up 21", "look up 41"]);
  });

  test("reads no code where the context cannot look external resources up", async () => {
    const answer = await edit(new WorkflowState(), {
      operations: [{ id: "op1", operatorType: "TestScan", reads: { code: [{ rid: 21, file: analysis }] } }],
    });

    expect(textOf(answer)).toContain("\n- op1: reads into code, and no code of an external resource is read here.\n");
  });

  test("deletes an external resource with the reads of it, and says which operation reads nothing since", async () => {
    const state = stateOf(counting());
    const asked: string[][] = [];
    const approving: ToolContext = {
      ...context,
      approve: async (_question, details) => {
        asked.push(details);
        return true;
      },
    };

    const answer = await edit(state, { delete: ["e1"] }, approving);

    expect(textOf(answer)).toBe("Changed the workflow:\n- e1: deleted. count now reads nothing into code");
    expect(asked).toEqual([["Delete the code of brainglobe-utils"]]);
    expect([state.getWorkflowContent().externalResources, state.getWorkflowContent().reads]).toEqual([[], []]);
  });
});
