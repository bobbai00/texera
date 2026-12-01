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

import { Handle, type Node, type NodeProps, Position } from "@xyflow/react";
import { DerivationChip } from "@/components/resource/resource-chip";
import type { Derivation } from "@/lib/workflow/model";
import { chipEvents } from "../keys";

export interface DerivationChipNodeData extends Record<string, unknown> {
  /** The file of an external resource that the operator's code was made from, and the function in it. */
  derivation: Derivation;
}

export type DerivationChipNodeType = Node<DerivationChipNodeData, "derivation">;

/**
 * What an operator was made from, as a chip above its card, from whose bottom edge a line goes to the card, as from
 * the chip of what it reads. It is the operator's, not a part of the workflow: nothing selects, moves, links or
 * removes it, and what is pressed or clicked on it is its own (`chipEvents`). A click opens the external resource's
 * page on the file.
 */
export function DerivationChipNode({ data }: NodeProps<DerivationChipNodeType>) {
  return (
    <div {...chipEvents}>
      <DerivationChip
        derivation={data.derivation}
        // A press on it is its own, not the canvas's to pan.
        className="nodrag nopan"
      />
      <Handle
        type="source"
        position={Position.Bottom}
        isConnectable={false}
        className="opacity-0"
      />
    </div>
  );
}
