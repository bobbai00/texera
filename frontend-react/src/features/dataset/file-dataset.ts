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

// A dataset made of one file, in one go: for a file that is brought from somewhere a dataset is not made by hand,
// as one attached to a chat with the agent. A workflow reads files from datasets, so such a file becomes a dataset of
// the user's own at once, private, with the file as its first version.

import { createVersion, uploadFile } from "@/components/resource/version-files";
import type { Resource, ResourceVersion } from "@/lib/resource";
import { createDataset, datasetDeletion } from "./api";

/**
 * A dataset's name for a file: the file's own name without its extension, in the characters a dataset's name may
 * have, and a few more that keep two files of one name apart.
 */
export function datasetNameOf(fileName: string, now = Date.now()): string {
  const stem = fileName
    .replace(/\.[^.]*$/, "")
    .replace(/[^A-Za-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return `${(stem || "file").slice(0, 100)}-${now.toString(36).slice(-6)}`;
}

/**
 * Makes a private dataset of a file, named after it, with the file as its first version. A dataset whose file could
 * not be uploaded is removed again.
 *
 * @param description what the dataset says it is, such as where the file was brought
 * @param project the id of the project it goes into, for a file brought while the user works in one
 */
export async function createDatasetOfFile(
  file: File,
  description: string,
  project?: number
): Promise<{ dataset: Resource; version: ResourceVersion }> {
  const dataset = await createDataset({ name: datasetNameOf(file.name), description, isPublic: false, project });
  try {
    await uploadFile(dataset, file);
    return { dataset, version: await createVersion(dataset, "Attached") };
  } catch (error) {
    await datasetDeletion.run(dataset.id).catch(() => {});
    throw error;
  }
}
