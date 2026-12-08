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

import type { Meta, StoryObj } from "@storybook/react-vite";
import { HistoryIcon, Settings2Icon, ShapesIcon, SquareTerminalIcon } from "lucide-react";
import { expect, waitFor, within } from "storybook/test";
import { Button } from "@/components/ui/button";
import { useFloatingInsets } from "./area-context";
import { FloatingArea } from "./floating-area";
import { FloatingPanel } from "./floating-panel";
import { useFloatingPanel } from "./use-floating-panel";

/** An area like the workflow editor's: a panel docked to each of its edges, the one on the right maximizable if asked. */
function Workspace({ maximizable = false }: { maximizable?: boolean }) {
  const operators = useFloatingPanel({ id: "story-operators", dock: "left", size: { width: 280, height: 320 } });
  const properties = useFloatingPanel({ id: "story-properties", dock: "right", size: { width: 300 }, maximizable });
  const execution = useFloatingPanel({ id: "story-execution", dock: "bottom", size: { width: 520, height: 200 } });
  return (
    <FloatingArea
      className="h-150 w-300 rounded-lg border bg-muted"
      panels={
        <>
          <FloatingPanel
            panel={operators}
            title="Operators"
            icon={ShapesIcon}
            rail={
              <>
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label="Operators"
                  onClick={() => operators.setMinimized(false)}>
                  <ShapesIcon />
                </Button>
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label="Versions">
                  <HistoryIcon />
                </Button>
              </>
            }>
            <p className="p-3">Every operator, in its groups.</p>
          </FloatingPanel>
          <FloatingPanel
            panel={properties}
            title="Properties"
            icon={Settings2Icon}>
            <p className="p-4">The properties of the operator that is selected, as tall as they are.</p>
          </FloatingPanel>
          <FloatingPanel
            panel={execution}
            title="Execution"
            icon={SquareTerminalIcon}
            status="Completed">
            <p className="p-3">What the execution did.</p>
          </FloatingPanel>
        </>
      }>
      <Covered />
    </FloatingArea>
  );
}

/** What the docked panels cover, as what lies under them reads it. */
function Covered() {
  const { left, right, bottom } = useFloatingInsets() ?? { left: "?", right: "?", bottom: "?" };
  return (
    <output
      aria-label="Covered"
      className="absolute inset-0 flex items-center justify-center text-muted-foreground">
      {`left ${left}, right ${right}, bottom ${bottom}`}
    </output>
  );
}

const meta = {
  render: () => <Workspace />,
  // Each story starts with the panels as the browser has never seen them.
  beforeEach: () => localStorage.clear(),
} satisfies Meta;

export default meta;

type Story = StoryObj<typeof meta>;

/** Three panels, each docked to an edge, with what they cover kept free for what is under them. */
export const Docked: Story = {
  play: async ({ canvas }) => {
    // Each panel stands a margin of 12 from the edge, and covers that much more.
    await waitFor(() =>
      expect(canvas.getByRole("status", { name: "Covered" })).toHaveTextContent("left 292, right 312, bottom 212")
    );
  },
};

/** A panel dragged by its header, then by its right edge, and docked again. */
export const MovedAndResized: Story = {
  play: async ({ canvas, userEvent }) => {
    const panel = canvas.getByRole("region", { name: "Operators" });
    const covered = canvas.getByRole("status", { name: "Covered" });
    await waitFor(() => expect(covered).toHaveTextContent("left 292, right 312, bottom 212"));
    const before = panel.getBoundingClientRect();
    const header = within(panel).getByRole("heading", { name: "Operators" });
    await userEvent.pointer([
      { keys: "[MouseLeft>]", target: header, coords: { clientX: before.left + 60, clientY: before.top + 20 } },
      { coords: { clientX: before.left + 160, clientY: before.top + 70 } },
      { coords: { clientX: before.left + 260, clientY: before.top + 120 } },
      { keys: "[/MouseLeft]" },
    ]);

    // A panel that was moved covers no edge.
    await waitFor(() => expect(covered).toHaveTextContent("left 0, right 312, bottom 212"));
    const moved = panel.getBoundingClientRect();
    await expect([moved.left - before.left, moved.top - before.top]).toEqual([200, 100]);

    const edge = panel.querySelector<HTMLElement>("[data-handle='right']")!;
    await userEvent.pointer([
      { keys: "[MouseLeft>]", target: edge, coords: { clientX: moved.right - 2, clientY: moved.top + 100 } },
      { coords: { clientX: moved.right + 78, clientY: moved.top + 100 } },
      { keys: "[/MouseLeft]" },
    ]);
    await waitFor(() => expect(panel.getBoundingClientRect().width).toBe(moved.width + 80));

    await userEvent.click(within(panel).getByRole("button", { name: "Dock Operators" }));
    await waitFor(() => expect(covered).toHaveTextContent("left 372, right 312, bottom 212"));
    const docked = panel.getBoundingClientRect();
    await expect([docked.left, docked.top, docked.width]).toEqual([before.left, before.top, before.width + 80]);
  },
};

/** A click on a panel's header, without a drag, leaves it where it is. */
export const ClickedNotMoved: Story = {
  play: async ({ canvas, userEvent }) => {
    const panel = canvas.getByRole("region", { name: "Properties" });
    await userEvent.click(within(panel).getByRole("heading", { name: "Properties" }));

    await expect(within(panel).queryByRole("button", { name: "Dock Properties" })).not.toBeInTheDocument();
  },
};

/**
 * A panel docked to the bottom made taller by its top edge, which carries a grip: a press on the border, or a hair
 * off it either way, takes the edge, and the panel stays docked, covering that much more of the bottom.
 */
export const MadeTaller: Story = {
  play: async ({ canvas, userEvent }) => {
    const panel = canvas.getByRole("region", { name: "Execution" });
    const covered = canvas.getByRole("status", { name: "Covered" });
    await waitFor(() => expect(covered).toHaveTextContent("left 292, right 312, bottom 212"));
    const before = panel.getBoundingClientRect();
    await expect(panel.querySelector("[data-handle='top'] [data-grip]")).toBeVisible();
    // What the pointer is on just above the border, and just below it, is the edge.
    const under = (dy: number) => document.elementFromPoint(before.left + 100, before.top + dy)!;
    for (const dy of [-3, 3]) await expect(under(dy).closest("[data-handle]")).toHaveAttribute("data-handle", "top");

    await userEvent.pointer([
      { keys: "[MouseLeft>]", target: under(-3), coords: { clientX: before.left + 100, clientY: before.top - 3 } },
      { coords: { clientX: before.left + 100, clientY: before.top - 63 } },
      { coords: { clientX: before.left + 100, clientY: before.top - 123 } },
      { keys: "[/MouseLeft]" },
    ]);

    await waitFor(() => expect(covered).toHaveTextContent("left 292, right 312, bottom 332"));
    const after = panel.getBoundingClientRect();
    await expect([after.height, after.bottom, after.left]).toEqual([before.height + 120, before.bottom, before.left]);
    await expect(within(panel).queryByRole("button", { name: "Dock Execution" })).not.toBeInTheDocument();
  },
};

/** Panels minimized to a button, or to their rail, in the place they are docked. */
export const Minimized: Story = {
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Minimize Operators" }));
    await userEvent.click(canvas.getByRole("button", { name: "Minimize Execution" }));

    await expect(canvas.getByRole("button", { name: "Execution Completed" })).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Versions" })).toBeVisible();
    await waitFor(() =>
      expect(canvas.getByRole("status", { name: "Covered" })).toHaveTextContent("left 0, right 312, bottom 0")
    );

    await userEvent.click(canvas.getByRole("button", { name: "Operators" }));
    await expect(canvas.getByRole("region", { name: "Operators" })).toBeVisible();
  },
};

/**
 * A panel that can be maximized, covering the room the panels stand in, in front of the others, minimized or not. It
 * is all that shows of the area: what it covers is hidden, and the keyboard does not reach it. What is under it makes
 * no room for it, and keeps the room it makes for the others.
 */
export const Maximized: Story = {
  render: () => <Workspace maximizable />,
  play: async ({ canvas, userEvent }) => {
    const panel = canvas.getByRole("region", { name: "Properties" });
    const covered = canvas.getByRole("status", { name: "Covered" });
    await waitFor(() => expect(covered).toHaveTextContent("left 292, right 312, bottom 212"));
    await userEvent.click(canvas.getByRole("button", { name: "Minimize Execution" }));
    await expect(canvas.queryByRole("button", { name: "Maximize Operators" })).not.toBeInTheDocument();
    const others = [
      canvas.getByRole("region", { name: "Operators" }),
      canvas.getByRole("button", { name: /^Execution/ }),
    ];

    await userEvent.click(within(panel).getByRole("button", { name: "Maximize Properties" }));

    const room = panel.parentElement!.getBoundingClientRect();
    await waitFor(() => expect(panel.getBoundingClientRect().toJSON()).toEqual(room.toJSON()));
    await waitFor(() => expect(covered).toHaveTextContent("left 292, right 0, bottom 0"));
    // In front of every other panel, and of the button the execution's is minimized to, which are hidden under it.
    for (const other of others) {
      const { left, top, width, height } = other.getBoundingClientRect();
      await expect(panel.contains(document.elementFromPoint(left + width / 2, top + height / 2))).toBe(true);
      await expect(other).not.toBeVisible();
    }
    await expect(covered).not.toBeVisible();
    await expect(panel).toBeVisible();
    await expect(panel.querySelector("[data-handle]")).toBeNull();
    // The keyboard goes from the panel to nothing it covers.
    await userEvent.tab({ shift: true });
    await expect(others.some(other => other.contains(document.activeElement))).toBe(false);
  },
};

/** A panel the user moved, maximized, and restored by Escape to where they moved it, as big as it was. */
export const MaximizedAndRestored: Story = {
  render: () => <Workspace maximizable />,
  play: async ({ canvas, userEvent }) => {
    const panel = canvas.getByRole("region", { name: "Properties" });
    const header = within(panel).getByRole("heading", { name: "Properties" });
    const docked = panel.getBoundingClientRect();
    await userEvent.pointer([
      { keys: "[MouseLeft>]", target: header, coords: { clientX: docked.left + 60, clientY: docked.top + 20 } },
      { coords: { clientX: docked.left - 100, clientY: docked.top + 70 } },
      { coords: { clientX: docked.left - 200, clientY: docked.top + 120 } },
      { keys: "[/MouseLeft]" },
    ]);
    await waitFor(() => expect(within(panel).getByRole("button", { name: "Dock Properties" })).toBeVisible());
    const moved = panel.getBoundingClientRect();

    await userEvent.click(within(panel).getByRole("button", { name: "Maximize Properties" }));
    await waitFor(() => expect(panel.getBoundingClientRect().width).toBe(panel.parentElement!.clientWidth));
    // Dragging its header moves nothing while it covers the area.
    const maximized = panel.getBoundingClientRect();
    await userEvent.pointer([
      { keys: "[MouseLeft>]", target: header, coords: { clientX: maximized.left + 60, clientY: maximized.top + 20 } },
      { coords: { clientX: maximized.left + 160, clientY: maximized.top + 120 } },
      { keys: "[/MouseLeft]" },
    ]);
    await expect(panel.getBoundingClientRect().toJSON()).toEqual(maximized.toJSON());
    // Escape restores it while the keyboard is in it.
    within(panel).getByRole("button", { name: "Restore Properties" }).focus();
    await userEvent.keyboard("{Escape}");

    await waitFor(() => expect(panel.getBoundingClientRect().toJSON()).toEqual(moved.toJSON()));
    await expect(within(panel).getByRole("button", { name: "Maximize Properties" })).toBeVisible();
  },
};
