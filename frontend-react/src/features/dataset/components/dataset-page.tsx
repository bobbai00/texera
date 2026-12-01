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

import { VersionedResourcePage, type VersionedResourcePageProps } from "@/components/resource/versioned-resource-page";
import { datasetDeletion } from "../api";

/**
 * A dataset's page: the files of one of its versions, with what is in the one chosen, and for those who may change
 * it, sharing and new versions. It is a model's page too, but for how each is deleted.
 */
export function DatasetPage(props: Omit<VersionedResourcePageProps, "kind" | "deletion">) {
  return (
    <VersionedResourcePage
      kind="dataset"
      deletion={datasetDeletion}
      {...props}
    />
  );
}
