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

import { randomInt } from "node:crypto";
import type { APIRequest, APIRequestContext } from "@playwright/test";
import type { WorkflowContent } from "../../src/lib/contract/gen/types.gen.ts";

/** The front of the test backend (e2e/stack/): it serves the API, and this app at /alpha/. */
export const gateway = process.env.E2E_GATEWAY ?? "http://127.0.0.1:18080";

/**
 * Where the unit the tests execute on runs. "local" is single-node's one unit, which the tests only record.
 * "kubernetes" (E2E_UNIT=kubernetes) is a pod that a deployment on Kubernetes starts for the user, the only kind
 * such a deployment offers.
 */
const unitType = process.env.E2E_UNIT === "kubernetes" ? "kubernetes" : "local";

export interface Credentials {
  username: string;
  password: string;
}

/**
 * The administrator the Dashboard Service creates on its first start. Its email is "texera" too. A deployment
 * others can reach gives it a password of its own, which the tests take from E2E_ADMIN_PASSWORD.
 */
export const admin: Credentials = { username: "texera", password: process.env.E2E_ADMIN_PASSWORD ?? "texera" };

/**
 * A second person to share datasets with. global-setup.ts registers the account. On a deployment others can
 * reach, E2E_READER_PASSWORD gives it a password that is not in this file.
 */
export const reader = {
  username: "e2e-reader",
  email: "e2e-reader@example.com",
  password: process.env.E2E_READER_PASSWORD ?? "e2e-reader-password",
};

/**
 * Two people who work in a project together, the accounts of e2e/project/projects.spec.ts alone: the project a person
 * works in is their own setting, which every page of theirs follows, so no other test may sign in as them.
 * global-setup.ts registers both. On a deployment others can reach, E2E_PROJECT_PASSWORD gives them a password that is
 * not in this file.
 */
export const projectOwner = {
  username: "e2e-project-owner",
  email: "e2e-project-owner@example.com",
  password: process.env.E2E_PROJECT_PASSWORD ?? "e2e-project-password",
};
export const projectMember = {
  username: "e2e-project-member",
  email: "e2e-project-member@example.com",
  password: process.env.E2E_PROJECT_PASSWORD ?? "e2e-project-password",
};

export interface Dataset {
  did: number;
  name: string;
  ownerEmail: string;
}

/** A model, as a test needs to know it. */
export interface Model {
  mid: number;
  name: string;
  ownerEmail: string;
}

/** A project, as a test needs to know it. */
export interface Project {
  rid: number;
  name: string;
}

/** The kinds of resource whose catalog records the tests read, as the catalog's paths name them. */
export type CatalogKind = "workflows" | "datasets" | "conversations" | "projects";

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

/** A chat with the agent, as the catalog lists it: a conversation, by its rid. */
export interface Chat {
  rid: number;
  name: string;
  /** What this user may do with it: OWN for their own, READ or WRITE for one shared with them. */
  accessLevel: "READ" | "WRITE" | "OWN";
  /** The workflow it is about, once it has one. */
  workflow?: { rid: number; name: string };
}

/** An external resource, as the catalog says it: a repository on GitHub, pinned at a commit. */
export interface ExternalResource {
  rid: number;
  name: string;
  url: string;
  revision: string;
  /** The chat it was added in, when one added it. */
  createdIn?: { rid: number; name: string };
}

/** An environment of the catalog, with what the tests read of its newest version. */
export interface Environment {
  rid: number;
  name: string;
  latest: { vno: number; requirements: string[] };
}

/** Who a resource is shared with, as the catalog says it for every kind (GET /api/v1/{kind}/{rid}/access). */
export interface ResourceAccess {
  owner: { uid: number; name: string; email?: string };
  /** The people it is shared with itself. Its owner is not one, nor is whoever has it through a chat. */
  entries: { user: { uid: number; name: string; email?: string }; privilege: Privilege }[];
  /** For a chat: what it made, which whoever the chat is shared with has too. */
  follows?: { rid: number; kind: string; name: string }[];
  /** For something a chat made: that chat. */
  through?: { rid: number; name: string };
}

/**
 * Every dataset, model, workflow, project and environment a test makes has a name that starts with this, so that the
 * tests can delete them all.
 */
const testDatasetPrefix = "e2e-";

/**
 * A name that no other test uses, e2e-<task>-<random>. The random part is digits alone: the Dashboard's search looks for
 * each part of a name by itself, and does not find one that starts with two letters and a digit, such as "ab12".
 */
function uniqueName(task: string): string {
  return `${testDatasetPrefix}${task}-${randomInt(1e9)}`;
}

/** The computing unit the tests execute on. Its name does not start with the prefix: it is kept, not deleted. */
const testUnitName = "End-to-end tests";

/** The warehouse executions keep their results in, where the deployment asks for one. It is kept too. */
const testWarehouseName = "end-to-end-tests";

/**
 * The Texera API, signed in as one user. Tests use it to set up what a scenario starts from and to check what
 * the app does not show. A test deletes no dataset itself, as tests run in parallel and another test's list may be
 * loading it: global-setup.ts deletes them all once the tests are done.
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
    // Only these two: the sign-in takes nothing else, such as the email an account of the tests has too.
    const { username, password } = user;
    const response = await anonymous.post("/api/auth/login", { data: { username, password } });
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
    return uniqueName(task);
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
    await this.stage("dataset", dataset, file);
  }

  /** Makes a version of everything staged in the dataset. The server names it "v<n> - <description>". */
  async createVersion(dataset: Dataset, description: string): Promise<void> {
    await this.api.post(`/api/dataset/${dataset.did}/version/create`, {
      headers: { "Content-Type": "text/plain" },
      data: description,
    });
  }

  /** Creates a private model with no versions. A test names it as it names a dataset (datasetName). */
  async createModel(name: string): Promise<Model> {
    const response = await this.api.post("/api/model/create", {
      data: {
        modelName: name,
        modelDescription: "",
        isModelPublic: false,
        isModelDownloadable: true,
        framework: "other",
        format: "",
      },
    });
    const { model, ownerEmail } = (await response.json()) as DashboardModel;
    return { mid: model.mid, name: model.name, ownerEmail };
  }

  /** Stages a file in the model, as uploadFile stages one in a dataset. */
  async uploadModelFile(model: Model, file: FilePayload): Promise<void> {
    await this.stage("model", model, file);
  }

  /** Makes a version of everything staged in the model. The server names it "v<n> - <description>". */
  async createModelVersion(model: Model, description: string): Promise<void> {
    await this.api.post(`/api/model/${model.mid}/version/create`, {
      headers: { "Content-Type": "text/plain" },
      data: description,
    });
  }

  /** Lets someone else read a model ("READ"), or change it too ("WRITE"): the account is named by its email. */
  async shareModel({ mid }: Model, email: string, privilege: Privilege): Promise<void> {
    await this.api.put(`/api/access/model/grant/${mid}/${encodeURIComponent(email)}/${privilege}`);
  }

  /** Takes a model back from someone it was shared with. */
  async unshareModel({ mid }: Model, email: string): Promise<void> {
    await this.api.delete(`/api/access/model/revoke/${mid}/${encodeURIComponent(email)}`);
  }

  /** The upload of one file into what is staged of a dataset or of a model, in one part. */
  private async stage(
    kind: "dataset" | "model",
    { name, ownerEmail }: { name: string; ownerEmail: string },
    file: FilePayload
  ): Promise<void> {
    const upload = { ownerEmail, [`${kind}Name`]: name, filePath: file.name };
    const size = file.buffer.length;
    await this.api.post(`/api/${kind}/multipart-upload`, {
      params: { type: "init", ...upload, fileSizeBytes: size, partSizeBytes: size },
      data: {},
    });
    await this.api.post(`/api/${kind}/multipart-upload/part`, {
      params: { ...upload, partNumber: 1 },
      headers: { "Content-Type": "application/octet-stream" },
      data: file.buffer,
    });
    await this.api.post(`/api/${kind}/multipart-upload`, { params: { type: "finish", ...upload }, data: {} });
  }

  /** A workflow name that no other test uses, e2e-<task>-<random>. */
  workflowName(task: string): string {
    return uniqueName(task);
  }

  /**
   * Creates a workflow with nothing on its canvas: in a project, as a page does while the user works in one, or for a
   * chat, as its agent does. It goes into no project otherwise.
   */
  async createWorkflow(name: string, { project, chat }: { project?: number; chat?: number } = {}): Promise<Workflow> {
    const content: WorkflowContent = {
      versions: [],
      externalResources: [],
      results: [],
      resultVersions: [],
      operations: [],
      reads: [],
      notes: [],
      settings: { dataTransferBatchSize: 400 },
    };
    const headers = {
      ...(project !== undefined && { "Texera-Project": String(project) }),
      ...(chat !== undefined && { "Texera-Conversation": String(chat) }),
    };
    const response = await this.api.post("/api/workflow/create", {
      data: { name, content: JSON.stringify(content) },
      headers,
    });
    const { workflow } = (await response.json()) as { workflow: Workflow };
    return { wid: workflow.wid, name: workflow.name };
  }

  /** A workflow this user may open, by its id: what a test knows of one that the agent started. */
  async workflow(wid: number): Promise<Workflow> {
    const response = await this.api.get(`/api/workflow/${wid}`);
    const { name } = (await response.json()) as { name: string };
    return { wid, name };
  }

  /** This user's own workflows of these names, in the order of the names: those a loader made, for one. */
  async workflowsNamed(names: string[]): Promise<Workflow[]> {
    const response = await this.api.get("/api/workflow/list");
    const listed = (await response.json()) as { workflow: Workflow; isOwner: boolean }[];
    return names.flatMap(name => {
      const found = listed.find(({ workflow, isOwner }) => isOwner && workflow.name === name);
      return found ? [{ wid: found.workflow.wid, name: found.workflow.name }] : [];
    });
  }

  /** What is saved of a workflow. */
  async workflowContent({ wid }: Workflow): Promise<WorkflowContent> {
    const response = await this.api.get(`/api/workflow/${wid}`);
    return JSON.parse(((await response.json()) as { content: string }).content) as WorkflowContent;
  }

  /**
   * Whether the service has closed every execution of a workflow: once it has closed an execution, the execution has
   * added the versions it computed of the results the workflow keeps.
   */
  async executionsClosed({ wid }: Workflow): Promise<boolean> {
    const listed = (await (await this.api.get(`/api/executions/${wid}`)).json()) as { eId: number }[];
    const states = await Promise.all(
      listed.map(
        async ({ eId }) => (await (await this.api.get(`/api/executions/${eId}/state`)).json()) as { open: boolean }
      )
    );
    return states.every(({ open }) => !open);
  }

  /** The numbers of the versions of the result a workflow keeps under a name, newest first: none where it keeps none. */
  async keptVersions({ wid }: Workflow, name: string): Promise<number[]> {
    const response = await this.api.get(`/api/results/workflows/${wid}/kept`);
    const kept = (await response.json()) as { name: string; versions: { vno: number }[] }[];
    return kept.find(result => result.name === name)?.versions.map(({ vno }) => vno) ?? [];
  }

  /**
   * Lets someone else open a workflow: to look at it ("READ"), or to change it too ("WRITE"). It is shared as every
   * kind of resource is, through the catalog, which knows a person by their id: the account is found by its email.
   */
  async shareWorkflow({ wid }: Workflow, email: string, privilege: Privilege): Promise<void> {
    const found = await this.api.get("/api/v1/users", { params: { email } });
    const { uid } = (await found.json()) as { uid: number };
    await this.api.put(`/api/v1/workflows/${wid}/access/${uid}`, { data: { privilege } });
  }

  /** Who a workflow or a chat is shared with, as the catalog says it, to whoever may read it. */
  async access(kind: "workflows" | "conversations", rid: number): Promise<ResourceAccess> {
    const response = await this.api.get(`/api/v1/${kind}/${rid}/access`);
    return (await response.json()) as ResourceAccess;
  }

  /** A project name that no other test uses, e2e-<task>-<random>. */
  projectName(task: string): string {
    return uniqueName(task);
  }

  /** The project a resource is in, as the catalog says it to this user: its rid, or undefined for none. */
  async projectOf(kind: CatalogKind, rid: number): Promise<number | undefined> {
    const response = await this.api.get(`/api/v1/${kind}/${rid}`);
    return ((await response.json()) as { project?: { rid: number } }).project?.rid;
  }

  /** Has this user work in no project from now on, as "All" at the top of the navigation does. */
  async workInNoProject(): Promise<void> {
    await this.api.delete("/api/user/config/working_project", { failOnStatusCode: false });
  }

  /** Deletes a project of this user's. What is in it stays, in no project. */
  async deleteProject(rid: number): Promise<void> {
    await this.api.delete(`/api/v1/projects/${rid}`, { failOnStatusCode: false });
  }

  /** Deletes every project of this user's that a test made, as its name tells. */
  async deleteTestProjects(): Promise<void> {
    const response = await this.api.get("/api/v1/projects", { params: { limit: 100 } });
    const { items } = (await response.json()) as { items: { rid: number; name: string; accessLevel: string }[] };
    for (const { rid, name, accessLevel } of items) {
      if (accessLevel === "OWN" && name.startsWith(testDatasetPrefix)) await this.deleteProject(rid);
    }
  }

  /** Deletes one workflow of this user's: what a test does when others of the user's tests may be going on. */
  async deleteWorkflow({ wid }: Workflow): Promise<void> {
    await this.api.post("/api/workflow/delete", { data: { wids: [wid] }, failOnStatusCode: false });
  }

  /** Deletes every workflow of this user's that a test made, as its name tells, with the chats about it. */
  async deleteTestWorkflows(): Promise<void> {
    const response = await this.api.get("/api/workflow/list");
    const made = ((await response.json()) as { workflow: Workflow; isOwner: boolean }[])
      .filter(({ workflow, isOwner }) => isOwner && workflow.name.startsWith(testDatasetPrefix))
      .map(({ workflow }) => workflow);
    if (made.length === 0) return;
    for (const workflow of made) await this.deleteChats(workflow);
    await this.api.post("/api/workflow/delete", { data: { wids: made.map(({ wid }) => wid) } });
  }

  /** Deletes every dataset of this user's that a test made, as its name tells. */
  async deleteTestDatasets(): Promise<void> {
    const response = await this.api.get("/api/dataset/list");
    for (const { dataset, isOwner } of (await response.json()) as DashboardDataset[]) {
      if (isOwner && dataset.name.startsWith(testDatasetPrefix)) await this.api.delete(`/api/dataset/${dataset.did}`);
    }
  }

  /** Deletes every model of this user's that a test made, as its name tells. */
  async deleteTestModels(): Promise<void> {
    const response = await this.api.get("/api/model/list");
    for (const { model, isOwner } of (await response.json()) as DashboardModel[]) {
      if (isOwner && model.name.startsWith(testDatasetPrefix)) await this.api.delete(`/api/model/${model.mid}`);
    }
  }

  /** The id of the environment that comes with Texera of this key, such as `scikit-learn`, if this Texera has it. */
  async builtinEnvironment(key: string): Promise<number | undefined> {
    const response = await this.api.get("/api/v1/environments", { params: { limit: 200 } });
    const { items } = (await response.json()) as { items: (Environment & { builtinKey?: string })[] };
    return items.find(({ builtinKey }) => builtinKey === key)?.rid;
  }

  /** The user's own environment of that name, if they have one. */
  async environmentNamed(name: string): Promise<Environment | undefined> {
    return (await this.ownEnvironments()).find(environment => environment.name === name);
  }

  /**
   * Makes an environment of the user's on Default's newest version that adds `requirements`, and waits until it is
   * built for this Texera's Python runtime: the first one based on Default waits for Default's, minutes on a new stack.
   */
  async createBuiltEnvironment(name: string, requirements: string[]): Promise<Environment> {
    const created = await this.api.post("/api/v1/environments", {
      data: { name, requirements, gpu: false },
      failOnStatusCode: false,
    });
    if (!created.ok()) throw new Error(`Could not make an environment: ${created.status()} ${await created.text()}`);
    return this.builtNewest(((await created.json()) as Environment).rid, name);
  }

  /** Adds a version of the user's environment `rid` that adds `requirements`, and waits until it is built. */
  async addBuiltVersion(rid: number, requirements: string[]): Promise<Environment> {
    const created = await this.api.post(`/api/v1/environments/${rid}/versions`, {
      data: { requirements },
      failOnStatusCode: false,
    });
    if (!created.ok()) throw new Error(`Could not add a version: ${created.status()} ${await created.text()}`);
    return this.builtNewest(rid, `Environment ${rid}`);
  }

  /** The environment `rid` once its newest version is built for this Texera's Python runtime, on CPUs. */
  private async builtNewest(rid: number, name: string): Promise<Environment> {
    const deadline = Date.now() + 8 * 60_000;
    for (;;) {
      const environment = (await (await this.api.get(`/api/v1/environments/${rid}`)).json()) as Environment & {
        latest: { builds: { current: boolean; hardware: string; status: string; error?: string }[] };
      };
      const build = environment.latest.builds.find(each => each.current && each.hardware === "CPU");
      if (build?.status === "READY") return environment;
      if (build?.status === "FAILED") throw new Error(`${name} could not be built: ${build.error}`);
      if (Date.now() > deadline) throw new Error(`${name} was not built within eight minutes: ${build?.status}`);
      await new Promise(resolve => setTimeout(resolve, 2000));
    }
  }

  /** Deletes every environment of this user's that a test made, as its name tells. */
  async deleteTestEnvironments(): Promise<void> {
    for (const { rid, name } of await this.ownEnvironments()) {
      if (name.startsWith(testDatasetPrefix)) {
        await this.api.delete(`/api/v1/environments/${rid}`, { failOnStatusCode: false });
      }
    }
  }

  /** The user's own environments: not those that come with Texera, which the admin may change too. */
  private async ownEnvironments(): Promise<Environment[]> {
    const response = await this.api.get("/api/v1/environments", { params: { limit: 200 } });
    const { items } = (await response.json()) as {
      items: (Environment & { accessLevel: string; builtinKey?: string })[];
    };
    return items.filter(({ accessLevel, builtinKey }) => accessLevel === "OWN" && builtinKey === undefined);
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
    if (unitType === "kubernetes") return this.startKubernetesUnit();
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

  /**
   * The unit the user executes the tests on, which there is once this returns (ensureComputingUnit), with its id:
   * a test that ends it (terminateUnit) leaves the user as a new backend has them, with no unit.
   */
  async testUnit(): Promise<{ cuid: number; name: string }> {
    await this.ensureComputingUnit();
    const response = await this.api.get("/api/computing-unit");
    const units = (await response.json()) as { computingUnit: { cuid: number; name: string } }[];
    const unit = units.find(({ computingUnit }) => computingUnit.name === testUnitName);
    if (!unit) throw new Error(`The user has no computing unit named ${testUnitName}.`);
    return { cuid: unit.computingUnit.cuid, name: testUnitName };
  }

  /**
   * Starts the user's unit as a pod, of the smallest size the deployment offers, and waits until it runs: the editor
   * executes only on a unit that is running, and a pod takes about a minute to start.
   */
  private async startKubernetesUnit(): Promise<void> {
    const limits = (await (await this.api.get("/api/computing-unit/limits")).json()) as {
      cpuLimitOptions: string[];
      memoryLimitOptions: string[];
      gpuLimitOptions: string[];
    };
    const created = await this.api.post("/api/computing-unit/create", {
      data: {
        unitType,
        name: testUnitName,
        cpuLimit: limits.cpuLimitOptions[0],
        memoryLimit: limits.memoryLimitOptions[0],
        gpuLimit: limits.gpuLimitOptions[0],
        jvmMemorySize: "1G",
        shmSize: "64Mi",
      },
      failOnStatusCode: false,
    });
    if (!created.ok()) throw new Error(`Could not start a computing unit: ${created.status()} ${await created.text()}`);
    const deadline = Date.now() + 5 * 60_000;
    for (;;) {
      const listed = (await (await this.api.get("/api/computing-unit")).json()) as {
        computingUnit: { name: string };
        status: string;
      }[];
      const status = listed.find(({ computingUnit }) => computingUnit.name === testUnitName)?.status;
      if (status === "Running") return;
      if (Date.now() > deadline) throw new Error(`The computing unit did not start within five minutes: ${status}`);
      await new Promise(resolve => setTimeout(resolve, 2000));
    }
  }

  /**
   * Starts a unit of the cluster named `name` with `workers` worker nodes beside its main node, each of the smallest
   * size the deployment offers, and waits until the pod of every node runs. Only a deployment on Kubernetes
   * (E2E_UNIT=kubernetes) makes one.
   */
  async startUnitWithWorkers(name: string, workers: number): Promise<{ cuid: number; name: string }> {
    const limits = (await (await this.api.get("/api/computing-unit/limits")).json()) as {
      cpuLimitOptions: string[];
      memoryLimitOptions: string[];
      gpuLimitOptions: string[];
    };
    const size = {
      cpuLimit: limits.cpuLimitOptions[0],
      memoryLimit: limits.memoryLimitOptions[0],
      gpuLimit: limits.gpuLimitOptions[0],
      jvmMemorySize: "1G",
    };
    const created = await this.api.post("/api/computing-unit/create", {
      data: { unitType: "kubernetes", name, ...size, shmSize: "64Mi", workers: [{ ...size, count: workers }] },
      failOnStatusCode: false,
    });
    if (!created.ok()) throw new Error(`Could not start a computing unit: ${created.status()} ${await created.text()}`);
    const { cuid } = ((await created.json()) as { computingUnit: { cuid: number } }).computingUnit;
    const deadline = Date.now() + 5 * 60_000;
    for (;;) {
      const nodes = (await (await this.api.get(`/api/computing-unit/${cuid}/nodes`)).json()) as { phase: string }[];
      if (nodes.length === workers + 1 && nodes.every(({ phase }) => phase === "Running")) return { cuid, name };
      if (Date.now() > deadline) {
        throw new Error(`The nodes of the unit did not start within five minutes: ${JSON.stringify(nodes)}`);
      }
      await new Promise(resolve => setTimeout(resolve, 2000));
    }
  }

  /** Ends a unit, and with it the pods of its nodes: an answer other than success fails the test. */
  async terminateUnit(cuid: number): Promise<void> {
    const ended = await this.api.delete(`/api/computing-unit/${cuid}/terminate`, { failOnStatusCode: false });
    if (!ended.ok()) throw new Error(`Could not end computing unit ${cuid}: ${ended.status()} ${await ended.text()}`);
  }

  /** Whether this user may read a dataset or a model of that name, their own or one shared with them. */
  async has(kind: "dataset" | "model", name: string): Promise<boolean> {
    const response = await this.api.get(`/api/${kind}/list`);
    const listed = (await response.json()) as Record<string, { name: string } | undefined>[];
    return listed.some(each => each[kind]?.name === name);
  }

  /**
   * The name of the dataset or the model of that id, which a version on a workflow names it by, if this user may read
   * it: their own, or one shared with them.
   */
  async nameOf(kind: "dataset" | "model", id: number): Promise<string | undefined> {
    const response = await this.api.get(`/api/${kind}/list`);
    if (kind === "dataset") {
      return ((await response.json()) as DashboardDataset[]).find(({ dataset }) => dataset.did === id)?.dataset.name;
    }
    return ((await response.json()) as DashboardModel[]).find(({ model }) => model.mid === id)?.model.name;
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

  /**
   * The chats with the agent that this user may read, their own and those shared with them, the one written in last
   * first: all of them, or those about a workflow. The catalog keeps them (GET /api/v1/conversations).
   */
  async chats(workflow?: Workflow): Promise<Chat[]> {
    const response = await this.api.get("/api/v1/conversations", {
      params: { limit: 200, ...(workflow && { workflow: workflow.wid }) },
      failOnStatusCode: false,
    });
    if (!response.ok()) return [];
    return ((await response.json()) as { items: Chat[] }).items;
  }

  /** The external resources this user may read, their own and those shared with them (GET /api/v1/external-resources). */
  async externalResources(): Promise<ExternalResource[]> {
    const response = await this.api.get("/api/v1/external-resources", {
      params: { limit: 200 },
      failOnStatusCode: false,
    });
    if (!response.ok()) return [];
    return ((await response.json()) as { items: ExternalResource[] }).items;
  }

  /** One external resource, as the catalog says it now. */
  async externalResource(rid: number): Promise<ExternalResource> {
    const response = await this.api.get(`/api/v1/external-resources/${rid}`);
    return (await response.json()) as ExternalResource;
  }

  /** Deletes what Texera keeps of one external resource of this user's own: the repository stays where it is. */
  async deleteExternalResource(rid: number): Promise<void> {
    await this.api.delete(`/api/v1/external-resources/${rid}`, { failOnStatusCode: false });
  }

  /** Deletes one chat of this user's own, with its messages. What it made stays. */
  async deleteChat(rid: number): Promise<void> {
    await this.api.delete(`/api/v1/conversations/${rid}`, { failOnStatusCode: false });
  }

  /**
   * Deletes every chat about a workflow that is this user's own, which only its owner may. A test deletes the chats
   * it made and no others: the chats are kept, and whoever uses the deployment has theirs.
   */
  async deleteChats(workflow: Workflow): Promise<void> {
    for (const { rid, accessLevel } of await this.chats(workflow)) {
      if (accessLevel === "OWN") await this.deleteChat(rid);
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

/** How the API returns a model, with the fields used here. */
interface DashboardModel {
  model: { mid: number; name: string };
  ownerEmail: string;
  isOwner: boolean;
}
