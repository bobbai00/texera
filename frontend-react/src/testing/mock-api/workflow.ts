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

// The workflow endpoints of the Dashboard Service that the app calls (WorkflowResource.scala,
// SystemMetadataResource.scala) and the compiling service (WorkflowCompilationResource.scala), with the fields
// the app reads, in the servers' shapes.

import { http, HttpResponse } from "msw/http";
import { sameValue } from "@/lib/workflow/diff";
import { emptyContent, parseContent, type Point, type WorkflowContent } from "@/lib/workflow/model";
import type { VersionRecord } from "@/lib/workflow/versions";
import { admin } from "../fixtures";
import { operatorMetadata } from "../workflow";
import { errorResponse, type MockPrivilege, type MockResource, nextRid, privilegeOf, projectOfRequest } from "./access";
import { signedInUser } from "./auth";
import { evaluate } from "./engine";
import { type LogicalPlan, planOf, versionPathsOf, WorkflowRefused } from "./plan";
import type { MockDb } from "./index";

/** A workflow. Its owner, and who it is shared with, are in db.resources. */
export interface MockWorkflow {
  wid: number;
  name: string;
  description: string | null;
  /** Everything on its canvas, as JSON in a string. */
  content: string;
  /** In epoch milliseconds. */
  creationTime: number;
  lastModifiedTime: number;
  /** What each save that changed more than where nodes stand saved, and when, oldest first: the workflow's versions. */
  saves: [time: number, content: WorkflowContent][];
}

/** A workflow as a test describes it. Only the name is needed; the owner is the admin, and the canvas is empty. */
export interface WorkflowSeed {
  name: string;
  description?: string | null;
  content?: WorkflowContent;
  ownerUid?: number;
  /** Whether anyone may open it, as its public copy. Private, unless said. */
  isPublic?: boolean;
  grants?: MockResource["grants"];
  /** The chat that made it, by its id, for a workflow that an agent started. */
  createdIn?: number;
  /** The project it is in, by its rid. Left out, it is in the project of the chat that made it, if it is in one. */
  project?: number;
  creationTime?: number;
  /** What each save saved, and when, oldest first. The last is the workflow's content, in place of `content`. */
  saves?: [time: number, content: WorkflowContent][];
}

/** Adds a workflow, as if its owner had made it, and returns it. */
export function addWorkflow(db: MockDb, seed: WorkflowSeed): MockWorkflow {
  const {
    name,
    description = null,
    content = emptyContent,
    ownerUid = admin.uid,
    isPublic = false,
    grants = [],
  } = seed;
  const creationTime = seed.creationTime ?? Date.UTC(2026, 10, 12, 12);
  const saves = seed.saves ?? [[creationTime, content]];
  // What a chat makes goes into the chat's project (Resources.tryCreate).
  const project = seed.project ?? db.resources.find(each => each.id === seed.createdIn)?.project;
  const workflow: MockWorkflow = {
    wid: nextRid(db),
    name,
    description,
    content: JSON.stringify(saves.at(-1)![1]),
    creationTime,
    lastModifiedTime: creationTime,
    saves,
  };
  db.workflows.push(workflow);
  db.resources.push({
    type: "workflow",
    id: workflow.wid,
    ownerUid,
    isPublic,
    grants,
    ...(seed.createdIn !== undefined && { createdIn: seed.createdIn }),
    ...(project !== undefined && { project }),
  });
  return workflow;
}

/**
 * A workflow as the search sends it (DashboardWorkflow, built by WorkflowSearchQueryBuilder.toEntry). The search
 * selects only some columns of the workflow, so content comes back null.
 */
export function dashboardWorkflow(
  db: MockDb,
  workflow: MockWorkflow,
  uid: number,
  accessLevel: MockPrivilege | "NONE"
) {
  const { ownerUid, isPublic } = db.resources.find(
    resource => resource.type === "workflow" && resource.id === workflow.wid
  )!;
  const { wid, name, description, creationTime, lastModifiedTime } = workflow;
  return {
    isOwner: ownerUid === uid,
    accessLevel,
    ownerName: db.users.find(user => user.uid === ownerUid)!.name,
    workflow: { wid, name, description, creationTime, lastModifiedTime, isPublic, content: null },
    ownerId: ownerUid,
    coverImage: null,
    hasUnpublishedChanges: false,
  };
}

/** The versions a backend keeps of these saves, newest first: each the whole workflow as its save saved it. */
export function recordsOf(saves: [time: number, content: WorkflowContent][]): VersionRecord[] {
  return saves
    .map(([time, content], index) => ({
      vId: index + 1,
      vNo: index + 1,
      creationTime: time,
      content: JSON.stringify(content),
    }))
    .reverse();
}

export function workflowHandlers(db: MockDb) {
  const resourceOf = (wid: number) =>
    db.resources.find(resource => resource.type === "workflow" && resource.id === wid);

  return [
    // GET /resources/operator-metadata -> {operators, groups}: every operator type, the same for everyone.
    http.get("/api/resources/operator-metadata", () => HttpResponse.json(operatorMetadata)),

    // GET /workflow/{wid} -> WorkflowWithPrivilege. Whoever may not change the workflow gets it read-only, and
    // whoever a public workflow is not shared with gets its public copy, and is told so.
    http.get<{ wid: string }>("/api/workflow/:wid", ({ request, params }) => {
      const user = signedInUser(db, request);
      if (user instanceof Response) return user;
      const workflow = db.workflows.find(candidate => candidate.wid === Number(params.wid));
      const isPublic = (workflow && resourceOf(workflow.wid)?.isPublic) ?? false;
      const privilege = workflow ? privilegeOf(db, resourceOf(workflow.wid)!, user.uid) : "NONE";
      if (!workflow || (privilege === "NONE" && !isPublic)) {
        return errorResponse(403, "No sufficient access privilege.");
      }
      const { wid, name, description, content, creationTime, lastModifiedTime } = workflow;
      return HttpResponse.json({
        wid,
        name,
        description,
        content,
        creationTime,
        lastModifiedTime,
        isPublished: isPublic,
        readonly: privilege !== "WRITE",
        defaultView: "CANVAS",
        publicCopy: privilege === "NONE",
      });
    }),

    // GET /version/{wid} -> [VersionEntry]: the workflow's versions, newest first, to whoever may see it. Anyone
    // else gets none (WorkflowVersionResource.retrieveVersionsOfWorkflow).
    http.get<{ wid: string }>("/api/version/:wid", ({ request, params }) => {
      const user = signedInUser(db, request);
      if (user instanceof Response) return user;
      const workflow = db.workflows.find(candidate => candidate.wid === Number(params.wid));
      if (!workflow || privilegeOf(db, resourceOf(workflow.wid)!, user.uid) === "NONE") return HttpResponse.json([]);
      return HttpResponse.json(recordsOf(workflow.saves));
    }),

    // POST /workflow/persist {wid, name, description, content}: saves the three fields, and makes a version when
    // the content differs from the newest version in more than where its nodes stand. A save that only moves nodes
    // makes none and leaves every version as it is: a version is never changed once it is written, because an
    // execution's record names the version that ran (WorkflowVersionResource.insertVersion). It answers with the
    // saved row.
    http.post("/api/workflow/persist", async ({ request }) => {
      const user = signedInUser(db, request);
      if (user instanceof Response) return user;
      const saved = (await request.json()) as Pick<MockWorkflow, "wid" | "name" | "description" | "content">;
      const workflow = db.workflows.find(candidate => candidate.wid === saved.wid);
      if (!workflow || privilegeOf(db, resourceOf(workflow.wid)!, user.uid) !== "WRITE") {
        return errorResponse(403, "No sufficient access privilege.");
      }
      const content = parseContent(saved.content);
      const newest = workflow.saves.at(-1);
      if (!newest || !sameButPlaces(newest[1], content)) workflow.saves.push([Date.now(), content]);
      Object.assign(workflow, { name: saved.name, description: saved.description, content: saved.content });
      return HttpResponse.json(workflow);
    }),

    // POST /workflow/create {name, content} -> DashboardWorkflow of a new workflow that the user owns, in the project
    // the Texera-Project header names, if it names one.
    http.post("/api/workflow/create", async ({ request }) => {
      const user = signedInUser(db, request);
      if (user instanceof Response) return user;
      const { name, content } = (await request.json()) as { name: string; content: string };
      const project = projectOfRequest(db, request, user.uid, "workflow");
      if (project instanceof Response) return project;
      const workflow = addWorkflow(db, {
        name,
        content: JSON.parse(content) as WorkflowContent,
        ownerUid: user.uid,
        creationTime: Date.now(),
        project,
      });
      return HttpResponse.json({ ...dashboardWorkflow(db, workflow, user.uid, "WRITE"), workflow });
    }),

    // POST /workflow/delete {wids}: deletes the workflows, all or none. A workflow that the user does not own stops
    // it, but the server swallows that refusal and answers as if it had deleted them (WorkflowResource.scala:625).
    http.post("/api/workflow/delete", async ({ request }) => {
      const user = signedInUser(db, request);
      if (user instanceof Response) return user;
      const { wids } = (await request.json()) as { wids: number[] };
      if (wids.every(wid => resourceOf(wid)?.ownerUid === user.uid)) {
        db.workflows = db.workflows.filter(workflow => !wids.includes(workflow.wid));
        db.resources = db.resources.filter(resource => resource.type !== "workflow" || !wids.includes(resource.id));
      }
      return new HttpResponse(null, { status: 204 });
    }),

    // POST /compile {operations, results, reads, ...} -> the columns of each result of an operation that is
    // compiled, by the result's id, and the operations that do not compile. A result whose columns are not known is
    // null. The mock's operators have one output each.
    http.post("/api/compile", async ({ request }) => {
      const user = signedInUser(db, request);
      if (user instanceof Response) return user;
      const workflow = (await request.json()) as WorkflowContent;
      let plan: LogicalPlan;
      try {
        plan = planOf(workflow, undefined, versionPathsOf(db, workflow));
      } catch (error) {
        if (!(error instanceof WorkflowRefused)) throw error;
        return errorResponse(400, error.message);
      }
      const { outputs, errors } = evaluate(plan, db.files);
      const operatorErrors = Object.fromEntries(
        Object.entries(errors).map(([operatorId, message]) => [
          operatorId,
          { type: { name: "COMPILATION_ERROR" }, message, details: "", operatorId, workerId: "" },
        ])
      );
      const compiled = new Set(plan.operators.map(({ operatorID }) => operatorID as string));
      return HttpResponse.json({
        resultSchemas: Object.fromEntries(
          workflow.results
            .filter(result => compiled.has(result.operation))
            .map(result => [result.id, outputs[result.operation]?.columns ?? null])
        ),
        operatorErrors,
      });
    }),
  ];
}

/**
 * Whether two states of a workflow are the same but for where their nodes stand, as the backend tells whether a save
 * makes a version (WorkflowContents.sameButPlaces): nodes and reads are matched by their ids, whatever order a list
 * has them in.
 */
function sameButPlaces(a: WorkflowContent, b: WorkflowContent): boolean {
  return sameValue(unplaced(a), unplaced(b));
}

/** A workflow with every node at one place and each list in the order of its ids, to compare all but places. */
function unplaced(content: WorkflowContent): WorkflowContent {
  const origin: Point = { x: 0, y: 0 };
  const byId = <T extends { id: string }>(nodes: T[]) =>
    nodes.toSorted((one, other) => (one.id < other.id ? -1 : one.id > other.id ? 1 : 0));
  const at = <T extends { id: string; position: Point }>(nodes: T[]) =>
    byId(nodes).map(node => ({ ...node, position: origin }));
  return {
    ...content,
    versions: at(content.versions),
    externalResources: at(content.externalResources),
    results: at(content.results),
    resultVersions: at(content.resultVersions),
    operations: at(content.operations),
    reads: byId(content.reads),
    notes: at(content.notes),
  };
}
