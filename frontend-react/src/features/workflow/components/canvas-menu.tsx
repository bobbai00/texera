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
import {
  ClipboardPasteIcon,
  CopyIcon,
  CopyPlusIcon,
  LayoutGridIcon,
  MessageSquarePlusIcon,
  PlayIcon,
  ScissorsIcon,
  SparklesIcon,
  Trash2Icon,
} from "lucide-react";
import { type ReactNode, useId } from "react";
import {
  ContextMenuCheckboxItem,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuShortcut,
} from "@/components/ui/context-menu";
import type { CanvasTarget, ExecutionUpTo } from "@/lib/resource-graph/canvas";
import type { CanvasCommands } from "../use-canvas-commands";

export interface CanvasMenuProps {
  target: CanvasTarget;
  /** What can be done to what is selected, and whether it can be done now. */
  commands: CanvasCommands;
  readonly: boolean;
  /** Starts a note at the place the menu was opened. */
  onComment: () => void;
  onArrange: () => void;
  /** Executing the workflow up to the one operation that is selected, which another feature does. */
  upTo?: ExecutionUpTo;
  /** Asks the agent about the one operation that is selected, in the chat beside the canvas, which another feature has. */
  onAsk?: () => void;
}

// The key that goes with a letter for a shortcut: ⌘ on a Mac, Ctrl elsewhere.
const modifier = /Mac|iPhone|iPad/.test(navigator.userAgent) ? "⌘" : "Ctrl+";

/**
 * The items of the canvas's menu: what can be done to what is selected, or at the place on the empty canvas. What
 * would change an operation someone else is editing leaves it as it is, and acts on the rest of what is selected; with
 * nothing else to act on, it cannot be chosen, and says who is editing. An item that cannot be chosen for a reason
 * stays where the keyboard goes, as the card's buttons do, and says why under its name; one with nothing to act on is
 * passed over.
 */
export function CanvasMenu({ target, commands, readonly, onComment, onArrange, upTo, onAsk }: CanvasMenuProps) {
  const ids = useId();
  /** The id of the line under an item's name that says why the item cannot be chosen now, which describes it. */
  const reasonId = (item: string) => `${ids}-${item}`;
  /**
   * What an item that cannot be chosen now is given. With a reason, it stays where the keyboard goes, described by
   * why, and choosing it does nothing: the menu stays open. Without one, the menu passes over it.
   */
  const unavailable = (item: string, reason: string | undefined) =>
    reason === undefined
      ? { disabled: true }
      : {
          "aria-disabled": true,
          "aria-describedby": reasonId(item),
          className: "[&>svg]:opacity-50",
          onSelect: (event: Event) => event.preventDefault(),
        };
  if (!target.onSelection) {
    return readonly ? (
      <ContextMenuItem disabled>Nothing to do here</ContextMenuItem>
    ) : (
      <>
        <ContextMenuItem onSelect={() => void commands.paste(target.at)}>
          <ClipboardPasteIcon />
          Paste here
          <ContextMenuShortcut>{modifier}V</ContextMenuShortcut>
        </ContextMenuItem>
        <ContextMenuItem onSelect={onComment}>
          <MessageSquarePlusIcon />
          Comment here
        </ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem onSelect={onArrange}>
          <LayoutGridIcon />
          Arrange the workflow
        </ContextMenuItem>
      </>
    );
  }

  const { canCopy, canCut, canRemove, changeable, leftAlone, operations, results } = commands;
  // A switch says how the operations it changes are set, or, when it can change none of them, how the selected are.
  const switchable = operations.filter(operation => changeable.includes(operation.id));
  const canSwitch = switchable.length > 0;
  const switched = canSwitch ? switchable : operations;
  const keepable = results.filter(result => changeable.includes(result.operation));
  const canKeep = keepable.length > 0;
  const kept = (canKeep ? keepable : results).every(result => result.kept);
  // Why an item that would change what is selected cannot be chosen: someone else is editing all of it. Cutting what
  // has nothing to copy has no reason.
  const cutReason = canCut || !canCopy ? undefined : leftAlone;
  const deleteReason = canRemove ? undefined : leftAlone;
  const switchReason = canSwitch ? undefined : leftAlone;
  const keepReason = canKeep ? undefined : leftAlone;
  const executeReason = upTo?.problem;
  return (
    <>
      <ContextMenuItem
        disabled={!canCopy}
        onSelect={commands.copy}>
        <CopyIcon />
        Copy
        <ContextMenuShortcut>{modifier}C</ContextMenuShortcut>
      </ContextMenuItem>
      {!readonly && (
        <>
          <ContextMenuItem
            onSelect={commands.cut}
            {...(canCut ? {} : unavailable("cut", cutReason))}>
            <ScissorsIcon />
            <Named
              reasonId={reasonId("cut")}
              reason={cutReason}>
              Cut
            </Named>
            <ContextMenuShortcut>{modifier}X</ContextMenuShortcut>
          </ContextMenuItem>
          <ContextMenuItem
            disabled={!canCopy}
            onSelect={commands.duplicate}>
            <CopyPlusIcon />
            Duplicate
            <ContextMenuShortcut>{modifier}D</ContextMenuShortcut>
          </ContextMenuItem>
          <ContextMenuItem
            variant="destructive"
            onSelect={commands.remove}
            {...(canRemove ? {} : unavailable("delete", deleteReason))}>
            <Trash2Icon />
            <Named
              reasonId={reasonId("delete")}
              reason={deleteReason}>
              Delete
            </Named>
            <ContextMenuShortcut>⌫</ContextMenuShortcut>
          </ContextMenuItem>
        </>
      )}
      {!readonly && results.length + operations.length > 0 && (
        <>
          <ContextMenuSeparator />
          {results.length > 0 && (
            <ContextMenuCheckboxItem
              checked={kept}
              // The menu calls this even for a switch that waits, which then has no result to change.
              onCheckedChange={checked => commands.keep(checked)}
              {...(canKeep ? {} : unavailable("keep", keepReason))}>
              <Named
                reasonId={reasonId("keep")}
                reason={keepReason}>
                {results.length > 1 ? "Keep the results" : "Keep the result"}
              </Named>
            </ContextMenuCheckboxItem>
          )}
          {operations.length > 0 && (
            <ContextMenuCheckboxItem
              checked={switched.every(operation => operation.disabled === true)}
              onCheckedChange={checked => commands.patch({ disabled: checked })}
              {...(canSwitch ? {} : unavailable("leave-out", switchReason))}>
              <Named
                reasonId={reasonId("leave-out")}
                reason={switchReason}>
                Leave out of executions
              </Named>
            </ContextMenuCheckboxItem>
          )}
        </>
      )}
      {operations.length === 1 && upTo && (
        <>
          <ContextMenuSeparator />
          <ContextMenuItem
            onSelect={upTo.start}
            {...(executeReason === undefined ? {} : unavailable("execute", executeReason))}>
            <PlayIcon />
            <Named
              reasonId={reasonId("execute")}
              reason={executeReason}>
              Execute up to here
            </Named>
          </ContextMenuItem>
        </>
      )}
      {operations.length === 1 && onAsk && (
        <>
          <ContextMenuSeparator />
          <ContextMenuItem onSelect={onAsk}>
            <SparklesIcon />
            Ask the agent about this
          </ContextMenuItem>
        </>
      )}
    </>
  );
}

/**
 * An item's name, and under it why the item cannot be chosen now, if it cannot: the name is faded, and the reason is
 * not, to be read, as a menu shows no title. The reason describes the item, which names it by `reasonId`, and is no
 * part of its name.
 */
function Named({ reasonId, reason, children }: { reasonId: string; reason?: string; children: ReactNode }) {
  return (
    <span className="flex flex-col">
      <span className={cn(reason !== undefined && "opacity-50")}>{children}</span>
      {reason !== undefined && (
        <span
          id={reasonId}
          aria-hidden
          className="text-xs text-muted-foreground">
          {reason}
        </span>
      )}
    </span>
  );
}
