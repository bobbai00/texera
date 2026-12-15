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

import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { WorkflowState } from "../workflow-state";
import {
  createResourceTools,
  TOOL_NAME_DESCRIBE_RESOURCE,
  TOOL_NAME_KEEP_DATASET,
  TOOL_NAME_LIST_RESOURCES,
  TOOL_NAME_READ_FILE,
} from "./resource-tools";
import { isErrorResult, type RichToolResult } from "./tools-utility";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

/** The team's two models and one dataset, as the File Service answers about them. */
function fileService() {
  const versionName = "v1 - Fitted on the cohort, version 1";
  const version = `/model/alice@example.com/Onset-risk/${versionName}`;
  /** The files of the version, each by the path a workflow names it by. */
  const files: Record<string, string | Uint8Array> = {
    [`${version}/README.md`]: "# Onset risk\nFor adult women.",
    [`${version}/contract.json`]: '{"inputs":[{"attributeName":"Glucose"}]}',
    [`${version}/model.joblib`]: new Uint8Array([0x80, 0x00, 0x01]),
  };
  const routes: Record<string, () => Response> = {
    "/api/model/list": () =>
      json([
        {
          model: {
            mid: 1,
            name: "Onset-risk",
            description: "Who develops diabetes within five years",
            framework: "sklearn",
            format: "joblib",
          },
          ownerEmail: "alice@example.com",
        },
        {
          model: {
            mid: 2,
            name: "Readmission-risk",
            description: "Who comes back to hospital",
          },
          ownerEmail: "alice@example.com",
        },
      ]),
    "/api/model/1/version/list": () => json([{ mvid: 11, name: versionName, creationTime: 5 }]),
    "/api/model/2/version/list": () => json([]),
    "/api/model/1/version/11/rootFileNodes": () =>
      json({
        fileNodes: [
          { name: "model.joblib", type: "file", size: 3505 },
          { name: "README.md", type: "file", size: 30 },
          { name: "contract.json", type: "file", size: 20 },
        ],
      }),
    "/api/dataset/list": () => json([]),
  };
  /** What was asked: a path, and for a file the file with it. */
  const asked: string[] = [];
  spyOn(globalThis, "fetch").mockImplementation((async (url: URL | string) => {
    const requested = new URL(String(url));
    const path = decodeURIComponent(requested.pathname);
    // A link to a file is asked for by the file's path, which the service decodes once more than a request's
    // parameters are, and followed by the link's token: here, that path again.
    const encoded = requested.searchParams.get("filePath");
    const file = encoded ? decodeURIComponent(encoded) : requested.searchParams.get("token");
    asked.push(file ? `${path} ${file}` : path);
    if (path === "/api/model/presign-download") {
      return file && file in files
        ? json({ presignedUrl: `/api/model/download?token=${encodeURIComponent(file)}` })
        : new Response("File not found", { status: 404 });
    }
    if (path === "/api/model/download") return new Response(files[file ?? ""]);
    return routes[path]?.() ?? new Response("no such route", { status: 404 });
  }) as any);
  return { asked, versionName };
}

let token: string | undefined;
/** The datasets and models the tools said they opened, by id. */
let opened: number[] = [];
const tools = createResourceTools({
  token: () => token,
  onRead: async resourceId => {
    opened.push(resourceId);
  },
});
const run = (name: string, input: Record<string, unknown>) =>
  (tools as unknown as Record<string, { execute: (input: any, options: any) => Promise<RichToolResult | string> }>)[
    name
  ].execute(input, {});

beforeEach(() => {
  token = "tok-123";
  opened = [];
});
afterEach(() => {
  mock.restore();
});

describe("the tools that find datasets and models", () => {
  test("are named in snake_case", () => {
    expect(Object.keys(tools)).toEqual(["list_resources", "describe_resource", "read_file", "keep_as_dataset"]);
  });

  test("give the model the words of a result, without the cards' data the chat draws from", async () => {
    fileService();
    const list = tools[TOOL_NAME_LIST_RESOURCES] as unknown as {
      toModelOutput: (options: { toolCallId: string; input: unknown; output: unknown }) => unknown;
    };
    const output = (await run(TOOL_NAME_LIST_RESOURCES, { kind: "model", query: "diabetes" })) as RichToolResult;

    expect(output.resources).toHaveLength(1);
    expect(list.toModelOutput({ toolCallId: "c1", input: { kind: "model" }, output })).toEqual({
      type: "text",
      value: output.text,
    });
    // Every tool whose result holds more than words does so; one that answers in words needs nothing.
    expect((tools[TOOL_NAME_DESCRIBE_RESOURCE] as { toModelOutput?: unknown }).toModelOutput).toBeDefined();
    expect((tools[TOOL_NAME_KEEP_DATASET] as { toModelOutput?: unknown }).toModelOutput).toBeDefined();
    expect((tools[TOOL_NAME_READ_FILE] as { toModelOutput?: unknown }).toModelOutput).toBeUndefined();
  });
});

describe("list_resources", () => {
  test("lists every model with its description and its newest version's path, as text and as what a chat draws", async () => {
    const { versionName } = fileService();

    const result = (await run(TOOL_NAME_LIST_RESOURCES, { kind: "model" })) as RichToolResult;

    expect(result.text).toStartWith("2 models:");
    // Each with its id, which is what sharing it or listing its versions names it by.
    expect(result.text).toContain("- Onset-risk [sklearn, joblib] (id 1, owner: alice@example.com)");
    expect(result.text).toContain(`newest version: /model/alice@example.com/Onset-risk/${versionName}`);
    expect(result.text).toContain(
      "- Readmission-risk (id 2, owner: alice@example.com)\n  Who comes back to hospital\n  no version yet\n  link: /models/2"
    );
    // Each with its link too, which is how an answer recommends it: the chat draws a card where one stands alone.
    expect(result.text).toContain(`/Onset-risk/${versionName}\n  link: /models/1`);
    // Listing opens none of them.
    expect(opened).toEqual([]);
    expect(result.resources).toEqual([
      expect.objectContaining({ kind: "model", id: 1, name: "Onset-risk", version: versionName }),
      expect.objectContaining({ kind: "model", id: 2, name: "Readmission-risk" }),
    ]);
  });

  test("keeps those a query's words are in, and says how many there are in all", async () => {
    fileService();

    const result = (await run(TOOL_NAME_LIST_RESOURCES, { kind: "model", query: "hospital stays" })) as RichToolResult;

    expect(result.text).toStartWith('1 of the 2 models match "hospital stays":');
    expect(result.resources).toEqual([expect.objectContaining({ name: "Readmission-risk" })]);
  });

  test("lists all of them when a query finds none, so that the next search is not a guess", async () => {
    fileService();

    const result = (await run(TOOL_NAME_LIST_RESOURCES, { kind: "model", query: "kidney" })) as RichToolResult;

    expect(result.text).toStartWith('None of the 2 models matches "kidney"; here are all of them:');
    expect(result.resources).toHaveLength(2);
  });

  test("says so when the user has none", async () => {
    fileService();

    expect(((await run(TOOL_NAME_LIST_RESOURCES, { kind: "dataset" })) as RichToolResult).text).toBe(
      "The user has no datasets."
    );
  });

  test("is an error without a user to ask as, and when the service refuses", async () => {
    fileService();
    token = undefined;
    expect(isErrorResult(await run(TOOL_NAME_LIST_RESOURCES, { kind: "model" }))).toBe(true);

    token = "tok-123";
    mock.restore();
    spyOn(globalThis, "fetch").mockResolvedValue(new Response("Unauthorized", { status: 401 }));
    expect(await run(TOOL_NAME_LIST_RESOURCES, { kind: "model" })).toContain("[ERROR] /model/list failed (401)");
  });
});

describe("describe_resource", () => {
  test("gives a model's versions, the files of its newest version, and what its README and contract say", async () => {
    const { versionName } = fileService();

    const result = (await run(TOOL_NAME_DESCRIBE_RESOURCE, { kind: "model", name: "onset-risk" })) as RichToolResult;

    expect(result.text).toContain(`Versions, newest first: "${versionName}"`);
    expect(result.text).toContain("- model.joblib (3.4 KB)");
    expect(result.text).toContain("README.md:\n# Onset risk\nFor adult women.");
    expect(result.text).toContain('contract.json:\n{"inputs":[{"attributeName":"Glucose"}]}');
    expect(result.resources).toEqual([expect.objectContaining({ name: "Onset-risk" })]);
    // The model was opened: whoever keeps what a chat read is told which, by its id.
    expect(opened).toEqual([1]);
  });

  test("describes one without a version by what is known of it", async () => {
    fileService();

    const result = (await run(TOOL_NAME_DESCRIBE_RESOURCE, {
      kind: "model",
      name: "Readmission-risk",
    })) as RichToolResult;

    expect(result.text).toContain("no version yet");
    expect(result.text).not.toContain("Files of");
  });

  test("names the ones there are when there is none of that name", async () => {
    fileService();

    expect(await run(TOOL_NAME_DESCRIBE_RESOURCE, { kind: "model", name: "Kidney" })).toBe(
      '[ERROR] There is no model named "Kidney". The models are: Onset-risk, Readmission-risk.'
    );
    // Nothing was opened.
    expect(opened).toEqual([]);
  });
});

describe("read_file", () => {
  test("reads the start of a file by its path, by a link the File Service gives to that path", async () => {
    const { asked, versionName } = fileService();
    const file = `/model/alice@example.com/Onset-risk/${versionName}/README.md`;

    const result = await run(TOOL_NAME_READ_FILE, { path: file });

    expect(result).toBe("README.md (29 bytes):\n# Onset risk\nFor adult women.");
    expect(asked.slice(-2)).toEqual([`/api/model/presign-download ${file}`, `/api/model/download ${file}`]);
    // The model the file is of was opened.
    expect(opened).toEqual([1]);
  });

  test("reads a file by the name its model has, whatever case the path gives the name in", async () => {
    const { asked, versionName } = fileService();

    const result = await run(TOOL_NAME_READ_FILE, {
      path: `/model/alice@example.com/onset-RISK/${versionName}/README.md`,
    });

    expect(result).toBe("README.md (29 bytes):\n# Onset risk\nFor adult women.");
    expect(asked.at(-2)).toBe(
      `/api/model/presign-download /model/alice@example.com/Onset-risk/${versionName}/README.md`
    );
  });

  test("says only that a file is not text", async () => {
    const { versionName } = fileService();

    expect(
      await run(TOOL_NAME_READ_FILE, { path: `/model/alice@example.com/Onset-risk/${versionName}/model.joblib` })
    ).toBe("model.joblib (3 bytes) is not text.");
  });

  test("refuses what is not a file's path, and a version the model does not have, naming those it has", async () => {
    const { versionName } = fileService();

    expect(await run(TOOL_NAME_READ_FILE, { path: "README.md" })).toStartWith(
      '[ERROR] "README.md" is not a file\'s path'
    );
    expect(await run(TOOL_NAME_READ_FILE, { path: `/model/alice@example.com/Onset-risk/${versionName}` })).toStartWith(
      "[ERROR]"
    );
    expect(await run(TOOL_NAME_READ_FILE, { path: "/model/alice@example.com/Onset-risk/v9/README.md" })).toBe(
      `[ERROR] Onset-risk has no version named "v9". Its versions are: "${versionName}".`
    );
  });
});

describe("keep_as_dataset", () => {
  const attached = "screening_cohort-ab12cd";
  const version = "v1 - Attached";

  /** The File Service with the file a person attached, as a dataset of theirs, and what it was asked to change. */
  function attachedFile() {
    const changes: { path: string; body: Record<string, unknown> }[] = [];
    spyOn(globalThis, "fetch").mockImplementation((async (url: URL | string, init: RequestInit = {}) => {
      const path = new URL(String(url)).pathname;
      if (path === "/api/dataset/list") {
        return json([
          {
            dataset: {
              did: 9,
              name: attached,
              description: "Attached to a chat with the agent: screening_cohort.csv",
            },
            ownerEmail: "alice@example.com",
          },
        ]);
      }
      if (path === "/api/dataset/9/version/list") {
        return json([{ dvid: 1, name: version, creationTime: 1 }]);
      }
      if (path.startsWith("/api/dataset/update/")) {
        changes.push({ path, body: JSON.parse(init.body as string) });
        // The service answers a change with nothing.
        return new Response(null, { status: 200 });
      }
      return new Response("no such route", { status: 404 });
    }) as any);
    return changes;
  }

  /** A workflow whose first scan reads the attached file, and whose second reads another dataset. */
  function readingIt() {
    const state = new WorkflowState();
    const scanOf = (id: string, fileName: string) => ({
      operatorID: id,
      operatorType: "CSVFileScan",
      operatorVersion: "1",
      operatorProperties: { fileName },
      inputPorts: [],
      outputPorts: [{ portID: "output-0" }],
      showAdvanced: false,
    });
    state.addOperator(scanOf("op1", `/dataset/alice@example.com/${attached}/${version}/screening_cohort.csv`));
    state.addOperator(scanOf("op2", "/dataset/alice@example.com/Other/v1/other.csv"));
    return state;
  }

  test("gives the dataset the name and the description, and has the workflow read it by its new name", async () => {
    const changes = attachedFile();
    const workflowState = readingIt();
    const keep = createResourceTools({ token: () => "tok-123", workflowState })[TOOL_NAME_KEEP_DATASET] as unknown as {
      execute: (input: unknown, options: unknown) => Promise<RichToolResult | string>;
    };

    const result = (await keep.execute(
      { name: attached, newName: "Screening-cohort", description: "154 women screened at a clinic" },
      {}
    )) as RichToolResult;

    expect(changes).toEqual([
      { path: "/api/dataset/update/name", body: { did: 9, name: "Screening-cohort" } },
      { path: "/api/dataset/update/description", body: { did: 9, description: "154 women screened at a clinic" } },
    ]);
    const kept = `/dataset/alice@example.com/Screening-cohort/${version}`;
    expect(result.text).toBe(
      `Kept as the dataset Screening-cohort, newest version: ${kept}. 1 operator reads it by its new name.`
    );
    expect(result.resources).toEqual([
      expect.objectContaining({ name: "Screening-cohort", description: "154 women screened at a clinic", path: kept }),
    ]);
    expect(workflowState.getOperator("op1")?.operatorProperties.fileName).toBe(`${kept}/screening_cohort.csv`);
    expect(workflowState.getOperator("op2")?.operatorProperties.fileName).toBe(
      "/dataset/alice@example.com/Other/v1/other.csv"
    );
  });

  test("makes the workflow's change where the workflow is kept, and says so when it is refused there", async () => {
    attachedFile();
    const keepWith = (commitChange: () => Promise<void>) =>
      (
        createResourceTools({ token: () => "tok-123", workflowState: readingIt(), commitChange })[
          TOOL_NAME_KEEP_DATASET
        ] as unknown as { execute: (input: unknown, options: unknown) => Promise<RichToolResult> }
      ).execute({ name: attached, newName: "Screening-cohort", description: "x" }, {});
    let committed = 0;

    const made = await keepWith(async () => void committed++);
    const refused = await keepWith(async () => {
      throw new Error("This user may only look at the workflow.");
    });

    expect(committed).toBe(1);
    expect(made.text).toEndWith("1 operator reads it by its new name.");
    // The dataset has its new name whatever becomes of the workflow, and the result says what did not follow.
    expect(refused.text).toBe(
      `Kept as the dataset Screening-cohort, newest version: /dataset/alice@example.com/Screening-cohort/${version}. ` +
        "The workflow was not changed: This user may only look at the workflow. 1 operator of it still reads the " +
        "dataset by its old name."
    );
    expect(refused.resources).toHaveLength(1);
  });

  test("refuses a name a dataset cannot have, and changes nothing", async () => {
    const changes = attachedFile();

    expect(await run(TOOL_NAME_KEEP_DATASET, { name: attached, newName: "Screening cohort", description: "x" })).toBe(
      '[ERROR] "Screening cohort" cannot be a dataset\'s name: a name has only letters, digits, - and _, and at most 128 of them.'
    );
    expect(changes).toEqual([]);
  });
});
