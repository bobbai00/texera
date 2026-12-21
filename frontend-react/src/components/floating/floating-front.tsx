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

import type { Ref } from "react";
import { backPanel } from "./area-context";

export interface FloatingFrontProps {
  /** Gives the layer to whoever draws in it. */
  ref: Ref<HTMLDivElement>;
}

/**
 * A layer at the front of what the panels of the area it is in float over, and behind every panel, for what is opened
 * there to be drawn at the size it is read at, whatever the zoom of what it opened on: the card of a result or of an
 * operation on a canvas. It covers no panel, so a chat beside the canvas is never hidden by a card; what opens it
 * slides it clear of the docked panels. It fills what it stands in, which is positioned and as large as what the
 * panels float over. The pointer goes through it to what is under it; what is drawn in it takes the pointer back, and
 * is cut off at the layer's edges. Outside a `FloatingArea` it is in front of what it stands with.
 */
export function FloatingFront({ ref }: FloatingFrontProps) {
  return (
    <div
      ref={ref}
      className="pointer-events-none absolute inset-0 overflow-hidden"
      style={{ zIndex: backPanel - 1 }}
    />
  );
}
