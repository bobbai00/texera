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

// A workflow as the agent reads and edits it: the resources it reads and makes, and the operations that make each
// result (design/workflow-graph.md). The shape is the contract's (api/workflow.tsp), as its generated types have it:
// what the workflow's room holds, what is saved, compiled and executed.
export type {
  ExternalResourceNode,
  Note,
  NoteComment,
  OperationNode,
  Point,
  Port,
  Read,
  ResultNode,
  ResultVersionNode,
  VersionNode,
  WorkflowContent,
  WorkflowSettings,
} from "../api/v1/gen";

type AttributeType = "string" | "integer" | "double" | "boolean" | "long" | "timestamp" | "binary";

/** A column of a result, as the compiling service names it. */
export interface SchemaAttribute {
  readonly attributeName: string;
  readonly attributeType: AttributeType;
}

/** The columns of a result. */
export type PortSchema = readonly SchemaAttribute[];

export type ValidationError = {
  isValid: false;
  messages: Record<string, string>;
};

export type Validation = { isValid: true } | ValidationError;
