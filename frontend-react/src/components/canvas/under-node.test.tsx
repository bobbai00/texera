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

import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ReactFlowProvider } from "@xyflow/react";
import { useRef, useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { UnderNode } from "./under-node";

/**
 * A canvas that hears what reaches it, with a node's button that opens a card under the node, as React draws it: in a
 * layer apart from the canvas, though React hands its events on to the canvas. The card closes by its own button, by a
 * field elsewhere taking the keyboard, or with the node, as when the node is removed.
 */
function Canvas({ heard }: { heard: (what: string) => void }) {
  const [front, setFront] = useState<HTMLDivElement | null>(null);
  const [open, setOpen] = useState(false);
  const [there, setThere] = useState(true);
  const opener = useRef<HTMLButtonElement>(null);
  return (
    <ReactFlowProvider>
      <div
        aria-label="Canvas"
        tabIndex={-1}
        className="react-flow"
        onKeyDown={event => heard(`keydown ${event.key}`)}
        onCopy={() => heard("copy")}
        onCut={() => heard("cut")}
        onPaste={() => heard("paste")}
        onContextMenu={() => heard("contextmenu")}>
        {there && (
          <button
            ref={opener}
            type="button"
            onClick={() => setOpen(!open)}>
            Open
          </button>
        )}
        {open && front && (
          <UnderNode
            front={front}
            nodeId="limit"
            x={0}
            y={0}
            opener={opener}>
            <section aria-label="Card">
              <button
                type="button"
                onClick={() => setOpen(false)}>
                Close
              </button>
              <button
                type="button"
                onClick={() => {
                  setOpen(false);
                  setThere(false);
                }}>
                Remove
              </button>
            </section>
          </UnderNode>
        )}
      </div>
      <input
        aria-label="Elsewhere"
        onFocus={() => setOpen(false)}
      />
      <div ref={setFront} />
    </ReactFlowProvider>
  );
}

/** Opens the card, and gives what the canvas heard from then on. */
async function openCard() {
  const user = userEvent.setup();
  const heard = vi.fn<(what: string) => void>();
  render(<Canvas heard={heard} />);
  await user.click(screen.getByRole("button", { name: "Open" }));
  heard.mockClear();
  return { user, heard };
}

describe("UnderNode", () => {
  it("keeps what is pressed, copied, cut, pasted or right-clicked in it from the canvas", async () => {
    const { user, heard } = await openCard();
    const close = screen.getByRole("button", { name: "Close" });
    close.focus();

    await user.keyboard("{Backspace}{Delete}a");
    fireEvent.copy(close);
    fireEvent.cut(close);
    fireEvent.paste(close);
    // Nothing took the right-click: the browser's own menu opens there.
    expect(fireEvent.contextMenu(close)).toBe(true);

    expect(heard).not.toHaveBeenCalled();
  });

  it("hands undoing on to the canvas, and Ctrl pressed alone, which the canvas reads for what is clicked next", async () => {
    const { user, heard } = await openCard();
    screen.getByRole("button", { name: "Close" }).focus();

    await user.keyboard("{Control>}z{/Control}{Shift>}");

    expect(heard.mock.calls.map(([what]) => what)).toEqual(["keydown Control", "keydown z", "keydown Shift"]);
  });

  it("gives the keyboard back to what opened it once it closes with the keyboard in it", async () => {
    const { user } = await openCard();

    await user.click(screen.getByRole("button", { name: "Close" }));

    expect(screen.queryByRole("region", { name: "Card" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Open" })).toHaveFocus();
  });

  it("gives the keyboard to the canvas once it is gone with what opened it", async () => {
    const { user } = await openCard();

    await user.click(screen.getByRole("button", { name: "Remove" }));

    expect(screen.queryByRole("button", { name: "Open" })).not.toBeInTheDocument();
    expect(screen.getByLabelText("Canvas")).toHaveFocus();
  });

  it("leaves the keyboard where it went when it closes after the keyboard left it", async () => {
    const { user } = await openCard();

    await user.click(screen.getByLabelText("Elsewhere"));

    expect(screen.queryByRole("region", { name: "Card" })).not.toBeInTheDocument();
    expect(screen.getByLabelText("Elsewhere")).toHaveFocus();
  });
});
