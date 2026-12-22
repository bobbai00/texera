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
import { z } from "zod";
import {
  createResourceTools,
  TOOL_NAME_DESCRIBE_RESOURCE,
  TOOL_NAME_KEEP_DATASET,
  TOOL_NAME_LIST_RESOURCES,
  TOOL_NAME_READ_FILE,
} from "./resource-tools";
import { isErrorResult, type RichToolResult } from "./tools-utility";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

/** The names of the model Onset-risk's two versions, vno 1 and vno 2. */
const FIRST = "v1 - Fitted on the cohort, version 1";
const NEWEST = "v2 - Refit on more women";

/**
 * The team's two models and no dataset, as the File Service answers about them. Onset-risk has two versions, and
 * Readmission-risk none yet. A version's files are given by the path the File Service names each by, which is made of
 * the model's owner and name and the version's name: the tools ask by it, and never give it to the agent.
 */
function fileService() {
  const onsetRisk = {
    model: {
      mid: 1,
      name: "Onset-risk",
      description: "Who develops diabetes within five years",
      framework: "sklearn",
      format: "joblib",
    },
    ownerEmail: "alice@example.com",
  };
  const readmissionRisk = {
    model: { mid: 2, name: "Readmission-risk", description: "Who comes back to hospital" },
    ownerEmail: "alice@example.com",
  };
  const pathOf = (version: string, file: string) => `/model/alice@example.com/Onset-risk/${version}/${file}`;
  const files: Record<string, string | Uint8Array> = {
    [pathOf(NEWEST, "README.md")]: "# Onset risk\nFor adult women.",
    [pathOf(NEWEST, "contract.json")]: '{"inputs":[{"attributeName":"Glucose"}]}',
    [pathOf(NEWEST, "model.joblib")]: new Uint8Array([0x80, 0x00, 0x01]),
    [pathOf(FIRST, "README.md")]: "# Onset risk\nFirst fit.",
  };
  const routes: Record<string, () => Response> = {
    "/api/model/list": () => json([onsetRisk, readmissionRisk]),
    "/api/model/1": () => json(onsetRisk),
    "/api/model/2": () => json(readmissionRisk),
    "/api/model/3": () => new Response("You do not have access to this model.", { status: 403 }),
    "/api/model/1/version/list": () =>
      json([
        { mvid: 11, vno: 1, name: FIRST, creationTime: 5 },
        { mvid: 12, vno: 2, name: NEWEST, creationTime: 9 },
      ]),
    "/api/model/2/version/list": () => json([]),
    "/api/model/1/version/12/rootFileNodes": () =>
      json({
        fileNodes: [
          { name: "model.joblib", type: "file", size: 3505 },
          { name: "README.md", type: "file", size: 30 },
          { name: "contract.json", type: "file", size: 20 },
        ],
      }),
    "/api/model/1/version/11/rootFileNodes": () => json({ fileNodes: [{ name: "README.md", type: "file", size: 23 }] }),
    "/api/dataset/list": () => json([]),
  };
  /** What was asked: a path, and for a file the path the File Service names it by. */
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
  }) as unknown as typeof fetch);
  return { asked, pathOf };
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
type Execute = (input: Record<string, unknown>, options: object) => Promise<RichToolResult | string>;
const run = (name: string, input: Record<string, unknown>) =>
  (tools as unknown as Record<string, { execute: Execute }>)[name].execute(input, {});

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

  test("name a version by its resource's rid and its vno, and read a file by its name in the version", () => {
    const readFile = tools[TOOL_NAME_READ_FILE] as unknown as { description: string; inputSchema: z.AnyZodObject };

    expect(Object.keys(readFile.inputSchema.shape)).toEqual(["kind", "rid", "vno", "file", "maxBytes"]);
    expect(readFile.description).toContain("the resource by its rid, the version by its vno, and the file by its name");
    // None teaches the path the File Service names a file by, which a workflow never holds.
    for (const each of Object.values(tools) as unknown as { description: string }[]) {
      expect(each.description).not.toMatch(/\/(dataset|model)\//);
    }
  });
});

describe("list_resources", () => {
  test("lists every model with its rid, its description and its newest version's vno, as text and as what a chat draws", async () => {
    fileService();

    const result = (await run(TOOL_NAME_LIST_RESOURCES, { kind: "model" })) as RichToolResult;

    expect(result.text).toStartWith("2 models:");
    // Each with its rid, which is what a workflow reads it by, and what sharing it or listing its versions names it by.
    expect(result.text).toContain("- Onset-risk [sklearn, joblib] (rid 1, owner: alice@example.com)");
    expect(result.text).toContain(`newest version: vno 2 "${NEWEST}"`);
    expect(result.text).toContain(
      "- Readmission-risk (rid 2, owner: alice@example.com)\n  Who comes back to hospital\n  no version yet\n  link: /models/2"
    );
    // Each with its link too, which is how an answer recommends it: the chat draws a card where one stands alone.
    expect(result.text).toContain(`vno 2 "${NEWEST}"\n  link: /models/1`);
    // A version is named by its vno, and never by a path.
    expect(result.text).not.toContain("/model/alice@example.com");
    // Listing opens none of them.
    expect(opened).toEqual([]);
    expect(result.resources).toEqual([
      expect.objectContaining({ kind: "model", id: 1, name: "Onset-risk", version: NEWEST, vno: 2 }),
      expect.objectContaining({ kind: "model", id: 2, name: "Readmission-risk" }),
    ]);
    expect(result.resources).not.toContainEqual(expect.objectContaining({ path: expect.anything() }));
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
  test("gives a model's versions by their vno, the files of its newest version, and what its README and contract say", async () => {
    fileService();

    const result = (await run(TOOL_NAME_DESCRIBE_RESOURCE, { kind: "model", name: "onset-risk" })) as RichToolResult;

    expect(result.text).toContain(`Versions, newest first: vno 2 "${NEWEST}", vno 1 "${FIRST}"`);
    expect(result.text).toContain(`Files of vno 2 "${NEWEST}":\n- model.joblib (3.4 KB)`);
    expect(result.text).toContain("README.md:\n# Onset risk\nFor adult women.");
    expect(result.text).toContain('contract.json:\n{"inputs":[{"attributeName":"Glucose"}]}');
    expect(result.text).not.toContain("/model/alice@example.com");
    expect(result.resources).toEqual([expect.objectContaining({ name: "Onset-risk" })]);
    // The model was opened: whoever keeps what a chat read is told which, by its id.
    expect(opened).toEqual([1]);
  });

  test("gives the files of the version it is asked for, and what that version's README says", async () => {
    fileService();

    const result = (await run(TOOL_NAME_DESCRIBE_RESOURCE, {
      kind: "model",
      name: "Onset-risk",
      vno: 1,
    })) as RichToolResult;

    expect(result.text).toContain(`Versions, newest first: vno 2 "${NEWEST}", vno 1 "${FIRST}"`);
    expect(result.text).toContain(
      `Files of vno 1 "${FIRST}":\n- README.md (23 bytes)\n\nREADME.md:\n# Onset risk\nFirst fit.`
    );
    expect(result.text).not.toContain("model.joblib");
  });

  test("refuses a version the resource does not have, naming those it has", async () => {
    fileService();

    expect(await run(TOOL_NAME_DESCRIBE_RESOURCE, { kind: "model", name: "Onset-risk", vno: 7 })).toBe(
      `[ERROR] Onset-risk has no version 7. Its versions are: vno 2 "${NEWEST}", vno 1 "${FIRST}".`
    );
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
  test("reads the start of a file by the model's rid, the version's vno and the file's name, by a link the File Service gives", async () => {
    const { asked, pathOf } = fileService();

    const result = await run(TOOL_NAME_READ_FILE, { kind: "model", rid: 1, vno: 2, file: "README.md" });

    expect(result).toBe("README.md (29 bytes):\n# Onset risk\nFor adult women.");
    // The File Service is asked for the model and its versions once, and for the file by the path it names it by,
    // made from the version the vno names.
    const file = pathOf(NEWEST, "README.md");
    expect(asked).toEqual([
      "/api/model/1",
      "/api/model/1/version/list",
      `/api/model/presign-download ${file}`,
      `/api/model/download ${file}`,
    ]);
    // The model the file is of was opened.
    expect(opened).toEqual([1]);
  });

  test("reads a file of a version that is not the newest, by that version's vno", async () => {
    const { asked, pathOf } = fileService();

    const result = await run(TOOL_NAME_READ_FILE, { kind: "model", rid: 1, vno: 1, file: "README.md" });

    expect(result).toBe("README.md (23 bytes):\n# Onset risk\nFirst fit.");
    expect(asked.at(-2)).toBe(`/api/model/presign-download ${pathOf(FIRST, "README.md")}`);
  });

  test("says only that a file is not text", async () => {
    fileService();

    expect(await run(TOOL_NAME_READ_FILE, { kind: "model", rid: 1, vno: 2, file: "model.joblib" })).toBe(
      "model.joblib (3 bytes) is not text."
    );
  });

  test("refuses a version the model does not have, naming those it has, and a file its version does not have", async () => {
    fileService();

    expect(await run(TOOL_NAME_READ_FILE, { kind: "model", rid: 1, vno: 9, file: "README.md" })).toBe(
      `[ERROR] Onset-risk has no version 9. Its versions are: vno 2 "${NEWEST}", vno 1 "${FIRST}".`
    );
    expect(await run(TOOL_NAME_READ_FILE, { kind: "model", rid: 2, vno: 1, file: "README.md" })).toBe(
      "[ERROR] Readmission-risk has no version 1. Its versions are: none."
    );
    // The file is named as the agent named it, and neither the path the File Service was asked by nor its answer,
    // which names that path, is given.
    expect(await run(TOOL_NAME_READ_FILE, { kind: "model", rid: 1, vno: 1, file: "contract.json" })).toBe(
      `[ERROR] Reading contract.json of Onset-risk "${FIRST}" failed (404): the version has no such file`
    );
  });

  test("refuses a model the user may not read, and opens nothing", async () => {
    fileService();

    expect(await run(TOOL_NAME_READ_FILE, { kind: "model", rid: 3, vno: 1, file: "README.md" })).toBe(
      "[ERROR] /model/3 failed (403): You do not have access to this model."
    );
    expect(opened).toEqual([]);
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
        return json([{ dvid: 1, vno: 1, name: version, creationTime: 1 }]);
      }
      if (path.startsWith("/api/dataset/update/")) {
        changes.push({ path, body: JSON.parse(init.body as string) });
        // The service answers a change with nothing.
        return new Response(null, { status: 200 });
      }
      return new Response("no such route", { status: 404 });
    }) as unknown as typeof fetch);
    return changes;
  }

  test("gives the dataset the name and the description, and says the rid and the vno a workflow reads it by", async () => {
    const changes = attachedFile();

    const result = (await run(TOOL_NAME_KEEP_DATASET, {
      name: attached,
      newName: "Screening-cohort",
      description: "154 women screened at a clinic",
    })) as RichToolResult;

    expect(changes).toEqual([
      { path: "/api/dataset/update/name", body: { did: 9, name: "Screening-cohort" } },
      { path: "/api/dataset/update/description", body: { did: 9, description: "154 women screened at a clinic" } },
    ]);
    // A workflow reads the dataset by its rid and its version's vno, which the new name leaves as they are.
    expect(result.text).toBe(`Kept as the dataset Screening-cohort (rid 9), newest version: vno 1 "${version}".`);
    expect(result.resources).toEqual([
      expect.objectContaining({
        id: 9,
        name: "Screening-cohort",
        description: "154 women screened at a clinic",
        version,
        vno: 1,
      }),
    ]);
  });

  test("refuses a name a dataset cannot have, and changes nothing", async () => {
    const changes = attachedFile();

    expect(await run(TOOL_NAME_KEEP_DATASET, { name: attached, newName: "Screening cohort", description: "x" })).toBe(
      '[ERROR] "Screening cohort" cannot be a dataset\'s name: a name has only letters, digits, - and _, and at most 128 of them.'
    );
    expect(changes).toEqual([]);
  });
});
