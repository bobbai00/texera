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
import { CornerDownLeftIcon, type LucideIcon, Maximize2Icon, Minimize2Icon, MinusIcon, XIcon } from "lucide-react";
import {
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useState,
} from "react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { backPanel, useFloatingArea, useSize } from "./area-context";
import {
  type Dock,
  type Handle,
  handlesOf,
  keptInside,
  mainHandleOf,
  moved,
  type Rect,
  resized,
  type Size,
} from "./geometry";
import { type FloatingPanelState, sizeOf } from "./use-floating-panel";

export interface FloatingPanelProps {
  /** The panel's state, from `useFloatingPanel`. */
  panel: FloatingPanelState;
  title: string;
  /** What assistive technology calls the panel, where its title says less, as "Code of Filter". Its title otherwise. */
  label?: string;
  icon: LucideIcon;
  /** A word or two after the title, such as how an execution stands. A minimized panel still says it. */
  status?: ReactNode;
  /** Buttons of the panel's own, in its header. */
  actions?: ReactNode;
  /** The views the panel switches between, as a column of icons down its side. A minimized panel keeps only these. */
  rail?: ReactNode;
  /** Closes what the panel shows, where that is more than minimizing it, as for an operator's code. */
  onClose?: () => void;
  /** Says what closing does, as "Close the code". */
  closeLabel?: string;
  /**
   * What the panel is called when the page changes in a view transition: the same name on the page before moves that
   * element into the panel, as a chat that moves into it from another page.
   */
  transitionName?: string;
  children: ReactNode;
}

/** The least a panel is resized to: room for its header and a line or two of what it holds. */
const minSize: Size = { width: 240, height: 120 };

/** How far the pointer goes before a press on the header moves the panel, so that a click moves nothing. */
const dragThreshold = 4;

/** Where the header is pressed to use something in it, not to move the panel. */
const controls = "button, a, input, select, textarea, [role='tab'], [role='combobox']";

const dockClassNames: Record<Dock, string> = {
  left: "top-0 left-0",
  right: "top-0 right-0",
  bottom: "bottom-0 left-0",
};

/**
 * Where each handle is pressed: a strip that straddles its edge of the panel, a little outside it and more inside, so
 * that a press on the border, or a hair off it either way, takes the edge.
 */
const handleClassNames: Record<Handle, string> = {
  left: "inset-y-0 -left-1 w-3 cursor-ew-resize",
  right: "inset-y-0 -right-1 w-3 cursor-ew-resize",
  top: "inset-x-0 -top-1 h-3 cursor-ns-resize",
  bottom: "inset-x-0 -bottom-1 h-3 cursor-ns-resize",
  "top-right": "-top-1 -right-1 size-4 cursor-nesw-resize",
  "bottom-left": "-bottom-1 -left-1 size-4 cursor-nesw-resize",
  "bottom-right": "-right-1 -bottom-1 size-4 cursor-nwse-resize",
};

/** The line along an edge that says it is dragged, on the panel's border: it shows under the pointer and in a drag. */
const edgeLineClassNames: Partial<Record<Handle, string>> = {
  left: "inset-y-2 left-1 w-0.5 -translate-x-1/2",
  right: "inset-y-2 right-1 w-0.5 translate-x-1/2",
  top: "inset-x-2 top-1 h-0.5 -translate-y-1/2",
  bottom: "inset-x-2 bottom-1 h-0.5 translate-y-1/2",
};

/** The grip in the middle of a panel's main edge, on its border, which says before any pointer that it is dragged. */
const gripClassNames: Partial<Record<Handle, string>> = {
  left: "top-1/2 left-1 h-10 w-1.5 -translate-x-1/2 -translate-y-1/2",
  right: "top-1/2 right-1 h-10 w-1.5 translate-x-1/2 -translate-y-1/2",
  top: "top-1 left-1/2 h-1.5 w-10 -translate-x-1/2 -translate-y-1/2",
};

/**
 * A panel that floats over the canvas, or whatever else its `FloatingArea` holds. It is docked to an edge of the area
 * until the user drags it by its header elsewhere, and goes back with "Dock". It is resized by the edges and the
 * corner away from the edge it is docked to: each edge shows a line while the pointer is on it, and the one across
 * from the dock, which makes the panel reach further over what it floats on, as the top of one docked to the bottom,
 * always shows a grip. It is minimized to a button, or to its rail of views if it has one, in the place it is docked. The one the user touched last is in front. A panel that can be maximized is also made to
 * cover the whole area, in front of the others, where it is neither moved nor resized, until the same button, or
 * Escape in it, restores it to where it was. The browser keeps all of it for next time.
 */
export function FloatingPanel({
  panel,
  title,
  label = title,
  icon: Icon,
  status,
  actions,
  rail,
  onClose,
  closeLabel = `Close ${title}`,
  transitionName,
  children,
}: FloatingPanelProps) {
  const area = useFloatingArea();
  const { room, order, raise, cover } = area;
  const { id, dock, placement, place, minimized, setMinimized, maximizable, maximized, setMaximized } = panel;
  const [frame, setFrame] = useState<HTMLElement | null>(null);
  // A maximized panel is as big as its area: the size it had before is the one it is restored to, and is placed by.
  const frameSize = useSize(maximized ? null : frame);
  /** Where the panel is, and how big, while the user drags it or one of its edges. */
  const [live, setLive] = useState<Rect>();
  const { width, height: heightGiven } = sizeOf(panel);
  const height = heightGiven ?? (panel.fullHeight ? area.size?.height : undefined);
  const docked = placement.at === undefined;

  // A docked panel says how much of its edge it covers, so that what is under it can make room. A maximized one
  // covers the whole area for a while, no edge of it, and says so: nothing under it makes room for it.
  const coveredWidth = Math.min(width, area.size?.width ?? width);
  const coveredHeight = Math.min(height ?? 0, area.size?.height ?? 0);
  useLayoutEffect(() => {
    cover(
      id,
      docked && !minimized && !maximized ? { dock, size: { width: coveredWidth, height: coveredHeight } } : undefined
    );
    return () => cover(id, undefined);
  }, [cover, id, dock, docked, minimized, maximized, coveredWidth, coveredHeight]);

  // A panel that is shown again comes in front of the others.
  useEffect(() => {
    if (!minimized) raise(id);
  }, [raise, id, minimized]);

  // A maximized panel is in front of every panel that is not, whichever was touched last, and the area hides those it
  // covers while it is: each panel is hidden while another one is maximized (`FloatingArea`).
  const zIndex = backPanel + order.indexOf(id) + (maximized ? order.length : 0);
  const covered = "group-has-data-maximized/area:not-data-maximized:invisible";

  if (minimized) {
    return (
      <div
        className={cn("pointer-events-auto absolute", covered, dockClassNames[dock])}
        style={{ zIndex }}>
        {rail ? (
          <Card className="gap-0 p-1 shadow-md">{rail}</Card>
        ) : (
          <Button
            variant="outline"
            title={`Show ${label}`}
            className="bg-popover shadow-md"
            onClick={() => setMinimized(false)}>
            <Icon />
            {title}
            {status && (
              <>
                {/* The title and the status are read as two words, not run together. */}{" "}
                <span className="text-muted-foreground">{status}</span>
              </>
            )}
          </Button>
        )}
      </div>
    );
  }

  /** Follows the pointer from a press on the panel until it is let go, and keeps where the panel then is. */
  function follow(
    event: ReactPointerEvent<HTMLElement>,
    step: (start: Rect, room: Size) => (dx: number, dy: number) => Rect,
    done: (rect: Rect) => void
  ) {
    if (event.button !== 0 || !frame || !room) return;
    const handle = event.currentTarget;
    const [panelBox, roomBox] = [frame.getBoundingClientRect(), room.getBoundingClientRect()];
    const start = {
      x: panelBox.left - roomBox.left,
      y: panelBox.top - roomBox.top,
      width: panelBox.width,
      height: panelBox.height,
    };
    const next = step(start, { width: roomBox.width, height: roomBox.height });
    const [fromX, fromY] = [event.clientX, event.clientY];
    let last: Rect | undefined;
    const onMove = (move: PointerEvent) => {
      const [dx, dy] = [move.clientX - fromX, move.clientY - fromY];
      if (!last && Math.abs(dx) + Math.abs(dy) < dragThreshold) return;
      last = next(dx, dy);
      setLive(last);
    };
    // The pointer is followed wherever it goes on the page, and the handle keeps it, so nothing under the pointer
    // reacts to it on the way.
    const view = handle.ownerDocument.defaultView ?? window;
    const onEnd = () => {
      view.removeEventListener("pointermove", onMove);
      view.removeEventListener("pointerup", onEnd);
      view.removeEventListener("pointercancel", onEnd);
      setLive(undefined);
      if (last) done(last);
    };
    try {
      handle.setPointerCapture(event.pointerId);
    } catch {
      // A pointer the browser does not know, as one a test makes up, is followed all the same.
    }
    view.addEventListener("pointermove", onMove);
    view.addEventListener("pointerup", onEnd);
    view.addEventListener("pointercancel", onEnd);
    // Nothing on the page is selected while the panel moves.
    event.preventDefault();
  }

  function startMove(event: ReactPointerEvent<HTMLElement>) {
    // What the header opens elsewhere on the page, such as a dialog and the menus in it, is still inside the header
    // for React, so a press there comes here too: only a press on the header itself moves the panel.
    if (!event.currentTarget.contains(event.target as Node)) return;
    if ((event.target as Element).closest(controls)) return;
    follow(
      event,
      (start, roomSize) => (dx, dy) => moved(start, dx, dy, roomSize),
      ({ x, y }) => place({ at: { x, y } })
    );
  }

  function startResize(event: ReactPointerEvent<HTMLElement>, handle: Handle) {
    follow(
      event,
      (start, roomSize) => (dx, dy) => resized(start, handle, dx, dy, minSize, roomSize),
      rect => {
        // A panel keeps fitting what it holds in the way it is not resized.
        const across = handle !== "top" && handle !== "bottom";
        const down = handle !== "left" && handle !== "right";
        place({
          size: {
            ...placement.size,
            ...(across && { width: rect.width }),
            ...(down && { height: rect.height }),
          },
          // A docked panel stays docked: the edges it is docked by did not move.
          ...(!docked && { at: { x: rect.x, y: rect.y } }),
        });
      }
    );
  }

  /**
   * Escape restores a maximized panel while the keyboard is in it, unless what it was pressed in took it first, as a
   * menu that closes on it does. It is the panel's alone: nothing else on the page, under the panel, acts on it too.
   */
  function restoreOnEscape(event: ReactKeyboardEvent<HTMLElement>) {
    if (event.key !== "Escape" || event.defaultPrevented || event.nativeEvent.isComposing) return;
    // What the panel opens elsewhere on the page, such as a dialog, is still inside the panel for React.
    if (!event.currentTarget.contains(event.target as Node)) return;
    event.preventDefault();
    event.stopPropagation();
    setMaximized(false);
  }

  // A panel that was moved stays inside its area as the area changes, as when the window is made smaller. A maximized
  // one fills the area, wherever it was.
  const at = maximized
    ? undefined
    : (live ??
      (placement.at && frameSize && area.size
        ? keptInside({ ...placement.at, ...frameSize }, area.size)
        : placement.at && { ...placement.at, width, height: height ?? 0 }));
  const style: CSSProperties = {
    zIndex,
    ...(!maximized && { width: live?.width ?? width, height: live?.height ?? height }),
    ...(at && { left: at.x, top: at.y }),
    ...(transitionName && { viewTransitionName: transitionName }),
  };

  return (
    <Card
      ref={setFrame}
      role="region"
      aria-label={label}
      style={style}
      data-maximized={maximized || undefined}
      className={cn(
        // The handles reach a little out of the panel, so what the panel holds is clipped to its corners one level in.
        "pointer-events-auto absolute max-h-full max-w-full flex-row gap-0 overflow-visible py-0 shadow-lg",
        covered,
        maximized ? "inset-0" : !at && dockClassNames[dock]
      )}
      onPointerDownCapture={() => raise(id)}
      onFocusCapture={() => raise(id)}
      onKeyDown={maximized ? restoreOnEscape : undefined}>
      <div className="flex min-w-0 flex-1 overflow-hidden rounded-[inherit]">
        {rail && <div className="flex shrink-0 flex-col border-r p-1">{rail}</div>}
        <div className="flex min-w-0 flex-1 flex-col">
          <header
            className={cn(
              "flex h-11 shrink-0 items-center gap-2 border-b pr-1.5 pl-3 select-none",
              !maximized && "cursor-grab touch-none active:cursor-grabbing"
            )}
            onPointerDown={maximized ? undefined : startMove}>
            <Icon
              aria-hidden
              className="size-4 shrink-0 text-muted-foreground"
            />
            <h2 className="min-w-0 truncate font-medium">{title}</h2>
            {status && <span className="shrink-0 text-muted-foreground">{status}</span>}
            <div className="ml-auto flex shrink-0 items-center">
              {actions}
              {!docked && !maximized && (
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={`Dock ${title}`}
                  title="Dock the panel where it was"
                  onClick={() => place({ at: undefined })}>
                  <CornerDownLeftIcon />
                </Button>
              )}
              {maximizable && (
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={maximized ? `Restore ${title}` : `Maximize ${title}`}
                  title={maximized ? "Restore the panel where it was" : "Maximize"}
                  onClick={() => setMaximized(!maximized)}>
                  {maximized ? <Minimize2Icon /> : <Maximize2Icon />}
                </Button>
              )}
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={`Minimize ${title}`}
                title="Minimize"
                onClick={() => setMinimized(true)}>
                <MinusIcon />
              </Button>
              {onClose && (
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={closeLabel}
                  title={closeLabel}
                  onClick={onClose}>
                  <XIcon />
                </Button>
              )}
            </div>
          </header>
          <div className="min-h-0 flex-auto overflow-y-auto">{children}</div>
        </div>
      </div>
      {!maximized &&
        handlesOf[dock].map(handle => (
          <div
            key={handle}
            aria-hidden
            data-handle={handle}
            className={cn("group/handle absolute z-10 touch-none", handleClassNames[handle])}
            onPointerDown={event => startResize(event, handle)}>
            {edgeLineClassNames[handle] && (
              <span
                className={cn(
                  "absolute rounded-full bg-primary opacity-0 transition-opacity group-hover/handle:opacity-100 group-active/handle:opacity-100",
                  edgeLineClassNames[handle]
                )}
              />
            )}
            {handle === mainHandleOf[dock] && (
              <span
                data-grip
                className={cn(
                  "absolute rounded-full bg-muted-foreground/60 transition-colors group-hover/handle:bg-primary group-active/handle:bg-primary",
                  gripClassNames[handle]
                )}
              />
            )}
          </div>
        ))}
    </Card>
  );
}
