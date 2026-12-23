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

// What is added to a workflow on its canvas (design/workflow-graph.md): an operation, from what it reads or on its own,
// with the results it makes, a resource that nothing reads yet, and a read, into a port that takes what is read
// (rule 4). Where each is put is in places.ts.

import {
  emptyPiece,
  newNodeId,
  type OperationNode,
  type Point,
  readsInto,
  resourceKind,
  settingPort,
  type WorkflowContent,
  type WorkflowPiece,
} from "@/lib/workflow/model";
import { newOperation, type OperatorSchema } from "@/lib/workflow/operator-schema";
import { fileSetting, resourcePortsOf, takesOne } from "@/lib/workflow/resources";
import { operationPlace, resultsMadeBy } from "./places";

/**
 * What an operation is added from: a result, or a version of one, read as a result is, or a file of a version, by their
 * ids on the workflow.
 */
export type AddedFrom = { result: string } | { version: string; file: string };

/** Why an operator of a type cannot read what an operation is added from; none where it can. */
export function whyNotFrom(schema: OperatorSchema, from: { kind: "result" | "version" }): string | undefined {
  if (from.kind === "result") return schema.additionalMetadata.inputPorts.length > 0 ? undefined : "It reads no input.";
  return fileSetting(schema) === undefined ? "It reads no file." : undefined;
}

/**
 * A new operation of a type, as one piece to add to the workflow, with the results it makes and, where it is added
 * from something, a read of it: a result into its first input, or a file of a version into the setting that names the
 * file it reads. It stands after what it reads.
 */
export function newOperationPiece(content: WorkflowContent, schema: OperatorSchema, from?: AddedFrom): WorkflowPiece {
  const after = from && ("result" in from ? from.result : from.version);
  const results = schema.additionalMetadata.outputPorts.length;
  const piece = operationPieceAt(schema, operationPlace(content, results, after));
  const [operation] = piece.operations;
  const reads: WorkflowPiece["reads"] = [];
  if (from && "result" in from) {
    const input = operation.inputPorts.at(0);
    if (input)
      reads.push({ id: newNodeId("read"), resource: from.result, operation: operation.id, port: input.portID });
  } else if (from) {
    const setting = fileSetting(schema);
    if (setting) {
      reads.push({
        id: newNodeId("read"),
        resource: from.version,
        operation: operation.id,
        port: settingPort(setting),
        file: from.file,
      });
    }
  }
  return { ...piece, reads };
}

/** A new operation of a type that reads nothing yet, as one piece to add, with its mark at a place and its results. */
export function operationPieceAt(schema: OperatorSchema, at: Point): WorkflowPiece {
  const operation = newOperation(schema, at);
  return { ...emptyPiece, operations: [operation], results: resultsMadeBy(operation) };
}

/** A port of an operation that a resource can be read into. */
export interface PortToRead {
  /** The port, as a read names it. */
  port: string;
  /** What a person calls it: the input's name, or the setting's. */
  label: string;
  /** Whether it reads a file of a version, which is chosen with the read. */
  file: boolean;
}

/**
 * The ports of an operation that a resource on the workflow can be read into now (rule 4): a result, or a version of
 * one, into an input, a version into a setting or a parameter that takes one, and an external resource into the code. A
 * port that takes one resource and reads one already is left out, and so is one that reads this resource whole
 * already, as a port reads each thing once (rule 2); one that reads a file of it may read another. None, for what the
 * operation cannot read.
 */
export function portsToRead(
  content: WorkflowContent,
  schema: OperatorSchema | undefined,
  resource: string,
  operation: OperationNode
): PortToRead[] {
  const kind = resourceKind(content, resource);
  const reads = readsInto(content, operation.id);
  const taken = (port: string) =>
    reads.some(
      read =>
        read.port === port && (takesOne(operation, port) || (read.resource === resource && read.file === undefined))
    );
  const ports =
    kind === "result" || kind === "result-version"
      ? operation.inputPorts.map((port, index) => ({
          port: port.portID,
          label: port.displayName || `Input ${index + 1}`,
          file: false,
        }))
      : kind === undefined || schema === undefined
        ? []
        : resourcePortsOf(operation, schema)
            .filter(each => (each.reads === "external-resource") === (kind === "external-resource"))
            .map(({ port, label, reads }) => ({ port, label, file: reads === "file" }));
  return ports.filter(each => !taken(each.port));
}
