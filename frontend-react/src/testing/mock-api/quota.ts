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

// What a user has made and what their executions keep (UserQuotaResource.scala), from the records the other
// handlers keep.

import { http, HttpResponse } from "msw/http";
import { errorResponse, privilegeOf } from "./access";
import { signedInUser } from "./auth";
import type { MockDb } from "./index";

export function quotaHandlers(db: MockDb) {
  const owned = (uid: number, type: "workflow" | "dataset") =>
    db.resources.filter(resource => resource.type === type && resource.ownerUid === uid);

  return [
    http.get("/api/quota/created_workflows", ({ request }) => {
      const user = signedInUser(db, request);
      if (user instanceof Response) return user;
      return HttpResponse.json(
        owned(user.uid, "workflow").map(({ id }) => {
          const workflow = db.workflows.find(each => each.wid === id)!;
          return { userId: user.uid, workflowId: id, workflowName: workflow.name, creationTime: workflow.creationTime };
        })
      );
    }),

    http.get("/api/quota/access_workflows", ({ request }) => {
      const user = signedInUser(db, request);
      if (user instanceof Response) return user;
      return HttpResponse.json(
        db.resources
          .filter(resource => resource.type === "workflow" && privilegeOf(db, resource, user.uid) !== "NONE")
          .map(resource => resource.id)
      );
    }),

    // Every dataset's size is 0, as the backend's own statistics have it.
    http.get("/api/quota/created_datasets", ({ request }) => {
      const user = signedInUser(db, request);
      if (user instanceof Response) return user;
      return HttpResponse.json(
        owned(user.uid, "dataset").map(({ id }) => {
          const dataset = db.datasets.find(each => each.did === id)!;
          return { did: id, name: dataset.name, creationTime: dataset.creationTime, size: 0 };
        })
      );
    }),

    http.get("/api/quota/user_quota_size", ({ request }) => {
      const user = signedInUser(db, request);
      if (user instanceof Response) return user;
      return HttpResponse.json(
        db.executionRecords
          .filter(record => record.uid === user.uid)
          .map(record => ({
            eid: record.eid,
            workflowId: record.wid,
            workflowName: db.workflows.find(each => each.wid === record.wid)?.name ?? "",
            ...record.kept,
          }))
      );
    }),

    http.delete<{ eid: string }>("/api/quota/deleteCollection/:eid", ({ request, params }) => {
      const user = signedInUser(db, request);
      if (user instanceof Response) return user;
      const record = db.executionRecords.find(each => each.eid === Number(params.eid));
      if (!record || record.uid !== user.uid) return errorResponse(403, "No sufficient access privilege.");
      record.kept = { resultBytes: 0, runTimeStatsBytes: 0, logBytes: 0 };
      return new HttpResponse(null, { status: 200 });
    }),
  ];
}
