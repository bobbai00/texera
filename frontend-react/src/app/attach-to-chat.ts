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

import type { ResourceReference } from "@/features/agent/protocol";
import { createDatasetOfFile } from "@/features/dataset/file-dataset";
import { resourcePath } from "@/lib/resource-path";

/**
 * A file brought to a chat with the agent becomes a dataset of the user's, which the agent and a workflow read as any
 * dataset: the chat gets it as what goes with the next message. Its description says where it came from, until the
 * agent gives it one of its own when the user asks to keep it. Two features meet here, the chat and the data, which
 * know nothing of each other: the pages that have a chat give it this. The dataset goes into the project the user
 * works in, by its id, as whatever they make on a page does.
 */
export async function attachToChat(file: File, project?: number): Promise<ResourceReference> {
  const { dataset, version } = await createDatasetOfFile(
    file,
    `Attached to a chat with the agent: ${file.name}`,
    project
  );
  const { id, name, owner, description } = dataset;
  return {
    kind: "dataset",
    id,
    name,
    ownerEmail: owner,
    description,
    version: version.name,
    path: resourcePath({ kind: "dataset", owner, name, version: version.name }),
  };
}
