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

// The model endpoints of the File Service (ModelResource.scala) that the app calls, with the fields the app reads, in
// the server's shapes. A model is stored and shared like a dataset, and its versions, files and uploads have the same
// routes (./versioned).

import { admin } from "../fixtures";
import { type MockPrivilege, type MockResource, nextRid } from "./access";
import type { MockDb } from "./index";
import { bytesOf, type MockVersionedRecord, type MockVersionFiles, versionedHandlers } from "./versioned";

/** A model. Its owner, its visibility, and who it is shared with are in db.resources. */
export interface MockModel extends MockVersionedRecord {
  mid: number;
  description: string;
  /** In epoch milliseconds. */
  creationTime: number;
  /** What it was made with, such as "PyTorch", and how it is saved, as its owner said, if they did. */
  framework?: string;
  format?: string;
  versions: MockModelVersion[];
}

export interface MockModelVersion extends MockVersionFiles {
  mvid: number;
}

/** A model as a test describes it. Only the name is needed; the owner is the admin, and file contents are text. */
export interface ModelSeed {
  name: string;
  description?: string;
  ownerUid?: number;
  isPublic?: boolean;
  grants?: MockResource["grants"];
  creationTime?: number;
  framework?: string;
  format?: string;
  /** Oldest first. Each is made a day after the one before it. */
  versions?: { name: string; files?: Record<string, string> }[];
}

const day = 24 * 60 * 60 * 1000;

/** Adds a model, as if its owner had made it and its versions, and returns it. */
export function addModel(db: MockDb, seed: ModelSeed): MockModel {
  const { name, description = "", ownerUid = admin.uid, isPublic = false, grants = [], versions = [] } = seed;
  const creationTime = seed.creationTime ?? Date.UTC(2026, 10, 12, 12);
  const firstMvid = nextMvid(db);
  const model: MockModel = {
    mid: nextRid(db),
    name,
    description,
    creationTime,
    ...(seed.framework !== undefined && { framework: seed.framework }),
    ...(seed.format !== undefined && { format: seed.format }),
    versions: versions.map((version, index) => ({
      mvid: firstMvid + index,
      name: version.name,
      creationTime: creationTime + (index + 1) * day,
      files: Object.fromEntries(Object.entries(version.files ?? {}).map(([path, text]) => [path, bytesOf(text)])),
    })),
    staged: {},
    uploads: {},
  };
  db.models.push(model);
  db.resources.push({ type: "model", id: model.mid, ownerUid, isPublic, grants });
  return model;
}

/** A model as the server sends it (DashboardModel) to a user with this privilege on it. */
export function dashboardModel(db: MockDb, model: MockModel, uid: number, accessPrivilege: MockPrivilege | "NONE") {
  const { mid, name, description, creationTime, framework = null, format = null } = model;
  const { ownerUid, isPublic } = db.resources.find(resource => resource.type === "model" && resource.id === mid)!;
  return {
    model: { mid, name, description, isPublic, creationTime, framework, format },
    ownerEmail: db.users.find(user => user.uid === ownerUid)!.email,
    accessPrivilege,
    isOwner: ownerUid === uid,
  };
}

export function modelHandlers(db: MockDb) {
  return versionedHandlers<MockModel, MockModelVersion>(db, {
    kind: "model",
    word: "Model",
    records: () => db.models,
    remove: (_, model) => {
      db.models = db.models.filter(other => other !== model);
    },
    idOf: model => model.mid,
    versionsOf: model => model.versions,
    versionIdOf: version => version.mvid,
    nextVersionId: nextMvid,
    newVersion: (mvid, name, files) => ({ mvid, name, creationTime: Date.now(), files }),
    answer: dashboardModel,
    versionAnswer: ({ mvid, name, creationTime }, vno) => ({ mvid, vno, name, creationTime }),
    nameParam: "modelName",
    versionKey: "modelVersion",
  });
}

/** Version ids are unique across models, like the server's serial mvid. */
function nextMvid(db: MockDb): number {
  return Math.max(0, ...db.models.flatMap(model => model.versions.map(version => version.mvid))) + 1;
}
