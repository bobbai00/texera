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

import type { VersionNode, WorkflowContent } from "../../src/lib/contract/gen/types.gen.ts";

/**
 * The version that the first operation of a type on a workflow reads into one of its settings: the file it scans,
 * unless another setting is named. A version names its dataset or its model by the id the backend gives it.
 */
export function versionReadBy(
  content: WorkflowContent,
  operatorType: string,
  setting = "fileName"
): VersionNode | undefined {
  const operation = content.operations.find(each => each.operatorType === operatorType);
  const read = content.reads.find(each => each.operation === operation?.id && each.port === `setting:${setting}`);
  return content.versions.find(each => each.id === read?.resource);
}

/** The names of a workflow's operations that are named: the canvas shows each by its name. */
export const operationNames = (content: WorkflowContent): string[] =>
  content.operations.flatMap(operation => operation.name ?? []);

/** How many times a workflow's operations read the results of others: the lines between operations. */
export const resultReads = (content: WorkflowContent): number =>
  content.reads.filter(read => content.results.some(result => result.id === read.resource)).length;
