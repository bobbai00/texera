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

import { type Ref, useContext } from "react";
import { AreaContext, backPanel } from "./area-context";

export interface FloatingFrontProps {
  /** Gives the layer to whoever draws in it. */
  ref: Ref<HTMLDivElement>;
}

/**
 * A layer in front of the panels of the area it is in, for what they float over to open what none of them may cover:
 * something the user asked to see there, such as the card of a result on a canvas. It fills what it stands in, which
 * is positioned and as large as what the panels float over. The pointer goes through it to what is under it; what is
 * drawn in it takes the pointer back, and is cut off at the layer's edges. A maximized panel hides it with the rest
 * of what it floats over. Outside a `FloatingArea` it is in front of what it stands with.
 */
export function FloatingFront({ ref }: FloatingFrontProps) {
  const panels = useContext(AreaContext)?.order.length ?? 0;
  return (
    <div
      ref={ref}
      className="pointer-events-none absolute inset-0 overflow-hidden"
      style={{ zIndex: backPanel + panels }}
    />
  );
}
