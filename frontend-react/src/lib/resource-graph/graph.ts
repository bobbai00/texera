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

// A workflow as its canvas draws it (design/workflow-graph.md): each resource once, as a node, each operation as the
// mark where the lines from what it reads end and the lines to what it makes leave, and each note. The workflow holds
// this graph already; here it is read with what the canvas needs at hand: what each operation reads and makes, the
// name it goes by, and which output of it each result is.

import {
  type ExternalResourceNode,
  type Note,
  type OperationNode,
  portIndex,
  type Read,
  type ResultVersionNode,
  resultsOf,
  type VersionNode,
  type WorkflowContent,
} from "@/lib/workflow/model";
import { operatorName } from "@/lib/workflow/operator-name";
import type { OperatorSchema } from "@/lib/workflow/operator-schema";

/** A version of a dataset or of a model, by its ids: the catalog says what it is called. */
export interface VersionResource {
  kind: "version";
  id: string;
  node: VersionNode;
}

/** An external resource, at the commit it was read at. */
export interface ExternalResource {
  kind: "external-resource";
  id: string;
  node: ExternalResourceNode;
}

/** A version of a result a workflow keeps, by its ids: the catalog says what the result is called. */
export interface ResultVersionResource {
  kind: "result-version";
  id: string;
  node: ResultVersionNode;
}

/** What one output port of an operation makes. */
export interface ResultResource {
  kind: "result";
  id: string;
  /** The operation that makes it. */
  operation: string;
  /** Its output port, and the port's place among the operation's outputs, from 0. */
  portID: string;
  port: number;
  /** What the operation calls the port, where it names it. */
  portName?: string;
  /** Whether the workflow keeps it: each execution that computes it anew adds a version of it. */
  kept: boolean;
}

/** A resource on the graph: a node that operations read. */
export type ResourceNode = VersionResource | ExternalResource | ResultVersionResource | ResultResource;

/** How results are made: an operation, as an edge from everything it reads to each result it makes. */
export interface Operation {
  id: string;
  node: OperationNode;
  /** The name the operation goes by. */
  name: string;
  /** What it reads, in the workflow's order: each read once, as a resource may be read into two ports. */
  reads: Read[];
  /** The results it makes, by their ids, one for each of its output ports, in their order. */
  makes: string[];
  /** Whether it is left out of executions. */
  disabled: boolean;
}

export interface ResourceGraph {
  /**
   * Each resource once: the versions, the external resources, the versions of results, then the results, each in the
   * workflow's order.
   */
  resources: ResourceNode[];
  /** Each operation once, in the workflow's order. */
  operations: Operation[];
  notes: Note[];
}

/** The graph of a workflow, with the names its operations go by, which their types' schemas give where they have none. */
export function resourceGraphOf(content: WorkflowContent, schemas: Map<string, OperatorSchema>): ResourceGraph {
  const operations = content.operations.map((node): Operation => ({
    id: node.id,
    node,
    name: operatorName(node, schemas),
    reads: content.reads.filter(read => read.operation === node.id),
    makes: resultsOf(content, node).map(result => result.id),
    disabled: node.disabled === true,
  }));
  const makers = new Map(content.operations.map(node => [node.id, node]));
  const results = content.results.map((result): ResultResource => {
    const displayName = makers
      .get(result.operation)
      ?.outputPorts.find(port => port.portID === result.port)?.displayName;
    return {
      kind: "result",
      id: result.id,
      operation: result.operation,
      portID: result.port,
      port: portIndex(result.port).index,
      ...(displayName && { portName: displayName }),
      kept: result.kept,
    };
  });
  return {
    resources: [
      ...content.versions.map((node): VersionResource => ({ kind: "version", id: node.id, node })),
      ...content.externalResources.map((node): ExternalResource => ({ kind: "external-resource", id: node.id, node })),
      ...content.resultVersions.map((node): ResultVersionResource => ({ kind: "result-version", id: node.id, node })),
      ...results,
    ],
    operations,
    notes: content.notes,
  };
}
