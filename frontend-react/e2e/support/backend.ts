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

import type { APIRequest, APIRequestContext } from "@playwright/test";

/** The gateway of the test backend (e2e/stack/): it serves the API, the Angular app at / and this app at /alpha/. */
export const gateway = process.env.E2E_GATEWAY ?? "http://127.0.0.1:18080";

export interface Credentials {
  username: string;
  password: string;
}

/** The administrator the Dashboard Service creates on its first start. Its email is "texera" too. */
export const admin: Credentials = { username: "texera", password: "texera" };

/** A second person to share datasets with. global-setup.ts registers the account. */
export const reader = { username: "e2e-reader", email: "e2e-reader@example.com", password: "e2e-reader-password" };

export interface Dataset {
  did: number;
  name: string;
  ownerEmail: string;
}

export type Privilege = "READ" | "WRITE";

/** A file to upload, in the form Playwright's setInputFiles takes. */
export interface FilePayload {
  name: string;
  mimeType: string;
  buffer: Buffer;
}

/** A small text file to upload. */
export function textFile(name: string, text: string): FilePayload {
  return { name, mimeType: "text/plain", buffer: Buffer.from(text) };
}

/** A workflow, as a test needs to know it. */
export interface Workflow {
  wid: number;
  name: string;
}

/** The parts of a saved workflow that the tests check. */
export interface WorkflowContent {
  operators: {
    operatorID: string;
    operatorType: string;
    customDisplayName?: string;
    operatorProperties: Record<string, unknown>;
  }[];
  links: unknown[];
  commentBoxes: { commentBoxID: string; comments: { content: string; creatorName: string }[] }[];
}

/** Every dataset and workflow a test makes has a name that starts with this, so that the tests can delete them all. */
const testDatasetPrefix = "e2e-";

/** The computing unit the tests execute on. Its name does not start with the prefix: it is kept, not deleted. */
const testUnitName = "End-to-end tests";

/** The warehouse executions keep their results in, where the deployment asks for one. It is kept too. */
const testWarehouseName = "end-to-end-tests";

/**
 * The Texera API, signed in as one user. Tests use it to set up what a scenario starts from and to check what
 * the apps do not show. A test deletes no dataset itself, as the Angular app's dataset list fails when a dataset
 * goes while it loads, and tests run in parallel: global-setup.ts deletes them all once the tests are done.
 */
export class Backend {
  /** The user's sign-in token, which the browser can use too. */
  readonly token: string;
  private readonly api: APIRequestContext;

  private constructor(api: APIRequestContext, token: string) {
    this.api = api;
    this.token = token;
  }

  static async signIn(request: APIRequest, user: Credentials): Promise<Backend> {
    const anonymous = await request.newContext({ baseURL: gateway, failOnStatusCode: true });
    const response = await anonymous.post("/api/auth/login", { data: user });
    const { accessToken } = (await response.json()) as { accessToken: string };
    await anonymous.dispose();
    const api = await request.newContext({
      baseURL: gateway,
      // Every call that fails throws, with the status and the server's message.
      failOnStatusCode: true,
      extraHTTPHeaders: { Authorization: `Bearer ${accessToken}` },
    });
    return new Backend(api, accessToken);
  }

  /** A dataset name that no other test uses, e2e-<task>-<random>. */
  datasetName(task: string): string {
    return `${testDatasetPrefix}${task}-${crypto.randomUUID().slice(0, 8)}`;
  }

  /** Creates a private dataset with no versions. */
  async createDataset(name: string): Promise<Dataset> {
    const response = await this.api.post("/api/dataset/create", {
      data: { datasetName: name, datasetDescription: "", isDatasetPublic: false, isDatasetDownloadable: true },
    });
    const { dataset, ownerEmail } = (await response.json()) as DashboardDataset;
    return { did: dataset.did, name: dataset.name, ownerEmail };
  }

  /**
   * Stages a file in the dataset, as the apps do: start a multipart upload, send the file as its one part,
   * finish. The File Service decodes the path twice on start and finish, so keep file names to letters,
   * digits, ".", "_" and "-", which need no encoding.
   */
  async uploadFile(dataset: Dataset, file: FilePayload): Promise<void> {
    const upload = { ownerEmail: dataset.ownerEmail, datasetName: dataset.name, filePath: file.name };
    const size = file.buffer.length;
    await this.api.post("/api/dataset/multipart-upload", {
      params: { type: "init", ...upload, fileSizeBytes: size, partSizeBytes: size },
      data: {},
    });
    await this.api.post("/api/dataset/multipart-upload/part", {
      params: { ...upload, partNumber: 1 },
      headers: { "Content-Type": "application/octet-stream" },
      data: file.buffer,
    });
    await this.api.post("/api/dataset/multipart-upload", { params: { type: "finish", ...upload }, data: {} });
  }

  /** Makes a version of everything staged in the dataset. The server names it "v<n> - <description>". */
  async createVersion(dataset: Dataset, description: string): Promise<void> {
    await this.api.post(`/api/dataset/${dataset.did}/version/create`, {
      headers: { "Content-Type": "text/plain" },
      data: description,
    });
  }

  /** A workflow name that no other test uses, e2e-<task>-<random>. */
  workflowName(task: string): string {
    return `${testDatasetPrefix}${task}-${crypto.randomUUID().slice(0, 8)}`;
  }

  /** Creates a workflow with nothing on its canvas. */
  async createWorkflow(name: string): Promise<Workflow> {
    const content = {
      operators: [],
      operatorPositions: {},
      links: [],
      commentBoxes: [],
      settings: { dataTransferBatchSize: 400 },
    };
    const response = await this.api.post("/api/workflow/create", { data: { name, content: JSON.stringify(content) } });
    const { workflow } = (await response.json()) as { workflow: Workflow };
    return { wid: workflow.wid, name: workflow.name };
  }

  /** What is saved of a workflow. */
  async workflowContent({ wid }: Workflow): Promise<WorkflowContent> {
    const response = await this.api.get(`/api/workflow/${wid}`);
    return JSON.parse(((await response.json()) as { content: string }).content) as WorkflowContent;
  }

  /** The Jupyter notebook a workflow was made of, if it was, and which of its cells each operator came from. */
  async notebookOf({ wid }: Workflow): Promise<{ exists: boolean; notebook?: unknown; mapping?: unknown }> {
    const response = await this.api.post("/api/notebook-migration/fetch-notebook-and-mapping", { data: { wid } });
    return (await response.json()) as { exists: boolean; notebook?: unknown; mapping?: unknown };
  }

  /** Lets someone else open a workflow: to look at it ("READ"), or to change it too ("WRITE"). */
  async shareWorkflow({ wid }: Workflow, email: string, privilege: Privilege): Promise<void> {
    await this.api.put(`/api/access/workflow/grant/${wid}/${encodeURIComponent(email)}/${privilege}`);
  }

  /** Deletes one workflow of this user's: what a test does when others of the user's tests may be going on. */
  async deleteWorkflow({ wid }: Workflow): Promise<void> {
    await this.api.post("/api/workflow/delete", { data: { wids: [wid] }, failOnStatusCode: false });
  }

  /** Deletes every workflow of this user's that a test made, as its name tells. */
  async deleteTestWorkflows(): Promise<void> {
    const response = await this.api.get("/api/workflow/list");
    const workflows = (await response.json()) as { workflow: Workflow; isOwner: boolean }[];
    const wids = workflows
      .filter(({ workflow, isOwner }) => isOwner && workflow.name.startsWith(testDatasetPrefix))
      .map(({ workflow }) => workflow.wid);
    if (wids.length > 0) await this.api.post("/api/workflow/delete", { data: { wids } });
  }

  /**
   * Deletes every agent on a workflow a test made, as the workflow's name tells. The agents' panel of the Angular
   * app lists the agents of other workflows too, as locked tabs, which get in the way of making a new one.
   */
  async deleteTestAgents(): Promise<void> {
    const response = await this.api.get("/api/agents");
    const { agents } = (await response.json()) as { agents: { id: string; delegate?: { workflowName?: string } }[] };
    for (const { id, delegate } of agents) {
      if (delegate?.workflowName?.startsWith(testDatasetPrefix)) await this.api.delete(`/api/agents/${id}`);
    }
  }

  /** Deletes every dataset of this user's that a test made, as its name tells. */
  async deleteTestDatasets(): Promise<void> {
    const response = await this.api.get("/api/dataset/list");
    for (const { dataset, isOwner } of (await response.json()) as DashboardDataset[]) {
      if (isOwner && dataset.name.startsWith(testDatasetPrefix)) await this.api.delete(`/api/dataset/${dataset.did}`);
    }
  }

  /** The people the dataset is shared with. The owner is not one of them. */
  async accessList(dataset: Dataset): Promise<Access[]> {
    const response = await this.api.get(`/api/access/dataset/list/${dataset.did}`);
    return (await response.json()) as Access[];
  }

  /**
   * Makes sure the user has a computing unit to execute on, as the editor executes on the first of the user's units
   * that is running and a new backend has none. It is a unit that runs elsewhere, at an address: in single-node that
   * is the deployment's one unit, wherever its record says it is. It stays for the next run of the tests.
   */
  async ensureComputingUnit({ unlessAny = false } = {}): Promise<void> {
    const response = await this.api.get("/api/computing-unit");
    const units = (await response.json()) as { computingUnit: { name: string } }[];
    // Someone who has a unit of another name is given no second one where a test asks so: with two, the agent asks
    // which to execute on.
    if (unlessAny && units.length > 0) return;
    if (units.some(({ computingUnit }) => computingUnit.name === testUnitName)) return;
    // The service reads every field, and takes "NaN" for a limit that does not apply to the type.
    await this.api.post("/api/computing-unit/create", {
      data: {
        unitType: "local",
        name: testUnitName,
        cpuLimit: "NaN",
        memoryLimit: "NaN",
        gpuLimit: "NaN",
        jvmMemorySize: "NaN",
        shmSize: "NaN",
        uri: "http://localhost:8085",
      },
    });
  }

  /** Whether this user may read a dataset or a model of that name, their own or one shared with them. */
  async has(kind: "dataset" | "model", name: string): Promise<boolean> {
    const response = await this.api.get(`/api/${kind}/list`);
    const listed = (await response.json()) as Record<string, { name: string } | undefined>[];
    return listed.some(each => each[kind]?.name === name);
  }

  /** A dataset of that name that this user may read, their own or one shared with them, if there is one. */
  async datasetNamed(name: string): Promise<Dataset | undefined> {
    const response = await this.api.get("/api/dataset/list");
    const found = ((await response.json()) as DashboardDataset[]).find(({ dataset }) => dataset.name === name);
    return found && { did: found.dataset.did, name, ownerEmail: found.ownerEmail };
  }

  /** Deletes the datasets of this user's own whose names a test says, such as one a test's agent named. */
  async deleteDatasets(named: (name: string) => boolean): Promise<void> {
    const response = await this.api.get("/api/dataset/list");
    for (const { dataset, isOwner } of (await response.json()) as DashboardDataset[]) {
      if (isOwner && named(dataset.name)) await this.api.delete(`/api/dataset/${dataset.did}`);
    }
  }

  /** Ends every chat with the agent about a workflow, which only whoever started each may. */
  async deleteChats({ wid }: Workflow): Promise<void> {
    const response = await this.api.get(`/api/agents/workflows/${wid}/chats`, { failOnStatusCode: false });
    if (!response.ok()) return;
    const { chats } = (await response.json()) as { chats: { id: string }[] };
    for (const { id } of chats) {
      await this.api.delete(`/api/agents/workflows/${wid}/chats/${id}`, { failOnStatusCode: false });
    }
  }

  /**
   * Makes sure the user has a warehouse for executions to keep their results in, where the deployment keeps them in
   * each user's own warehouses (single-node does, with its Iceberg REST catalog): the editor executes only then.
   */
  async ensureWarehouse(): Promise<void> {
    const response = await this.api.get("/api/warehouse/status");
    const { enabled, warehouses } = (await response.json()) as { enabled: boolean; warehouses: unknown[] };
    if (!enabled || warehouses.length > 0) return;
    await this.api.post("/api/warehouse", { data: { name: testWarehouseName } });
  }

  /** Registers an account, which starts inactive. An account that exists already is fine. */
  async registerUser(user: { username: string; email: string; password: string }): Promise<void> {
    const response = await this.api.post("/api/auth/register", { data: user, failOnStatusCode: false });
    if (response.ok()) return;
    const message = await response.text();
    // The server answers 406 with "Username exists already." or "Email exists already.".
    if (response.status() !== 406 || !message.includes("exists already")) {
      throw new Error(`Could not register ${user.username}: ${response.status()} ${message}`);
    }
  }

  /**
   * Lets an account that has just registered use Texera, on a backend where an admin has to say so first. Only
   * an admin can call this.
   */
  async activateUser(username: string): Promise<void> {
    const response = await this.api.get("/api/admin/user/list");
    const users = (await response.json()) as {
      uid: number;
      name: string;
      email: string;
      role: string;
      comment: string | null;
    }[];
    const user = users.find(candidate => candidate.name === username);
    if (!user) throw new Error(`There is no account named ${username} to activate.`);
    if (user.role !== "INACTIVE") return;
    const { uid, name, email, comment } = user;
    await this.api.put("/api/admin/user/update", { data: { uid, name, email, comment, role: "REGULAR" } });
  }

  /** Closes the connection. */
  async dispose(): Promise<void> {
    await this.api.dispose();
  }
}

/** A person a dataset is shared with, as the API lists them. */
interface Access {
  email: string;
  name: string;
  privilege: Privilege;
}

/** How the API returns a dataset, with the fields used here. */
interface DashboardDataset {
  dataset: { did: number; name: string };
  ownerEmail: string;
  isOwner: boolean;
}
