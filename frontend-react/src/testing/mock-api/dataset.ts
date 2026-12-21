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

// The dataset endpoints of the File Service (DatasetResource.scala): listing and creating datasets here, and what a
// model has alike, a dataset, its versions, its files and uploads, through ./versioned. They answer with the fields
// the app reads, in the server's shapes, and fail with the server's statuses and messages. The shapes are written from
// the server's code, never from the app's types, so that a test fails when the app reads a field under a name the
// server does not send.

import { http, HttpResponse } from "msw/http";
import { admin } from "../fixtures";
import { errorResponse, type MockPrivilege, type MockResource, nextRid, privilegeOf, projectOfRequest } from "./access";
import { signedInUser } from "./auth";
import type { MockDb } from "./index";
import {
  bytesOf,
  type MockVersionedRecord,
  type MockVersionFiles,
  unsupportedMediaType,
  versionedHandlers,
} from "./versioned";

/** A dataset with its versions and files. Its owner, its visibility, and who it is shared with are in db.resources. */
export interface MockDataset extends MockVersionedRecord {
  did: number;
  description: string;
  /** In epoch milliseconds. */
  creationTime: number;
  versions: MockVersion[];
}

export interface MockVersion extends MockVersionFiles {
  dvid: number;
}

/** A dataset as a test describes it. Only the name is needed; the owner is the admin, and file contents are text. */
export interface DatasetSeed {
  name: string;
  description?: string;
  ownerUid?: number;
  isPublic?: boolean;
  grants?: MockResource["grants"];
  /** The project it is in, by its rid. */
  project?: number;
  creationTime?: number;
  /** Oldest first. Each is made a day after the one before it. */
  versions?: { name: string; files: Record<string, string> }[];
}

const day = 24 * 60 * 60 * 1000;

/** Adds a dataset, as if its owner had made it and its versions, and returns it. */
export function addDataset(db: MockDb, seed: DatasetSeed): MockDataset {
  const { name, description = "", ownerUid = admin.uid, isPublic = false, grants = [], versions = [] } = seed;
  const creationTime = seed.creationTime ?? Date.UTC(2026, 10, 12, 12);
  const firstDvid = nextDvid(db);
  const dataset: MockDataset = {
    did: nextRid(db),
    name,
    description,
    creationTime,
    versions: versions.map((version, index) => ({
      dvid: firstDvid + index,
      name: version.name,
      creationTime: creationTime + (index + 1) * day,
      files: Object.fromEntries(Object.entries(version.files).map(([path, text]) => [path, bytesOf(text)])),
    })),
    staged: {},
    uploads: {},
  };
  db.datasets.push(dataset);
  db.resources.push({
    type: "dataset",
    id: dataset.did,
    ownerUid,
    isPublic,
    grants,
    ...(seed.project !== undefined && { project: seed.project }),
  });
  return dataset;
}

/** A dataset as the server sends it (DashboardDataset) to a user with this privilege on it. */
export function dashboardDataset(
  db: MockDb,
  dataset: MockDataset,
  uid: number,
  accessPrivilege: MockPrivilege | "NONE"
) {
  const { did, name, description, creationTime } = dataset;
  const { ownerUid, isPublic } = db.resources.find(resource => resource.type === "dataset" && resource.id === did)!;
  return {
    dataset: { did, name, description, isPublic, creationTime },
    ownerEmail: db.users.find(user => user.uid === ownerUid)!.email,
    accessPrivilege,
    isOwner: ownerUid === uid,
  };
}

export function datasetHandlers(db: MockDb) {
  function resourceOf(dataset: MockDataset): MockResource {
    return db.resources.find(resource => resource.type === "dataset" && resource.id === dataset.did)!;
  }

  return [
    // GET /dataset/list -> every dataset the user may read: their own, those shared with them, and the public ones.
    http.get("/api/dataset/list", ({ request }) => {
      const user = signedInUser(db, request);
      if (user instanceof Response) return user;
      const readable = db.datasets.filter(dataset => {
        const resource = resourceOf(dataset);
        return resource.isPublic || privilegeOf(db, resource, user.uid) !== "NONE";
      });
      return HttpResponse.json(
        readable.map(dataset => {
          const privilege = privilegeOf(db, resourceOf(dataset), user.uid);
          // The server says a public dataset that is not shared with the user may be read.
          return dashboardDataset(db, dataset, user.uid, privilege === "NONE" ? "READ" : privilege);
        })
      );
    }),

    // POST /dataset/create {datasetName, datasetDescription, isDatasetPublic, isDatasetDownloadable}
    http.post("/api/dataset/create", async ({ request }) => {
      const user = signedInUser(db, request);
      if (user instanceof Response) return user;
      const unsupported = unsupportedMediaType(request, "application/json");
      if (unsupported) return unsupported;
      const { datasetName, datasetDescription, isDatasetPublic } = (await request.json()) as {
        datasetName: string;
        datasetDescription: string;
        isDatasetPublic: boolean;
      };
      // ResourceNaming.validateName and requireNameAvailable: names are unique among one owner's datasets.
      if (!/^[A-Za-z0-9_-]+$/.test(datasetName)) {
        return errorResponse(400, "Invalid dataset name: only letters, numbers, underscores, and hyphens are allowed.");
      }
      if (datasetName.length > 128) {
        return errorResponse(400, "Invalid dataset name: name must be at most 128 characters long.");
      }
      if (db.datasets.some(dataset => dataset.name === datasetName && resourceOf(dataset).ownerUid === user.uid)) {
        return errorResponse(400, "Dataset with the same name already exists");
      }
      // It goes into the project the Texera-Project header names, if it names one.
      const project = projectOfRequest(db, request, user.uid, "dataset");
      if (project instanceof Response) return project;
      const dataset = addDataset(db, {
        name: datasetName,
        description: datasetDescription,
        ownerUid: user.uid,
        isPublic: isDatasetPublic,
        creationTime: Date.now(),
        project,
      });
      return HttpResponse.json(dashboardDataset(db, dataset, user.uid, "WRITE"));
    }),

    ...versionedHandlers<MockDataset, MockVersion>(db, {
      kind: "dataset",
      word: "Dataset",
      records: () => db.datasets,
      remove: (_, dataset) => {
        db.datasets = db.datasets.filter(other => other !== dataset);
      },
      idOf: dataset => dataset.did,
      versionsOf: dataset => dataset.versions,
      versionIdOf: version => version.dvid,
      nextVersionId: nextDvid,
      newVersion: (dvid, name, files) => ({ dvid, name, creationTime: Date.now(), files }),
      answer: dashboardDataset,
      versionAnswer: ({ dvid, name, creationTime }, vno) => ({ dvid, vno, name, creationTime }),
      nameParam: "datasetName",
      versionKey: "datasetVersion",
    }),
  ];
}

/** Version ids are unique across datasets, like the server's serial dvid. */
function nextDvid(db: MockDb): number {
  return Math.max(0, ...db.datasets.flatMap(dataset => dataset.versions.map(version => version.dvid))) + 1;
}
