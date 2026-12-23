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

// A workflow's graph, read and changed by whoever is not at its canvas, as an agent (api/catalog/kinds/workflow.tsp):
//
//   GET   /rooms/<workflow id>/graph                  -> WorkflowGraph
//   PATCH /rooms/<workflow id>/graph    WorkflowEdit  -> EditedWorkflow
//
// It is read as the room holds it, saved or not. A change is a batch, checked against the room's workflow as a whole
// (edit.ts) and made there as one change, which everyone in the room sees at once and the service saves; one with a
// mistake changes nothing, and nobody in the room is told of it. The agent that makes a change is seen at the
// operations it wrote.

import type { EditedOperation, EditedWorkflow, WorkflowEdit, WorkflowGraph } from "@/lib/contract/gen/types.gen";
import { applyChanges, readContent } from "@/lib/workflow/document";
import { readingOrder } from "@/lib/workflow/graph";
import type { WorkflowContent } from "@/lib/workflow/model";
import { planEdit } from "./edit";
import { lookUp } from "./edit-catalog";
import { type ApiContext, type ApiRequest, jsonOf, type OpenedWorkflow, openWorkflow, Refusal, within } from "./http";
import { type Findings, findingsOf, operationOf, resourcesOf, settingsOf } from "./workflow-graph";

const route = /^\/rooms\/(\d+)\/graph\/?$/;

/** Whether a request is one for a workflow's graph. */
export function isGraphRequest(path: string): boolean {
  return route.test(path);
}

/** Answers a request for a workflow's graph. */
export async function answerGraphRequest(
  request: ApiRequest,
  context: ApiContext
): Promise<WorkflowGraph | EditedWorkflow> {
  const [, rid] = route.exec(request.path) ?? [];
  if (request.method !== "GET" && request.method !== "PATCH") {
    throw new Refusal(405, `${request.method} is not done here.`);
  }
  const opened = await openWorkflow(request, context, Number(rid));
  return request.method === "GET" ? readGraph(opened, context) : editGraph(request, opened, context);
}

async function readGraph(
  { workflowId, room, token }: OpenedWorkflow,
  { instance, backend }: ApiContext
): Promise<WorkflowGraph> {
  const content = await within(instance, room, token, readContent);
  const findings = await findingsOf(workflowId, content, backend, token);
  return {
    workflow: workflowId,
    resources: resourcesOf(content),
    operations: operationsOf(content, readingOrder(content)).map(each => ({
      ...operationOf(content, each, findings),
      settings: settingsOf(each),
    })),
    ...notCompiled(findings),
  };
}

async function editGraph(
  { agent, body }: ApiRequest,
  { workflowId, room, token, readonly }: OpenedWorkflow,
  { instance, backend, agents }: ApiContext
): Promise<EditedWorkflow> {
  if (readonly) throw new Refusal(403, "This user may only look at the workflow.");
  const edit = (jsonOf(body) ?? {}) as WorkflowEdit;
  if (!edit.operations?.length && !edit.delete?.length) {
    throw new Refusal(400, "The batch is empty: give operations to write, things to delete, or both.");
  }
  // What the batch is checked with is asked for first: the check and the change are one step in the room.
  const [schemas, lookedUp] = await Promise.all([backend.operatorTypes(), lookUp(edit, backend, token)]);
  const { before, content, written, bereft, takenOff } = await within(instance, room, token, doc => {
    const before = readContent(doc);
    const planned = planEdit(before, edit, schemas, lookedUp);
    applyChanges(doc, before, planned.content);
    return { ...planned, before, content: readContent(doc) };
  });
  if (agent) agents.see(room, agent.name, token, [...written.values()]);

  // The change is made. What cannot be found out about it now is left out of the answer: an error would tell the agent
  // that it was not made, and it would make it again.
  const [version, findings] = await Promise.all([
    backend.newestVersion(workflowId, token).catch(() => undefined),
    findingsOf(workflowId, content, backend, token),
  ]);
  const namesOfNew = new Map([...written].filter(([name, id]) => name !== id).map(([name, id]) => [id, name]));
  return {
    workflow: workflowId,
    ...(version !== undefined && { version }),
    operations: operationsOf(content, [...written.values(), ...bereft]).map((each): EditedOperation => {
      const writtenAs = namesOfNew.get(each.id);
      return { ...operationOf(content, each, findings), ...(writtenAs !== undefined && { writtenAs }) };
    }),
    takenOff: resourcesOf(before).filter(resource => takenOff.has(resource.id)),
    ...notCompiled(findings),
  };
}

/** The operations of a workflow by their ids, in their order. */
const operationsOf = (content: WorkflowContent, ids: string[]) =>
  ids.flatMap(id => content.operations.find(operation => operation.id === id) ?? []);

const notCompiled = ({ notCompiled }: Findings) => (notCompiled === undefined ? {} : { notCompiled });
