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

import { useCallback, useEffect, useRef, useState } from "react";

/** How near its end a list is still at its end, in pixels: a little, so that a rounded position is. */
const atEnd = 24;

/** What a list that follows its end gives the component that draws it. */
export interface FollowEnd {
  /** For the element that scrolls. */
  list: (element: HTMLElement | null) => void;
  /** For the element inside it that holds what the list shows, and grows with it. */
  content: (element: HTMLElement | null) => void;
  /** Whether the list has grown below what the reader sees, who scrolled up and is not shown its end. */
  behind: boolean;
  /** Goes to the end, and follows it again. */
  toEnd: () => void;
}

/**
 * Keeps a list that grows at its end, such as a chat, on its end while the reader is there. Whatever makes the list
 * longer, or gives it less room, brings its end back into view. Only the reader stops that, by scrolling up: the list
 * changing never does, whichever way the browser moves it to keep what is in view in place. Scrolling back to the
 * end, or `toEnd`, starts it again.
 */
export function useFollowEnd(): FollowEnd {
  const list = useRef<HTMLElement | null>(null);
  const following = useRef(true);
  /**
   * Where the list was scrolled to, and how long it was, when it was last looked at: a move up in a list that is as
   * long as it was is the reader's.
   */
  const top = useRef(0);
  const length = useRef(0);
  const [behind, setBehind] = useState(false);
  const [content, setContent] = useState<HTMLElement | null>(null);
  const [scrolling, setScrolling] = useState<HTMLElement | null>(null);

  const settle = useCallback(() => {
    const element = list.current;
    if (!element) return;
    if (following.current) element.scrollTop = element.scrollHeight;
    top.current = element.scrollTop;
    length.current = element.scrollHeight;
    setBehind(!following.current && element.scrollHeight - element.scrollTop - element.clientHeight > atEnd);
  }, []);

  const toEnd = useCallback(() => {
    following.current = true;
    settle();
  }, [settle]);

  useEffect(() => {
    if (!scrolling) return;
    list.current = scrolling;
    const scrolled = () => {
      // A list that is not as long as it was may have been moved by the browser, which keeps what is in view in
      // place as what is above it changes: that is not the reader's doing, and the list is settled as it stands.
      if (scrolling.scrollHeight !== length.current) return settle();
      const gap = scrolling.scrollHeight - scrolling.scrollTop - scrolling.clientHeight;
      // At its end the list is followed, however it got there. Away from it, a move up is the reader's word to stop.
      if (gap <= atEnd) following.current = true;
      else if (scrolling.scrollTop < top.current) following.current = false;
      top.current = scrolling.scrollTop;
      setBehind(!following.current && gap > atEnd);
    };
    scrolling.addEventListener("scroll", scrolled, { passive: true });
    // The list's own size changes too, as when the box under it grows: its end is kept in view all the same.
    const resized = new ResizeObserver(settle);
    resized.observe(scrolling);
    if (content) resized.observe(content);
    settle();
    return () => {
      scrolling.removeEventListener("scroll", scrolled);
      resized.disconnect();
      list.current = null;
    };
  }, [scrolling, content, settle]);

  return { list: setScrolling, content: setContent, behind, toEnd };
}
