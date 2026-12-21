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

// An operation added on a graph of resources, from what it reads (design/workflow-graph.md): a result on the graph, or a file
// of a version. Nobody places it: the graph lays itself out, and the operator only needs a place on the workflow's own
// canvas, where it stands one column to the right of the operator it reads from, or under every operator.

import { operatorSpacing } from "@/lib/workflow/canvas-geometry";
import type { Point, WorkflowContent, WorkflowPiece } from "@/lib/workflow/model";
import { newLinkId, newOperator, type OperatorSchema } from "@/lib/workflow/operator-schema";
import { fileSetting } from "@/lib/workflow/resources";
import type { ResultNode, VersionNode } from "./graph";

/** What an operation is added from: a result on the graph, or a file of a version, by its whole path. */
export type AddedFrom = { result: ResultNode } | { version: VersionNode; file: string };

/** Why an operator of a type cannot read what an operation is added from; none where it can. */
export function whyNotFrom(schema: OperatorSchema, from: { kind: "result" | "dataset" | "model" }): string | undefined {
  if (from.kind === "result") return schema.additionalMetadata.inputPorts.length > 0 ? undefined : "It reads no input.";
  return fileSetting(schema) === undefined ? "It reads no file." : undefined;
}

/**
 * A new operator of a type, as one piece to add to the workflow, that reads what it is added from: the result, by a
 * link from its port to the operator's first input, or the file, which the type's setting for a file names.
 */
export function newOperation(content: WorkflowContent, schema: OperatorSchema, from: AddedFrom): WorkflowPiece {
  const operator = newOperator(schema);
  const links: WorkflowPiece["links"] = [];
  let place: Point;
  if ("result" in from) {
    const { operation, portID } = from.result;
    const input = operator.inputPorts.at(0);
    if (input) {
      links.push({
        linkID: newLinkId(),
        source: { operatorID: operation, portID },
        target: { operatorID: operator.operatorID, portID: input.portID },
      });
    }
    const before = content.operatorPositions[operation] ?? { x: 0, y: 0 };
    place = { x: before.x + operatorSpacing.column, y: before.y };
  } else {
    const setting = fileSetting(schema);
    if (setting) operator.operatorProperties[setting] = from.file;
    const lowest = Math.max(...Object.values(content.operatorPositions).map(({ y }) => y));
    place = { x: 0, y: Number.isFinite(lowest) ? lowest + operatorSpacing.row : 0 };
  }
  return {
    operators: [operator],
    operatorPositions: { [operator.operatorID]: place },
    links,
    commentBoxes: [],
  };
}
