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

// The calls the app makes to the File Service's /dataset endpoints (DatasetResource.scala), beyond what every
// kind of resource shares: finding datasets and sharing them go through components/resource/api.ts, and the files of
// their versions, which a model's have alike, through components/resource/version-files.ts. A dataset is a Resource
// and its versions are ResourceVersions, so the backend's field names (did, dvid, creationTime) stop there and here.

import { queryOptions } from "@tanstack/react-query";
import { type DatasetAnswer, fromDatasetAnswer, resourceListKey } from "@/components/resource/api";
import { api } from "@/lib/api-client";
import { inProject, type Resource, type ResourceDeletion } from "@/lib/resource";

/**
 * Every dataset the user may read a file of, all at once: their own, those shared with them, and everyone's
 * public ones (DatasetResource.listDatasets), to pick one from. They are found by name here, not by the dashboard
 * search, which misses some names: one with a word such as "ac822082" is not found by it.
 */
export function readableDatasetsQuery() {
  return queryOptions({
    queryKey: [...resourceListKey("dataset"), "readable"],
    queryFn: async () => (await api<DatasetAnswer[]>("/dataset/list")).map(fromDatasetAnswer),
  });
}

/** Creates a dataset, which anyone who may view it may also download. */
export async function createDataset(dataset: {
  name: string;
  description: string;
  isPublic: boolean;
  /** The id of the project it goes into, for one made in a project. */
  project?: number;
}): Promise<Resource & { kind: "dataset" }> {
  const created = await api<DatasetAnswer>("/dataset/create", {
    method: "POST",
    json: {
      datasetName: dataset.name,
      datasetDescription: dataset.description,
      isDatasetPublic: dataset.isPublic,
      isDatasetDownloadable: true,
    },
    headers: inProject(dataset.project),
  });
  return fromDatasetAnswer(created);
}

/** Deletes a dataset with all its versions and files. Only its owner may. */
export const datasetDeletion: ResourceDeletion = {
  run: id => api(`/dataset/${id}`, { method: "DELETE", responseType: "void" }),
  consequence: "Its versions and files are deleted too.",
};
