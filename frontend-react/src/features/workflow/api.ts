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

// The calls the app makes for workflows, beyond what every kind of resource shares (finding workflows and
// sharing them go through components/resource/api.ts): the Dashboard Service's /workflow endpoints
// (WorkflowResource.scala), its list of operator types, and the compiling service.

import { queryOptions } from "@tanstack/react-query";
import { provenanceOf, resourceKey } from "@/components/resource/api";
import { api } from "@/lib/api-client";
import { inProject, type Resource, type ResourceDeletion } from "@/lib/resource";
import type { Reader } from "@/lib/sign-in";
import { type CompilationAnswer, type Compilation, readCompilation } from "@/lib/workflow/compilation";
import { emptyContent, parseContent, type WorkflowContent } from "@/lib/workflow/model";
import type { OperatorMetadata } from "@/lib/workflow/operator-schema";
import { historyOf, type VersionRecord } from "@/lib/workflow/versions";

/**
 * A workflow as its page opens it, with what the catalog says of it: the chat that made it, if one did, the project it
 * is in, the chat or the project through which it reached the user, if that is how it did, and what the user may do
 * with it, which tells its owner from the others. Each is absent where the catalog cannot say.
 */
export interface Workflow
  extends Pick<Resource, "createdIn" | "project" | "sharedThrough">, Partial<Pick<Resource, "access">> {
  id: number;
  name: string;
  description: string;
  content: WorkflowContent;
  /** Whoever reads the workflow may look at it but not change it. */
  readonly: boolean;
  /**
   * This is the public copy of a public workflow, which whoever it is not shared with is given: as its owner pinned
   * it, or as it is now. Its owner and the people it is shared with are given the working copy, which they edit.
   */
  publicCopy: boolean;
}

/** A workflow as the server sends it (WorkflowWithPrivilege). Its content is JSON in a string. */
interface WorkflowAnswer {
  wid: number;
  name: string;
  description: string | null;
  content: string | null;
  readonly: boolean;
  publicCopy: boolean;
}

/**
 * One workflow, with everything on its canvas, as whoever reads it is given it. The user it is theirs or shared with
 * has its working copy, and where the catalog says it came from. Any other user has the public copy of a public one,
 * and so does a guest, from the address anyone may ask.
 */
export function workflowQuery(id: number, reader: Reader = "user") {
  const ref = { kind: "workflow" as const, id };
  return queryOptions({
    queryKey: resourceKey(ref, reader),
    queryFn: async (): Promise<Workflow> => {
      const [{ wid, name, description, content, readonly, publicCopy }, provenance] = await Promise.all([
        api<WorkflowAnswer>(reader === "guest" ? `/workflow/publicised/${id}` : `/workflow/${id}`),
        // The catalog answers the user alone.
        reader === "guest" ? {} : provenanceOf(ref),
      ]);
      return {
        id: wid,
        name,
        description: description ?? "",
        content: parseContent(content),
        readonly,
        publicCopy,
        ...provenance,
      };
    },
  });
}

/** Saves a workflow's name, description and content. Each save that changes the content makes a version. */
export function saveWorkflow({
  id,
  name,
  description,
  content,
}: Pick<Workflow, "id" | "name" | "description" | "content">): Promise<void> {
  return api("/workflow/persist", {
    method: "POST",
    json: { wid: id, name, description, content: JSON.stringify(content) },
    responseType: "void",
  });
}

/**
 * Creates a workflow owned by the signed-in user, empty or with what is given, in a project or in none, and returns
 * its id.
 */
export async function createWorkflow(
  name: string,
  { content = emptyContent, project }: { content?: WorkflowContent; project?: number } = {}
): Promise<number> {
  const created = await api<{ workflow: { wid: number } }>("/workflow/create", {
    method: "POST",
    json: { name, content: JSON.stringify(content) },
    headers: inProject(project),
  });
  return created.workflow.wid;
}

/**
 * Copies a public workflow, as everyone it is not shared with sees it, into a new workflow of the user's, in a project
 * or in none, and returns its id.
 */
export function cloneWorkflow(id: number, project?: number): Promise<number> {
  return api<number>(`/workflow/clone/${id}`, { method: "POST", json: {}, headers: inProject(project) });
}

/** Every version of a workflow, newest first, each the workflow as it was saved (WorkflowVersionResource.scala). */
export function workflowHistoryQuery(id: number) {
  return queryOptions({
    queryKey: [...resourceKey({ kind: "workflow", id }), "history"],
    queryFn: async () => historyOf(await api<VersionRecord[]>(`/version/${id}`)),
  });
}

/**
 * Deletes a workflow with its versions and the results of its executions. Only its owner may: the server
 * answers anyone else as if it had deleted the workflow, so the app offers "Delete" to the owner alone.
 */
export const workflowDeletion: ResourceDeletion = {
  run: id => api("/workflow/delete", { method: "POST", json: { wids: [id] }, responseType: "void" }),
  consequence: "Its versions and the results of its executions are deleted too.",
};

/** Every operator type the backend offers. It is the same for everyone until the backend is deployed again. */
export function operatorMetadataQuery() {
  return queryOptions({
    queryKey: ["operatorMetadata"],
    queryFn: () => api<OperatorMetadata>("/resources/operator-metadata"),
    staleTime: Infinity,
  });
}

/** Compiles a workflow: the columns each operator puts out, and why an operator does not compile. */
export async function compile(workflow: WorkflowContent): Promise<Compilation> {
  const answer = await api<CompilationAnswer>("/compile", { method: "POST", json: workflow });
  return readCompilation(answer, workflow);
}

/** The workflow as a Python script that does what it does, as far as the compiling service can translate it. */
export async function workflowToPython(workflow: WorkflowContent): Promise<string> {
  const answer = await api<{ type: "success"; pythonCode: string } | { type: "failure"; errorMessage: string }>(
    "/workflow-to-python",
    { method: "POST", json: workflow }
  );
  if (answer.type === "failure") throw new Error(answer.errorMessage);
  return answer.pythonCode;
}
