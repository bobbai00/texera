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

import { Trash2Icon, XIcon } from "lucide-react";
import { type KeyboardEvent, type ReactNode, useEffect, useRef } from "react";
import { operatorImage } from "@/components/canvas/operator-images";
import { Button } from "@/components/ui/button";

export interface OperationCardProps {
  /** The name of the operation, as the card is called. */
  name: string;
  operatorType: string;
  /** The name of its operator's type. */
  typeName: string;
  onClose: () => void;
  /** Removes the operation, on a page that changes the graph. */
  onRemove?: () => void;
  /** How it makes what it makes: its operator's settings, to read or to change. */
  children?: ReactNode;
}

/**
 * The card an operation's mark opens, which hangs under the mark, on a dashed stem: the operator, by its picture, its
 * name and its type's, and its settings, to read or, on a page that changes the graph, to change, with a button that
 * removes the operation. It is as large on the screen at any zoom; what it holds scrolls in it. It takes the keyboard
 * when it opens, unless what it holds took it first, as the first setting of an operation just added does, and Escape
 * in it closes it. The keys pressed in a list that one of its fields opens are the list's alone.
 */
export function OperationCard({ name, operatorType, typeName, onClose, onRemove, children }: OperationCardProps) {
  const box = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!box.current?.contains(document.activeElement)) box.current?.focus({ preventScroll: true });
  }, []);
  const image = operatorImage(operatorType);

  function handleKeyDown(event: KeyboardEvent) {
    // Such a list lies apart from the card, under the page's body, where the canvas takes Backspace and Delete for
    // deleting what is selected, as the operation is: the canvas leaves alone only what is pressed in the card itself.
    if (!(event.target instanceof Node && event.currentTarget.contains(event.target))) event.stopPropagation();
    // An Escape that closed something in the card, such as a list of choices, was that one's.
    if (event.key !== "Escape" || event.defaultPrevented) return;
    event.preventDefault();
    onClose();
  }

  return (
    <section
      ref={box}
      tabIndex={-1}
      aria-label={name}
      className="nokey relative flex max-h-112 w-96 max-w-screen cursor-default flex-col rounded-xl border border-primary bg-popover text-popover-foreground shadow-lg outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
      onKeyDown={handleKeyDown}>
      <span
        aria-hidden
        className="absolute bottom-full left-1/2 h-2 border-l border-dashed border-primary"
      />
      <header className="flex items-center gap-2 border-b py-1 pr-1 pl-3">
        {image && (
          <img
            src={image}
            alt=""
            draggable={false}
            className="size-5 shrink-0 object-contain dark:invert"
          />
        )}
        <h3
          className="min-w-0 flex-1 truncate text-sm font-medium"
          title={name}>
          {name}
        </h3>
        {typeName !== name && <span className="shrink-0 text-xs text-muted-foreground">{typeName}</span>}
        {onRemove && (
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={`Remove ${name}`}
            title={`Remove ${name}`}
            onClick={onRemove}>
            <Trash2Icon />
          </Button>
        )}
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={`Close ${name}`}
          onClick={onClose}>
          <XIcon />
        </Button>
      </header>
      <div className="min-h-0 flex-1 overflow-auto rounded-b-xl p-3">{children}</div>
    </section>
  );
}
