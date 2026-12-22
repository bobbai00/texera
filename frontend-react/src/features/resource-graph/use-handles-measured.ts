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

import { type ReactFlowState, useStore, useUpdateNodeInternals } from "@xyflow/react";
import { useEffect } from "react";

/**
 * The nodes React Flow knows the size of but not where their handles are, one id a line. It takes in the nodes it is
 * given only once the canvas is drawn with them: nodes given before it first measured them, and taken in after, keep
 * the size it measured and lose where their handles are, and it does not measure them again, as their size is the same.
 */
const handlesLost = (state: ReactFlowState) =>
  [...state.nodeLookup.values()]
    .filter(node => !node.hidden && node.measured.width !== undefined && node.internals.handleBounds === undefined)
    .map(node => node.id)
    .join("\n");

/**
 * Has React Flow measure again the nodes whose handles it lost: no line is drawn to such a node, and none can be drawn
 * from it.
 */
export function useHandlesMeasured() {
  const lost = useStore(handlesLost);
  const updateNodeInternals = useUpdateNodeInternals();
  useEffect(() => {
    if (lost) updateNodeInternals(lost.split("\n"));
  }, [lost, updateNodeInternals]);
}
