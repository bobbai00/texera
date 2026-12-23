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

import { ViewportPortal } from "@xyflow/react";
import { cn } from "cn";
import { MousePointer2Icon } from "lucide-react";
import { presenceClassNames } from "@/components/canvas/presence";
import { type Collaborator, collaboratorName } from "@/lib/workflow/presence";

/**
 * The pointers of the others on the canvas, each in their color with their name. Drawn in the canvas's own coordinates,
 * so a pointer is over the same node for everyone: it goes in the canvas, as React Flow's portal into its view. An agent
 * has none: the marks of the operations it wrote last say where it is.
 */
export function CanvasPointers({ collaborators }: { collaborators: Collaborator[] }) {
  return (
    <ViewportPortal>
      {collaborators.map(collaborator =>
        collaborator.pointer ? (
          <div
            key={collaborator.clientId}
            role="img"
            aria-label={`Pointer of ${collaboratorName(collaborator)}`}
            className={cn(
              "pointer-events-none absolute top-0 left-0 z-10 flex items-start transition-transform duration-75",
              presenceClassNames(collaborator).text
            )}
            style={{ transform: `translate(${collaborator.pointer.x}px, ${collaborator.pointer.y}px)` }}>
            <MousePointer2Icon className="size-4 fill-current" />
            <span className={cn("ml-1 rounded-sm px-1 text-xs", presenceClassNames(collaborator).label)}>
              {collaboratorName(collaborator)}
            </span>
          </div>
        ) : null
      )}
    </ViewportPortal>
  );
}
