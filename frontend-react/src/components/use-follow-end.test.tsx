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
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { useFollowEnd } from "./use-follow-end";

// jsdom lays nothing out, so the list's sizes are the test's: how long what it holds is, and how much of it shows.
// The test is also what tells the hook that a size changed, as the browser's ResizeObserver does after each layout.

const shows = 400;
let holds = 400;
let top = 0;
let resized: (() => void)[] = [];
const browserObserver = window.ResizeObserver;

function List() {
  const { list, content, behind, toEnd } = useFollowEnd();
  return (
    <>
      <div
        ref={list}
        data-testid="list">
        <div ref={content} />
      </div>
      {behind && <button onClick={toEnd}>Latest</button>}
    </>
  );
}

/** The list with a browser's geometry: it cannot be scrolled past its end, nor before its start. */
function listed() {
  render(<List />);
  const list = screen.getByTestId("list");
  Object.defineProperties(list, {
    scrollHeight: { get: () => holds },
    clientHeight: { get: () => shows },
    scrollTop: {
      get: () => top,
      set: (to: number) => {
        top = Math.min(Math.max(to, 0), holds - shows);
      },
    },
  });
  return list;
}

/** What the list holds becomes so long, and the browser says so. */
function grow(to: number) {
  holds = to;
  top = Math.min(top, holds - shows);
  act(() => resized.forEach(tell => tell()));
}

/** The reader, or the browser, scrolls the list to a place. */
function scroll(list: HTMLElement, to: number) {
  list.scrollTop = to;
  fireEvent.scroll(list);
}

describe("useFollowEnd", () => {
  beforeEach(() => {
    holds = 400;
    top = 0;
    resized = [];
    window.ResizeObserver = class {
      private readonly tell: () => void;
      constructor(callback: ResizeObserverCallback) {
        this.tell = () => callback([], this);
      }
      observe() {
        if (!resized.includes(this.tell)) resized.push(this.tell);
      }
      unobserve() {}
      disconnect() {
        resized = resized.filter(tell => tell !== this.tell);
      }
    };
  });
  afterEach(() => {
    window.ResizeObserver = browserObserver;
  });

  it("stays on the end of a list that grows", () => {
    listed();

    grow(900);
    expect(top).toBe(500);
    grow(2400);
    expect(top).toBe(2000);
    expect(screen.queryByRole("button", { name: "Latest" })).not.toBeInTheDocument();
  });

  it("leaves the reader where they scrolled up to, says the list went on, and takes them back to its end", () => {
    const list = listed();
    grow(1400);

    scroll(list, 600);
    grow(2000);
    expect(top).toBe(600);

    fireEvent.click(screen.getByRole("button", { name: "Latest" }));
    expect(top).toBe(1600);
    expect(screen.queryByRole("button", { name: "Latest" })).not.toBeInTheDocument();
    // From then on the end is followed again.
    grow(2600);
    expect(top).toBe(2200);
  });

  it("follows again once the reader scrolls back to the end, give or take a little", () => {
    const list = listed();
    grow(1400);
    scroll(list, 300);
    expect(screen.getByRole("button", { name: "Latest" })).toBeVisible();

    scroll(list, 990);
    expect(screen.queryByRole("button", { name: "Latest" })).not.toBeInTheDocument();
    grow(1800);
    expect(top).toBe(1400);
  });

  it("is not stopped by the browser moving a list that changed its length, only by the reader", () => {
    const list = listed();
    grow(1400);

    // What is above the view folds while more comes below it: the browser moves the list up to keep the view in
    // place, and says it scrolled before it says the list changed.
    holds = 1900;
    scroll(list, 700);
    expect(top).toBe(1500);
    expect(screen.queryByRole("button", { name: "Latest" })).not.toBeInTheDocument();
  });

  it("goes on leaving the reader alone while they scroll down without reaching the end", () => {
    const list = listed();
    grow(1400);
    scroll(list, 300);

    scroll(list, 500);
    grow(2000);
    expect(top).toBe(500);
    expect(screen.getByRole("button", { name: "Latest" })).toBeVisible();
  });

  it("stays on the end of a list that is given less room", () => {
    listed();
    grow(1400);

    // The box under the list grows: the same list, with less of it showing. The test's list always shows 400, so the
    // room it lost is told as what it holds growing past its end by that much.
    grow(1460);
    expect(top).toBe(1060);
  });
});
