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

import { render, waitFor } from "@testing-library/react";
import { type Edge, Handle, type Node, Position, ReactFlow, useNodesState } from "@xyflow/react";
import { expect, it } from "vitest";
import { useHandlesMeasured } from "./use-handles-measured";

/** A card with a handle on each side. */
function Card() {
  return (
    <>
      <Handle
        type="target"
        position={Position.Left}
      />
      A card
      <Handle
        type="source"
        position={Position.Right}
      />
    </>
  );
}

const nodeTypes = { card: Card };
const cards: Node[] = [
  { id: "a", type: "card", position: { x: 0, y: 0 }, data: {} },
  { id: "b", type: "card", position: { x: 300, y: 0 }, data: {} },
];
const lines: Edge[] = [{ id: "a-b", source: "a", target: "b" }];

function HandlesMeasured() {
  useHandlesMeasured();
  return null;
}

/**
 * Cards that come with their size, as the canvas's nodes keep the size React Flow measured, given before React Flow has
 * a canvas to measure them on. It keeps their size and does not know where their handles are, and does not measure them
 * again, as their size is the same: as when it takes in nodes given before it first measured them only after it did.
 */
function GivenWithTheirSize() {
  const [nodes, , onNodesChange] = useNodesState(
    cards.map(card => ({ ...card, measured: { width: 200, height: 60 } }))
  );
  return (
    <ReactFlow
      nodes={nodes}
      edges={lines}
      nodeTypes={nodeTypes}
      onNodesChange={onNodesChange}>
      <HandlesMeasured />
    </ReactFlow>
  );
}

it("draws the line between cards whose size React Flow knows but not where their handles are", async () => {
  const { container } = render(<GivenWithTheirSize />);
  await waitFor(() => expect(container.querySelector('.react-flow__edge[data-id="a-b"]')).not.toBeNull());
});
