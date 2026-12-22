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

// The ids of what the agent puts on a workflow, made as the app makes them (frontend-react/src/lib/workflow/model.ts
// and operator-schema.ts): each unique in the workflow. An id says nothing that code reads back out of it: a result
// is found by its operation and its port.

/** The id of a new operation of a type, by which the engine's messages then name its operator. */
export function newOperationId(operatorType: string): string {
  return `${operatorType}-operator-${crypto.randomUUID()}`;
}

/** A new id of a node or an edge that is not an operation, which says what it is. */
export function newNodeId(kind: "version" | "external-resource" | "read" | "note"): string {
  return `${kind}-${crypto.randomUUID()}`;
}

/** The id of the result that output port `port` of operation `operation` makes. */
export function resultIdOf(operation: string, port: string): string {
  return `${operation}:${port}`;
}
