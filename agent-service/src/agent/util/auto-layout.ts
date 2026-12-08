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

import dagre from "dagre";
import type { WorkflowState } from "../workflow-state";
import type { Point } from "../../types/workflow";

// Values mirror frontend joint-graph-wrapper.ts so agent-generated and
// user-generated layouts visually match.
const LAYOUT_CONFIG: dagre.GraphLabel = {
  nodesep: 100,
  edgesep: 150,
  ranksep: 80,
  ranker: "tight-tree",
  rankdir: "LR",
};

const NODE_WIDTH = 200;
const NODE_HEIGHT = 80;

/**
 * How far apart operators are put on a canvas that draws each as a card, with the datasets it reads above it and
 * its results below: one column of cards from the next, and one row from the next.
 */
const CARD_COLUMN_GAP = 320;
const CARD_ROW_GAP = 176;

/**
 * Puts operators that were just added on the canvas, and leaves every other where it is, as on a workflow that
 * people have open and arranged. Each goes a column to the right of the operators it reads from, level with them,
 * and below whatever is there already; an operator that reads from none goes under the others that read from none.
 * They are put one after another in the order given, each as if the ones after it were not there yet: so an
 * operator is to come after the added ones it reads from.
 */
export function placeOperators(workflowState: WorkflowState, operatorIds: readonly string[]): void {
  const unplaced = new Set(operatorIds);
  for (const operatorId of operatorIds) {
    unplaced.delete(operatorId);
    placeOperator(workflowState, operatorId, unplaced);
  }
}

function placeOperator(workflowState: WorkflowState, operatorId: string, unplaced: ReadonlySet<string>): void {
  const others = workflowState
    .getAllOperators()
    .filter(operator => operator.operatorID !== operatorId && !unplaced.has(operator.operatorID))
    .flatMap(operator => {
      const position = workflowState.getOperatorPosition(operator.operatorID);
      return position ? [{ id: operator.operatorID, ...position }] : [];
    });
  const links = workflowState.getAllLinks();
  const sources = links
    .filter(link => link.target.operatorID === operatorId)
    .flatMap(link => others.filter(other => other.id === link.source.operatorID));
  let x: number;
  let y: number;
  if (sources.length > 0) {
    x = Math.max(...sources.map(source => source.x)) + CARD_COLUMN_GAP;
    y = sources.reduce((sum, source) => sum + source.y, 0) / sources.length;
  } else {
    const fed = new Set(links.map(link => link.target.operatorID));
    const roots = others.filter(other => !fed.has(other.id));
    x = roots.length > 0 ? Math.min(...roots.map(root => root.x)) : 80;
    y = roots.length > 0 ? Math.max(...roots.map(root => root.y)) + CARD_ROW_GAP : 80;
  }
  // Below whatever is in its place already.
  const taken = (at: number) =>
    others.some(other => Math.abs(other.x - x) < CARD_COLUMN_GAP / 2 && Math.abs(other.y - at) < CARD_ROW_GAP);
  while (taken(y)) y += CARD_ROW_GAP;
  workflowState.updateOperatorPosition(operatorId, { x: Math.round(x), y: Math.round(y) });
}

export function autoLayoutWorkflow(workflowState: WorkflowState): void {
  const operators = workflowState.getAllOperators();
  const links = workflowState.getAllLinks();

  if (operators.length === 0) {
    return;
  }

  const graph = new dagre.graphlib.Graph();
  graph.setGraph(LAYOUT_CONFIG);
  graph.setDefaultEdgeLabel(() => ({}));

  for (const operator of operators) {
    graph.setNode(operator.operatorID, {
      width: NODE_WIDTH,
      height: NODE_HEIGHT,
    });
  }

  for (const link of links) {
    graph.setEdge(link.source.operatorID, link.target.operatorID);
  }

  dagre.layout(graph);

  const oldPositions = new Map<string, Point>();
  for (const operator of operators) {
    const oldPosition = workflowState.getOperatorPosition(operator.operatorID);
    if (oldPosition) {
      oldPositions.set(operator.operatorID, oldPosition);
    }
    const node = graph.node(operator.operatorID);
    if (node) {
      workflowState.updateOperatorPosition(operator.operatorID, {
        x: node.x,
        y: node.y,
      });
    }
  }

  // A comment box anchored to an operator moves with it, keeping its offset, as in the frontend's
  // layout. Floating boxes, and boxes anchored to an operator no longer in the workflow, stay put.
  for (const commentBox of workflowState.getAllCommentBoxes()) {
    const operatorID = commentBox.anchoredOperatorID;
    const oldPosition = operatorID !== undefined ? oldPositions.get(operatorID) : undefined;
    const newPosition = operatorID !== undefined ? workflowState.getOperatorPosition(operatorID) : undefined;
    if (oldPosition && newPosition) {
      workflowState.updateCommentBoxPosition(commentBox.commentBoxID, {
        x: commentBox.commentBoxPosition.x + newPosition.x - oldPosition.x,
        y: commentBox.commentBoxPosition.y + newPosition.y - oldPosition.y,
      });
    }
  }
}
