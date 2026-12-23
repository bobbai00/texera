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

import { cn } from "cn";
import type { KeyboardEventHandler, Ref } from "react";
import { CollaboratorAvatar } from "@/components/canvas/collaborator-avatar";
import { operatorImage } from "@/components/canvas/operator-images";
import { presenceClassNames } from "@/components/canvas/presence";
import type { Operation } from "@/lib/resource-graph/graph";
import { type Collaborator, collaboratorName } from "@/lib/workflow/presence";

const names = new Intl.ListFormat("en-US", { type: "conjunction" });

export interface OperationMarkProps {
  operation: Operation;
  /** The name of its operator's type. */
  typeName: string;
  /** Whether it stands right before its one result, as one unit with it, rather than alone. */
  joined: boolean;
  /** Who else is at it: whoever selected its operator, or edits it. */
  present?: Collaborator[];
  /** Whether its card is open under it. */
  open?: boolean;
  /** Opens its card, or closes it: without it, the mark is only looked at. */
  onToggle?: () => void;
  onKeyDown?: KeyboardEventHandler;
  /** More classes for the mark, as the canvas marks one that is selected, or how a version shown changed it. */
  className?: string;
  ref?: Ref<HTMLButtonElement>;
}

/**
 * An operation on a graph of resources, where its lines meet: its operator's picture on a disc, with the operator's
 * name over it, drawn once however many lines meet there. Over an operation that is one unit with its one result, the
 * name stands over the two, from the mark's left edge; over one that stands alone, it is centered on the mark. Whoever
 * else is at the operation stands before its name, and the disc has the first one's color. An operation left out of
 * executions is faded. A click opens how it is made: its operator and its settings, to read.
 */
export function OperationMark({
  operation,
  typeName,
  joined,
  present = [],
  open = false,
  onToggle,
  onKeyDown,
  className,
  ref,
}: OperationMarkProps) {
  const image = operatorImage(operation.node.operatorType);
  const there = present.length > 0 ? `with ${names.format(present.map(collaboratorName))}` : undefined;
  const title = [
    operation.name,
    typeName !== operation.name && typeName,
    there,
    operation.disabled && "left out of executions",
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <div className={cn("relative size-8", operation.disabled && "opacity-50")}>
      <div
        data-name
        className={cn(
          // Only read: the pointer goes through to what is under it, as the buttons over the unit's result, and the
          // disc's title says it all.
          "pointer-events-none absolute bottom-full flex h-6 items-center gap-1",
          // The room over a unit's mark is the unit's, as wide as the mark, its line and its result; a mark alone has
          // the width the layout counts for its name (graphSizes.nameWidth).
          joined ? "left-0 mb-1.5 w-58" : "left-1/2 w-36 -translate-x-1/2 justify-center"
        )}>
        {present.map(collaborator => (
          <CollaboratorAvatar
            key={collaborator.clientId}
            collaborator={collaborator}
          />
        ))}
        <span
          aria-hidden
          className="min-w-0 truncate text-xs font-medium">
          {operation.name}
        </span>
      </div>
      <button
        ref={ref}
        type="button"
        aria-label={operation.name}
        aria-expanded={onToggle ? open : undefined}
        title={title}
        disabled={!onToggle}
        // A press on it is its own, not the canvas's to pan.
        className={cn(
          "nopan flex size-8 items-center justify-center rounded-full border bg-card p-1.5 shadow-xs outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring disabled:hover:bg-card",
          present[0] && cn("border-2", presenceClassNames(present[0]).border),
          open && "border-primary ring-3 ring-primary/25",
          className
        )}
        onClick={onToggle}
        onKeyDown={onKeyDown}>
        {image && (
          <img
            src={image}
            alt=""
            draggable={false}
            className="size-full object-contain dark:invert"
          />
        )}
      </button>
    </div>
  );
}
