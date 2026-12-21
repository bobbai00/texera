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

import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HistoryIcon, ShapesIcon, SparklesIcon, SquareTerminalIcon } from "lucide-react";
import { createRef, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { useFloatingInsets } from "./area-context";
import { FloatingArea } from "./floating-area";
import { FloatingFront } from "./floating-front";
import { FloatingPanel } from "./floating-panel";
import { placementOf, useFloatingPanel } from "./use-floating-panel";

/** A panel docked to the left edge of an area, with what the area's docked panels cover shown under it. */
function Docked({ rail, onClose }: { rail?: ReactNode; onClose?: () => void }) {
  const panel = useFloatingPanel({ id: "operators", dock: "left", size: { width: 280, height: 400 } });
  return (
    <FloatingArea
      panels={
        <FloatingPanel
          panel={panel}
          title="Operators"
          icon={ShapesIcon}
          status="12 found"
          rail={rail}
          onClose={onClose}
          closeLabel="Close the operators">
          <p>Every operator</p>
        </FloatingPanel>
      }>
      <Covered />
    </FloatingArea>
  );
}

/** A panel docked to the bottom edge of an area, as an execution's is in the editor. */
function AtTheBottom() {
  const panel = useFloatingPanel({ id: "execution", dock: "bottom", size: { width: 720, height: 300 } });
  return (
    <FloatingArea
      panels={
        <FloatingPanel
          panel={panel}
          title="Execution"
          icon={SquareTerminalIcon}>
          <p>The rows</p>
        </FloatingPanel>
      }>
      <p>The canvas</p>
    </FloatingArea>
  );
}

function Covered() {
  const { left, right, bottom } = useFloatingInsets() ?? { left: "?", right: "?", bottom: "?" };
  return <output aria-label="Covered">{`left ${left}, right ${right}, bottom ${bottom}`}</output>;
}

/** Two panels in one area, docked to opposite edges, over a canvas unless they are given something else. */
function TwoPanels({ children = <p>The canvas</p> }: { children?: ReactNode }) {
  const left = useFloatingPanel({ id: "left", dock: "left", size: { width: 280 } });
  const right = useFloatingPanel({ id: "right", dock: "right", size: { width: 320 } });
  return (
    <FloatingArea
      panels={
        <>
          <FloatingPanel
            panel={left}
            title="Versions"
            icon={HistoryIcon}>
            <button type="button">A version</button>
          </FloatingPanel>
          <FloatingPanel
            panel={right}
            title="Properties"
            icon={ShapesIcon}>
            <button type="button">A property</button>
          </FloatingPanel>
        </>
      }>
      {children}
    </FloatingArea>
  );
}

/** A panel docked to the left that runs from its area's top to its bottom, as the editor's list of what is on it. */
function FullHeight() {
  const panel = useFloatingPanel({ id: "workspace", dock: "left", size: { width: 280 }, fullHeight: true });
  return (
    <FloatingArea
      panels={
        <FloatingPanel
          panel={panel}
          title="On this workflow"
          icon={ShapesIcon}>
          <p>Resources</p>
        </FloatingPanel>
      }>
      <p>The canvas</p>
    </FloatingArea>
  );
}

/** A panel whose header has opened something elsewhere on the page, as a dialog opened from it is. */
function OpenedFromHeader() {
  const panel = useFloatingPanel({ id: "agent", dock: "right", size: { width: 320, height: 400 } });
  return (
    <FloatingArea
      panels={
        <FloatingPanel
          panel={panel}
          title="Agent"
          icon={ShapesIcon}
          actions={createPortal(
            <div
              role="option"
              aria-selected={false}>
              Can edit
            </div>,
            document.body
          )}>
          <p>The chat</p>
        </FloatingPanel>
      }>
      <p>The canvas</p>
    </FloatingArea>
  );
}

/**
 * An area like the editor's, on a page that takes keys of its own: a panel docked to its left edge, and the agent's
 * chat docked to its right, which can be maximized, with a menu of its header that opens elsewhere on the page and a
 * field that takes Escape for itself. What the docked panels cover is shown under them.
 */
function WithAgent({ onPageKey }: { onPageKey?: (key: string) => void }) {
  const operators = useFloatingPanel({ id: "operators", dock: "left", size: { width: 280, height: 400 } });
  const agent = useFloatingPanel({ id: "agent", dock: "right", size: { width: 320, height: 400 }, maximizable: true });
  return (
    <div onKeyDown={event => onPageKey?.(event.key)}>
      <FloatingArea
        panels={
          <>
            <FloatingPanel
              panel={operators}
              title="Operators"
              icon={ShapesIcon}>
              <p>Every operator</p>
            </FloatingPanel>
            <FloatingPanel
              panel={agent}
              title="Agent"
              icon={SparklesIcon}
              actions={createPortal(<button type="button">Can edit</button>, document.body)}>
              <textarea aria-label="Message the agent" />
              <input
                aria-label="Find in the chat"
                onKeyDown={event => {
                  if (event.key === "Escape") event.preventDefault();
                }}
              />
            </FloatingPanel>
          </>
        }>
        <Covered />
        <button type="button">On the canvas</button>
      </FloatingArea>
    </div>
  );
}

const zIndexOf = (name: string) => Number(screen.getByRole("region", { name }).style.zIndex);

describe("a floating panel", () => {
  it("says what it holds, and is minimized to a button that shows it again, which the browser keeps", async () => {
    const user = userEvent.setup();
    const { unmount } = render(<Docked />);
    const panel = screen.getByRole("region", { name: "Operators" });
    expect(panel).toHaveTextContent("Every operator");
    expect(panel).toHaveTextContent("12 found");

    await user.click(screen.getByRole("button", { name: "Minimize Operators" }));
    expect(screen.queryByRole("region", { name: "Operators" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Operators 12 found" })).toBeVisible();

    unmount();
    render(<Docked />);
    await user.click(screen.getByRole("button", { name: "Operators 12 found" }));
    expect(screen.getByRole("region", { name: "Operators" })).toHaveTextContent("Every operator");
  });

  it("keeps its rail of views when it is minimized", async () => {
    const user = userEvent.setup();
    render(<Docked rail={<button type="button">Versions</button>} />);

    await user.click(screen.getByRole("button", { name: "Minimize Operators" }));

    expect(screen.queryByText("Every operator")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Versions" })).toBeVisible();
    expect(screen.queryByRole("button", { name: /^Operators/ })).not.toBeInTheDocument();
  });

  it("is docked again where it was, once the user moved it", async () => {
    localStorage.setItem("texera.panel.operators", JSON.stringify({ minimized: false, at: { x: 300, y: 200 } }));
    const user = userEvent.setup();
    render(<Docked />);

    await user.click(screen.getByRole("button", { name: "Dock Operators" }));

    expect(screen.queryByRole("button", { name: "Dock Operators" })).not.toBeInTheDocument();
    expect(JSON.parse(localStorage.getItem("texera.panel.operators")!)).toEqual({ minimized: false, maximized: false });
  });

  it("closes what it shows, where that is more than minimizing it", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(<Docked onClose={onClose} />);

    await user.click(screen.getByRole("button", { name: "Close the operators" }));

    expect(onClose).toHaveBeenCalledOnce();
  });

  it("makes room on its edge for what is under it, while it is docked and open", async () => {
    const user = userEvent.setup();
    render(<Docked />);
    const covered = screen.getByRole("status", { name: "Covered" });
    expect(covered).toHaveTextContent("left 280, right 0, bottom 0");

    await user.click(screen.getByRole("button", { name: "Minimize Operators" }));
    expect(covered).toHaveTextContent("left 0, right 0, bottom 0");
  });

  it("makes no room once the user moved it elsewhere", () => {
    localStorage.setItem("texera.panel.operators", JSON.stringify({ minimized: false, at: { x: 300, y: 200 } }));
    render(<Docked />);

    expect(screen.getByRole("status", { name: "Covered" })).toHaveTextContent("left 0, right 0, bottom 0");
  });

  it("is as tall as its area where it says so, until the user gives it a height", () => {
    // Every element is measured 1,200 by 800 here (src/testing/setup.ts).
    const { unmount } = render(<FullHeight />);
    expect(screen.getByRole("region", { name: "On this workflow" }).style.height).toBe("800px");
    unmount();

    localStorage.setItem("texera.panel.workspace", JSON.stringify({ minimized: false, size: { height: 300 } }));
    render(<FullHeight />);
    expect(screen.getByRole("region", { name: "On this workflow" }).style.height).toBe("300px");
  });

  it("comes in front of the others when it is used", async () => {
    const user = userEvent.setup();
    render(<TwoPanels />);
    expect(zIndexOf("Properties")).toBeGreaterThan(zIndexOf("Versions"));

    await user.click(screen.getByRole("button", { name: "A version" }));

    expect(zIndexOf("Versions")).toBeGreaterThan(zIndexOf("Properties"));
  });

  it("stays in front of what is opened in the layer over what they float on, whichever was used last", async () => {
    const user = userEvent.setup();
    const front = createRef<HTMLDivElement>();
    render(
      <TwoPanels>
        <p>The canvas</p>
        <FloatingFront ref={front} />
      </TwoPanels>
    );
    const frontAt = () => Number(front.current?.style.zIndex);
    const panelsAt = () => Math.min(zIndexOf("Versions"), zIndexOf("Properties"));
    expect(frontAt()).toBeLessThan(panelsAt());

    await user.click(screen.getByRole("button", { name: "A version" }));

    expect(frontAt()).toBeLessThan(panelsAt());
    // The pointer goes through the layer to what is under it.
    expect(front.current).toHaveClass("pointer-events-none");
  });

  it("is made taller by its top edge, which carries a grip, where it is docked to the bottom, and stays docked", () => {
    // The panels' room is 1200 by 800, and the panel stands at its bottom left, 720 by 300.
    const boxes = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
      this: HTMLElement
    ) {
      const [left, top, width, height] = this.role === "region" ? [12, 512, 720, 300] : [12, 12, 1200, 800];
      return DOMRect.fromRect({ x: left, y: top, width, height });
    });
    onTestFinished(() => boxes.mockRestore());
    render(<AtTheBottom />);
    const panel = screen.getByRole("region", { name: "Execution" });
    const edge = panel.querySelector("[data-handle='top']")!;
    // The grip is on the edge across from the dock alone.
    expect(edge.querySelector("[data-grip]")).not.toBeNull();
    expect(panel.querySelectorAll("[data-grip]")).toHaveLength(1);

    fireEvent.pointerDown(edge, { button: 0, clientX: 300, clientY: 512 });
    fireEvent.pointerMove(window, { clientX: 300, clientY: 312 });
    expect(panel.style.height).toBe("500px");
    fireEvent.pointerUp(window);

    expect(panel.style.height).toBe("500px");
    expect(screen.queryByRole("button", { name: "Dock Execution" })).not.toBeInTheDocument();
    expect(JSON.parse(localStorage.getItem("texera.panel.execution")!)).toEqual({
      minimized: false,
      maximized: false,
      size: { height: 500 },
    });
  });

  it("is moved by a press on its header, and not by one in what its header opened elsewhere, such as a menu", () => {
    render(<OpenedFromHeader />);

    // A press that moves the panel is kept from the page; one in the menu is left to the menu.
    expect(fireEvent.pointerDown(screen.getByRole("heading", { name: "Agent" }), { button: 0 })).toBe(false);
    fireEvent.pointerUp(window);
    expect(fireEvent.pointerDown(screen.getByRole("option", { name: "Can edit" }), { button: 0 })).toBe(true);
  });
});

describe("a panel that can be maximized", () => {
  it("covers its whole area in front of the others, where it is neither moved nor resized, and no edge of it", async () => {
    const user = userEvent.setup();
    render(<WithAgent />);
    const agent = screen.getByRole("region", { name: "Agent" });
    const covered = screen.getByRole("status", { name: "Covered" });
    expect(covered).toHaveTextContent("left 280, right 320, bottom 0");
    // Only a panel that says it can be maximized has the button.
    expect(screen.queryByRole("button", { name: "Maximize Operators" })).not.toBeInTheDocument();

    await user.click(within(agent).getByRole("button", { name: "Maximize Agent" }));

    expect(within(agent).queryByRole("button", { name: "Maximize Agent" })).not.toBeInTheDocument();
    expect(within(agent).getByRole("button", { name: "Restore Agent" })).toBeVisible();
    // What is under it makes no room for it, and keeps the room it makes for the others.
    expect(covered).toHaveTextContent("left 280, right 0, bottom 0");
    // It stays in front of a panel that is used after it.
    await user.click(screen.getByText("Every operator"));
    expect(zIndexOf("Agent")).toBeGreaterThan(zIndexOf("Operators"));
    // A press on its header is left to the page, and it has no edges to drag.
    expect(fireEvent.pointerDown(within(agent).getByRole("heading", { name: "Agent" }), { button: 0 })).toBe(true);
    fireEvent.pointerUp(window);
    expect(agent.querySelector("[data-handle]")).toBeNull();
    expect(JSON.parse(localStorage.getItem("texera.panel.agent")!)).toEqual({ minimized: false, maximized: true });
  });

  it("is restored to where it was by the same button, or by Escape while the keyboard is in it", async () => {
    localStorage.setItem("texera.panel.agent", JSON.stringify({ minimized: false, at: { x: 300, y: 200 } }));
    const user = userEvent.setup();
    const onPageKey = vi.fn();
    render(<WithAgent onPageKey={onPageKey} />);
    const agent = screen.getByRole("region", { name: "Agent" });

    await user.click(within(agent).getByRole("button", { name: "Maximize Agent" }));
    // A panel that covers the whole area is docked nowhere to go back to.
    expect(within(agent).queryByRole("button", { name: "Dock Agent" })).not.toBeInTheDocument();
    await user.click(within(agent).getByRole("button", { name: "Restore Agent" }));
    expect(within(agent).getByRole("button", { name: "Dock Agent" })).toBeVisible();

    await user.click(within(agent).getByRole("button", { name: "Maximize Agent" }));
    // Escape elsewhere on the page leaves the panel as it is.
    await user.click(screen.getByRole("button", { name: "On the canvas" }));
    await user.keyboard("{Escape}");
    expect(within(agent).getByRole("button", { name: "Restore Agent" })).toBeVisible();
    expect(onPageKey).toHaveBeenLastCalledWith("Escape");
    onPageKey.mockClear();

    await user.type(within(agent).getByRole("textbox", { name: "Message the agent" }), "Half a thought{Escape}");

    expect(within(agent).getByRole("button", { name: "Maximize Agent" })).toBeVisible();
    expect(within(agent).getByRole("button", { name: "Dock Agent" })).toBeVisible();
    // What was in it stays, and the Escape is the panel's alone: the page under it does nothing with it.
    expect(within(agent).getByRole("textbox", { name: "Message the agent" })).toHaveValue("Half a thought");
    expect(within(agent).getByRole("textbox", { name: "Message the agent" })).toHaveFocus();
    expect(onPageKey).not.toHaveBeenCalledWith("Escape");
    expect(JSON.parse(localStorage.getItem("texera.panel.agent")!)).toEqual({
      minimized: false,
      maximized: false,
      at: { x: 300, y: 200 },
    });
  });

  it("leaves Escape to what takes it first, in the panel or in what it opened elsewhere on the page", async () => {
    const user = userEvent.setup();
    render(<WithAgent />);
    const agent = screen.getByRole("region", { name: "Agent" });
    await user.click(within(agent).getByRole("button", { name: "Maximize Agent" }));

    await user.click(within(agent).getByRole("textbox", { name: "Find in the chat" }));
    await user.keyboard("{Escape}");
    await user.click(screen.getByRole("button", { name: "Can edit" }));
    await user.keyboard("{Escape}");

    expect(within(agent).getByRole("button", { name: "Restore Agent" })).toBeVisible();
  });

  it("comes back maximized when it is shown after it was minimized, and when the page is opened again", async () => {
    const user = userEvent.setup();
    const { unmount } = render(<WithAgent />);
    await user.click(screen.getByRole("button", { name: "Maximize Agent" }));

    await user.click(screen.getByRole("button", { name: "Minimize Agent" }));
    expect(screen.queryByRole("region", { name: "Agent" })).not.toBeInTheDocument();
    expect(screen.getByRole("status", { name: "Covered" })).toHaveTextContent("left 280, right 0, bottom 0");
    await user.click(screen.getByRole("button", { name: "Agent" }));
    expect(
      within(screen.getByRole("region", { name: "Agent" })).getByRole("button", { name: "Restore Agent" })
    ).toBeVisible();

    unmount();
    render(<WithAgent />);
    expect(screen.getByRole("button", { name: "Restore Agent" })).toBeVisible();
    expect(screen.getByRole("status", { name: "Covered" })).toHaveTextContent("left 280, right 0, bottom 0");
  });

  it("is never maximized where it cannot be, whatever the browser kept", () => {
    localStorage.setItem("texera.panel.operators", JSON.stringify({ minimized: false, maximized: true }));
    render(<Docked />);

    expect(screen.queryByRole("button", { name: "Restore Operators" })).not.toBeInTheDocument();
    expect(screen.getByRole("status", { name: "Covered" })).toHaveTextContent("left 280, right 0, bottom 0");
  });
});

describe("how the browser kept a panel", () => {
  it("is read back as it was kept", () => {
    expect(placementOf({ minimized: true, maximized: true, at: { x: 10, y: 20 }, size: { width: 300 } })).toEqual({
      minimized: true,
      maximized: true,
      at: { x: 10, y: 20 },
      size: { width: 300, height: undefined },
    });
  });

  it("reads what was kept before panels could be maximized as a panel that is not", () => {
    expect(placementOf({ minimized: true, at: { x: 10, y: 20 } })).toEqual({
      minimized: true,
      maximized: false,
      at: { x: 10, y: 20 },
    });
  });

  it("reads a panel that starts minimized as minimized, until the browser keeps how the user left it", () => {
    expect(placementOf(undefined, true)).toEqual({ minimized: true, maximized: false });
    expect(placementOf({ at: { x: 10, y: 20 } }, true)).toMatchObject({ minimized: true });
    expect(placementOf({ minimized: false }, true)).toEqual({ minimized: false, maximized: false });
  });

  it("leaves out anything it cannot use", () => {
    expect(placementOf(undefined)).toEqual({ minimized: false, maximized: false });
    expect(placementOf("docked")).toEqual({ minimized: false, maximized: false });
    expect(
      placementOf({
        minimized: "yes",
        maximized: 1,
        at: { x: "10", y: 20 },
        size: { width: -5, height: Infinity },
      })
    ).toEqual({ minimized: false, maximized: false });
  });
});
