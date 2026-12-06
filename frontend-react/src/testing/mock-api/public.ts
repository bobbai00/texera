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

// What anyone may read of the public resources, and how they were received (DashboardResource.publicSearch,
// HubResource.scala, WorkflowResource.retrievePublicWorkflow), and copying a public workflow
// (WorkflowResource.cloneWorkflow). A resource is made public or private through the catalog (./catalog), as every
// kind is.

import { http, HttpResponse } from "msw/http";
import { errorResponse, privilegeOf, projectOfRequest } from "./access";
import { signedInUser } from "./auth";
import type { MockDb } from "./index";
import { foundOf, searchAnswer } from "./search";
import { addWorkflow } from "./workflow";

/** A like of a resource, by the person who likes it. */
export interface MockLike {
  type: "workflow" | "dataset" | "model";
  id: number;
  uid: number;
}

type PublicType = MockLike["type"];

export function publicHandlers(db: MockDb) {
  const resourceOf = (type: string, id: number) =>
    db.resources.find(resource => resource.type === type && resource.id === id);
  /** Who is signed in, if anyone: these answer people who are not, too. */
  const maybeSignedIn = (request: Request) => {
    const user = signedInUser(db, request);
    return user instanceof Response ? undefined : user;
  };
  return [
    // GET /dashboard/publicSearch?resourceType=&query=&orderBy=&start=&count=&owner=… -> everyone's public resources
    // of the type, searched as the user's own are. It searches as no one, whoever asks: the public ones alone, whatever
    // includePublic says.
    http.get("/api/dashboard/publicSearch", ({ request }) => {
      const query = new URL(request.url).searchParams;
      const type = query.get("resourceType") ?? "workflow";
      const uid = maybeSignedIn(request)?.uid ?? 0;
      const publicOnes = db.resources.filter(resource => resource.type === type && resource.isPublic);
      return searchAnswer(
        publicOnes.map(resource => foundOf(db, resource, uid)),
        query
      );
    }),

    // GET /hub/counts?entityType=&entityId=…&actionTypes=… -> how many like and copied each.
    http.get("/api/hub/counts", ({ request }) => {
      const query = new URL(request.url).searchParams;
      const type = query.get("entityType") as PublicType;
      return HttpResponse.json(
        query.getAll("entityId").map(id => ({
          entityId: Number(id),
          entityType: type,
          counts: {
            like: db.likes.filter(like => like.type === type && like.id === Number(id)).length,
            clone: db.clones.filter(wid => type === "workflow" && wid === Number(id)).length,
          },
        }))
      );
    }),

    // GET /hub/isLiked?entityId=&entityType= -> whether the signed-in user likes it.
    http.get("/api/hub/isLiked", ({ request }) => {
      const user = signedInUser(db, request);
      if (user instanceof Response) return user;
      const query = new URL(request.url).searchParams;
      const [type, id] = [query.get("entityType") as PublicType, Number(query.get("entityId"))];
      const isLiked = db.likes.some(like => like.type === type && like.id === id && like.uid === user.uid);
      return HttpResponse.json([{ entityId: id, entityType: type, isLiked }]);
    }),

    // POST /hub/like and /hub/unlike {entityId, entityType} -> whether it changed anything.
    http.post("/api/hub/:action", async ({ request, params }) => {
      const user = signedInUser(db, request);
      if (user instanceof Response) return user;
      const { entityId, entityType } = (await request.json()) as { entityId: number; entityType: PublicType };
      const mine = (like: MockLike) => like.type === entityType && like.id === entityId && like.uid === user.uid;
      const liked = db.likes.some(mine);
      if (params.action === "like" && !liked) db.likes.push({ type: entityType, id: entityId, uid: user.uid });
      if (params.action === "unlike") db.likes = db.likes.filter(like => !mine(like));
      return HttpResponse.json(params.action === "like" ? !liked : liked);
    }),

    // GET /workflow/publicised/{wid} -> the public copy of a public workflow, to anyone. One that is not public is
    // not found.
    http.get<{ wid: string }>("/api/workflow/publicised/:wid", ({ params }) => {
      const workflow = db.workflows.find(each => each.wid === Number(params.wid));
      if (!workflow || !resourceOf("workflow", workflow.wid)?.isPublic) {
        return errorResponse(404, `Public workflow with id ${params.wid} not found`);
      }
      const { wid, name, description, content } = workflow;
      return HttpResponse.json({ wid, name, description, content, readonly: true, publicCopy: true });
    }),

    // POST /workflow/clone/{wid} -> the id of a new workflow of the user's, with the public workflow's content, in the
    // project the Texera-Project header names, if it names one.
    http.post<{ wid: string }>("/api/workflow/clone/:wid", ({ request, params }) => {
      const user = signedInUser(db, request);
      if (user instanceof Response) return user;
      const original = db.workflows.find(each => each.wid === Number(params.wid));
      const resource = original && resourceOf("workflow", original.wid);
      if (!original || !resource || (!resource.isPublic && privilegeOf(db, resource, user.uid) === "NONE")) {
        return errorResponse(403, "No sufficient access privilege.");
      }
      const project = projectOfRequest(db, request, user.uid, "workflow");
      if (project instanceof Response) return project;
      db.clones.push(original.wid);
      const copy = addWorkflow(db, {
        name: `${original.name}_copy`,
        content: JSON.parse(original.content) as Parameters<typeof addWorkflow>[1]["content"],
        ownerUid: user.uid,
        project,
      });
      return HttpResponse.json(copy.wid);
    }),
  ];
}
