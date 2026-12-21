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
// (rule 4). Each node keeps its place, so a node that is added is placed beside what it reads, where nothing stands yet,
// and nothing else moves (rule 6).

import {
  emptyPiece,
  newNodeId,
  type OperationNode,
  type Point,
  readsInto,
  resourceKind,
  type ResultNode,
  resultIdOf,
  settingPort,
  takesOne,
  type WorkflowContent,
  type WorkflowPiece,
} from "@/lib/workflow/model";
import { newOperation, type OperatorSchema } from "@/lib/workflow/operator-schema";
import { fileSetting, resourcePortsOf } from "@/lib/workflow/resources";
import { cycleProblem } from "@/lib/workflow/rules";
import { columnGap, graphSizes, rowGap } from "./layout";

/** What an operation is added from: a result, or a file of a version, by their ids on the workflow. */
export type AddedFrom = { result: string } | { version: string; file: string };

/** Why an operator of a type cannot read what an operation is added from; none where it can. */
export function whyNotFrom(schema: OperatorSchema, from: { kind: "result" | "version" }): string | undefined {
  if (from.kind === "result") return schema.additionalMetadata.inputPorts.length > 0 ? undefined : "It reads no input.";
  return fileSetting(schema) === undefined ? "It reads no file." : undefined;
}

/** How big a node is drawn, by its kind, as the layout counts it. */
function sizeOf(content: WorkflowContent, id: string): { width: number; height: number } {
  if (content.results.some(result => result.id === id)) return graphSizes.result;
  if (content.operations.some(operation => operation.id === id)) return graphSizes.mark;
  if (content.notes.some(note => note.id === id)) return graphSizes.note;
  return graphSizes.named;
}

/** Every node's box on the canvas. */
function boxesOf(content: WorkflowContent) {
  return [content.versions, content.externalResources, content.results, content.operations, content.notes]
    .flat()
    .map(node => ({ ...node.position, ...sizeOf(content, node.id) }));
}

/**
 * The results an operation makes, one for each of its output ports, as they first stand: an operation's one result
 * right after its mark, as one unit with it, and several in a column after it.
 */
export function resultsMadeBy(operation: OperationNode): ResultNode[] {
  const { mark, stem, result } = graphSizes;
  const x = operation.position.x + mark.width + stem;
  const top = operation.position.y - (result.height - mark.height) / 2;
  return operation.outputPorts.map(({ portID }, index) => ({
    id: resultIdOf(operation.id, portID),
    operation: operation.id,
    port: portID,
    kept: false,
    position: { x, y: top + index * (result.height + rowGap) },
  }));
}

/**
 * Where an operation goes on the canvas: its mark one column after what it reads, its middle as high as that one's,
 * or under everything on the workflow where it reads nothing; and then lower, row by row, while it or its results would
 * lie on something.
 */
function operationPlace(content: WorkflowContent, schema: OperatorSchema, after?: string): Point {
  const before = [content.versions, content.externalResources, content.results].flat().find(node => node.id === after);
  const { mark, result } = graphSizes;
  let place: Point;
  if (before) {
    const size = sizeOf(content, before.id);
    place = { x: before.position.x + size.width + columnGap, y: before.position.y + (size.height - mark.height) / 2 };
  } else {
    place = { x: leftmost(content), y: bottom(content) + rowGap + (result.height - mark.height) / 2 };
  }
  const boxes = boxesOf(content);
  const ports = Math.max(1, schema.additionalMetadata.outputPorts.length);
  const footprint = (at: Point) => ({
    x: at.x,
    y: at.y - (result.height - mark.height) / 2,
    width: mark.width + graphSizes.stem + result.width,
    height: ports * (result.height + rowGap) - rowGap,
  });
  while (boxes.some(box => overlap(box, footprint(place)))) place = { ...place, y: place.y + result.height + rowGap };
  return place;
}

/** Where a node goes that is put on the workflow reading nothing: at its left edge, under everything on it. */
export function underEverything(content: WorkflowContent): Point {
  return { x: leftmost(content), y: bottom(content) + rowGap };
}

function leftmost(content: WorkflowContent): number {
  const lefts = boxesOf(content).map(box => box.x);
  return lefts.length > 0 ? Math.min(...lefts) : 0;
}

function bottom(content: WorkflowContent): number {
  const bottoms = boxesOf(content).map(box => box.y + box.height);
  return bottoms.length > 0 ? Math.max(...bottoms) : -rowGap;
}

type Box = Point & { width: number; height: number };
const overlap = (a: Box, b: Box) =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

/**
 * A new operation of a type, as one piece to add to the workflow, with the results it makes and, where it is added
 * from something, a read of it: a result into its first input, or a file of a version into the setting that names the
 * file it reads. It stands after what it reads.
 */
export function newOperationPiece(content: WorkflowContent, schema: OperatorSchema, from?: AddedFrom): WorkflowPiece {
  const after = from && ("result" in from ? from.result : from.version);
  const piece = operationPieceAt(schema, operationPlace(content, schema, after));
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
 * The ports of an operation that a resource on the workflow can be read into now (rule 4): a result into an input, a
 * version into a setting or a parameter that takes one, and an external resource into the code. A port that takes one
 * resource and reads one already is left out. None, for what the operation cannot read.
 */
export function portsToRead(
  content: WorkflowContent,
  schema: OperatorSchema | undefined,
  resource: string,
  operation: OperationNode
): PortToRead[] {
  const kind = resourceKind(content, resource);
  const taken = new Set(
    readsInto(content, operation.id)
      .filter(read => takesOne(operation, read.port))
      .map(read => read.port)
  );
  const ports =
    kind === "result"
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
  return ports.filter(each => !taken.has(each.port));
}

/**
 * Why a resource cannot be read into an operation whatever the port: a read of it would close a cycle (rule 5), as a
 * result of the operation, or of one after it, would. None where it can be read.
 */
export function cycleThrough(content: WorkflowContent, resource: string, operation: string): string | undefined {
  return cycleProblem({
    ...content,
    reads: [...content.reads, { id: newNodeId("read"), resource, operation, port: "" }],
  });
}
