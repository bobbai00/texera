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

// The resource graph of a workflow (design/session.md): what it reads and what it makes, as resources, and how each
// result is made, as operations. A workflow holds the same graph the other way round: an operator is an operation, an
// edge from everything it reads to each result it makes, and each output port of an operator is one result. A version
// of a dataset or a model that operators' settings name is one resource, however many read it, and so is an external
// resource at a commit that operators say they were made from. A resource put on a session's draft that no operation
// reads is a node too. A comment box is a note. Nothing else is a node. The prototype keeps a graph as a workflow
// document, its one shortcut, and this is where the document is read as one.

import { parseResourcePath, type ResourcePath, resourcePath } from "@/lib/resource-path";
import { derivationsOf } from "@/lib/workflow/derivations";
import {
  type Comment,
  type DraftResource,
  draftResourceKey,
  type Operator,
  type Point,
  portIndex,
  type WorkflowContent,
} from "@/lib/workflow/model";
import { operatorName } from "@/lib/workflow/operator-name";
import type { OperatorSchema } from "@/lib/workflow/operator-schema";
import { resourcesOf } from "@/lib/workflow/resources";

/** A version of a dataset or of a model that operations read. */
export interface VersionNode {
  kind: "dataset" | "model";
  id: string;
  /** The version, without a file in it: what each operation reads of it is said where it reads it (`Read`). */
  path: ResourcePath;
}

/** An external resource, at the commit it was read at, that operations were made from. */
export interface ExternalNode {
  kind: "external-resource";
  id: string;
  /** The external resource's id, and its name when the operation was made. */
  rid: number;
  name: string;
  revision: string;
}

/** What one output port of an operator makes. */
export interface ResultNode {
  kind: "result";
  id: string;
  /** The operation that makes it. */
  operation: string;
  /** Its output port, and the port's place among the operator's outputs, from 0. */
  portID: string;
  port: number;
  /** What the operator calls the port, where it names it. */
  portName?: string;
}

/** A resource on the graph: a node. */
export type ResourceNode = VersionNode | ExternalNode | ResultNode;

/** A resource that an operation reads, and what of it, where it reads a part. */
export interface Read {
  /** The resource, by its id on the graph. */
  resource: string;
  /**
   * The file of a version that the operator's settings name first, or the file of an external resource that it was
   * made from.
   */
  file?: string;
}

/** How results are made: an operator, as an edge from everything it reads to each result it makes. */
export interface Operation {
  /** The operator's id. */
  id: string;
  operator: Operator;
  /** The name the operator goes by. */
  name: string;
  /**
   * What it reads, each resource once: the results on its input links, in the order of its ports, then the versions
   * its settings name, then the external resources it was made from.
   */
  reads: Read[];
  /** The results it makes, by their ids, one for each of its output ports, in their order. */
  makes: string[];
  /** Whether it is left out of executions. */
  disabled: boolean;
}

/** A comment box, which stays a note: beside the operation whose operator it stands nearest to on the workflow. */
export interface Note {
  /** The comment box's id. */
  id: string;
  comments: Comment[];
  /** The operation nearest to it, by the places of the workflow's canvas: none in a workflow without operators. */
  near?: string;
}

export interface ResourceGraph {
  /**
   * Each resource once, in the order the workflow's operators first name it, then those put on a session's draft
   * that no operator names, in the order of their keys.
   */
  resources: ResourceNode[];
  /** Each operator once, in the workflow's order. */
  operations: Operation[];
  notes: Note[];
  /** The resources put on a session's draft, by their ids on the graph: each with the key the draft keeps it by. */
  put: Map<string, string>;
}

/** The id of the result an operator makes on one of its output ports. */
export const resultId = (operatorId: string, portID: string) => `${operatorId}:${portID}`;

/** The id of a version: its path, which starts with its kind, without a file. */
const versionId = (path: ResourcePath) => resourcePath(path);

/** The id of an external resource at a commit. */
const externalId = (rid: number, revision: string) => `/external-resource/${rid}/${revision}`;

/**
 * The resource graph of a workflow. What an operator reads is read from its settings as the server reads them, and
 * so needs its type's schema: an operator whose type the backend does not offer reads only the results on its links
 * and what it says it was made from. A link counts only from an output port its operator has, to another operator of
 * the workflow; two links from one result into one operator are one read.
 */
export function resourceGraphOf(content: WorkflowContent, schemas: Map<string, OperatorSchema>): ResourceGraph {
  const resources = new Map<string, ResourceNode>();
  const add = (node: ResourceNode) => {
    if (!resources.has(node.id)) resources.set(node.id, node);
  };
  const outputs = new Map(
    content.operators.map(({ operatorID, outputPorts }) => [operatorID, new Set(outputPorts.map(port => port.portID))])
  );

  const operations = content.operators.map((operator): Operation => {
    const id = operator.operatorID;
    const schema = schemas.get(operator.operatorType);
    const reads = new Map<string, Read>();
    const read = (each: Read) => {
      if (!reads.has(each.resource)) reads.set(each.resource, each);
    };
    // The results that arrive at its inputs, in the order of its ports.
    const arriving = content.links
      .filter(({ source, target }) => target.operatorID === id && source.operatorID !== id)
      .filter(({ source }) => outputs.get(source.operatorID)?.has(source.portID))
      .toSorted((a, b) => portIndex(a.target.portID).index - portIndex(b.target.portID).index);
    for (const { source } of arriving) read({ resource: resultId(source.operatorID, source.portID) });
    for (const path of schema ? resourcesOf(operator, schema) : []) {
      const { file, ...version } = path;
      const node: VersionNode = { kind: path.kind, id: versionId(version), path: version };
      add(node);
      read({ resource: node.id, ...(file !== undefined && { file }) });
    }
    for (const { rid, name, revision, path } of derivationsOf(operator)) {
      const node: ExternalNode = { kind: "external-resource", id: externalId(rid, revision), rid, name, revision };
      add(node);
      read({ resource: node.id, file: path });
    }
    const makes = operator.outputPorts.map(({ portID, displayName }) => {
      const node: ResultNode = {
        kind: "result",
        id: resultId(id, portID),
        operation: id,
        portID,
        port: portIndex(portID).index,
        ...(displayName && { portName: displayName }),
      };
      add(node);
      return node.id;
    });
    return {
      id,
      operator,
      name: operatorName(operator, schemas),
      reads: [...reads.values()],
      makes,
      disabled: operator.isDisabled === true,
    };
  });

  // What is put on a session's draft is drawn once, with what operations read: one no operator names comes after.
  const put = new Map<string, string>();
  for (const resource of content.resources ?? []) {
    const node = draftResourceNode(resource);
    if (!node) continue;
    add(node);
    put.set(node.id, draftResourceKey(resource));
  }

  const notes = content.commentBoxes.map(({ commentBoxID, comments, commentBoxPosition }): Note => {
    const near = nearest(commentBoxPosition, content.operators, content.operatorPositions);
    return { id: commentBoxID, comments, ...(near !== undefined && { near }) };
  });
  return { resources: [...resources.values()], operations, notes, put };
}

/**
 * The node of a resource put on a session's draft: a version, whatever file its path names, or an external resource
 * at its commit. None for a path the server would not read as a version's.
 */
export function draftResourceNode(resource: DraftResource): VersionNode | ExternalNode | undefined {
  if (!("path" in resource)) {
    const { rid, name, revision } = resource;
    return { kind: "external-resource", id: externalId(rid, revision), rid, name, revision };
  }
  const path = parseResourcePath(resource.path);
  if (!path) return undefined;
  const { kind, owner, name, version } = path;
  return { kind, id: versionId({ kind, owner, name, version }), path: { kind, owner, name, version } };
}

/** The operator whose place is nearest to a point, by its id: the first of those as near, and none of no operators. */
function nearest(point: Point, operators: Operator[], places: Record<string, Point>): string | undefined {
  let found: { id: string; distance: number } | undefined;
  for (const { operatorID } of operators) {
    const place = places[operatorID] ?? { x: 0, y: 0 };
    const distance = Math.hypot(place.x - point.x, place.y - point.y);
    if (!found || distance < found.distance) found = { id: operatorID, distance };
  }
  return found?.id;
}
