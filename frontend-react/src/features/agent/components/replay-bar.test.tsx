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

import { act, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ReplayBar } from "./replay-bar";

const onExit = vi.fn();

/** The bar over a chat of four steps, which keeps how many are played as the chat's body does. */
function Replay({ from = 1 }: { from?: number }) {
  const [played, setPlayed] = useState(from);
  return (
    <ReplayBar
      played={played}
      steps={4}
      onPlayed={setPlayed}
      onExit={onExit}
    />
  );
}

const standsAt = () => screen.getByRole("status").textContent;
const slider = () => screen.getByRole("slider", { name: "Step of the chat" });

describe("ReplayBar", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    onExit.mockClear();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("steps back and on, as far as the chat goes, and to any step with the slider", () => {
    render(<Replay />);
    expect(standsAt()).toBe("Replay · step 1 of 4");
    expect(screen.getByRole("button", { name: "Previous step" })).toBeDisabled();

    fireEvent.click(screen.getByRole("button", { name: "Next step" }));
    expect(standsAt()).toBe("Replay · step 2 of 4");
    fireEvent.change(slider(), { target: { value: "4" } });
    expect(standsAt()).toBe("Replay · step 4 of 4");
    expect(screen.getByRole("button", { name: "Next step" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Previous step" }));
    expect(standsAt()).toBe("Replay · step 3 of 4");
  });

  it("plays the steps one after another, and stops by itself at the last", () => {
    render(<Replay from={2} />);

    fireEvent.click(screen.getByRole("button", { name: "Play" }));
    expect(screen.getByRole("button", { name: "Pause" })).toBeVisible();
    act(() => {
      vi.advanceTimersByTime(1500);
    });
    expect(standsAt()).toBe("Replay · step 3 of 4");
    act(() => {
      vi.advanceTimersByTime(1500);
    });
    expect(standsAt()).toBe("Replay · step 4 of 4");
    expect(screen.getByRole("button", { name: "Play" })).toBeVisible();

    // Played from the end, it starts over.
    fireEvent.click(screen.getByRole("button", { name: "Play" }));
    expect(standsAt()).toBe("Replay · step 1 of 4");
  });

  it("pauses where it stands", () => {
    render(<Replay />);
    fireEvent.click(screen.getByRole("button", { name: "Play" }));
    act(() => {
      vi.advanceTimersByTime(1500);
    });

    fireEvent.click(screen.getByRole("button", { name: "Pause" }));
    act(() => {
      vi.advanceTimersByTime(6000);
    });
    expect(standsAt()).toBe("Replay · step 2 of 4");
  });

  it("gives the slider the keyboard, plays and pauses with the space bar, and ends with Escape", () => {
    render(<Replay />);
    expect(slider()).toHaveFocus();

    fireEvent.keyDown(slider(), { key: " " });
    expect(screen.getByRole("button", { name: "Pause" })).toBeVisible();
    fireEvent.keyDown(slider(), { key: " " });
    expect(screen.getByRole("button", { name: "Play" })).toBeVisible();

    fireEvent.keyDown(slider(), { key: "Escape" });
    expect(onExit).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole("button", { name: "Back to the chat" }));
    expect(onExit).toHaveBeenCalledTimes(2);
  });
});
