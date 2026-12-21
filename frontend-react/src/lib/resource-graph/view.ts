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

/** A box on the canvas: where it starts, from the left and from the top, and how wide and how tall it is. */
export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** How the canvas shows the graph: how far it is moved from the canvas's top left corner, and how large it is drawn. */
export interface Viewport {
  x: number;
  y: number;
  zoom: number;
}

/**
 * How the canvas first shows a graph whose nodes take up `graph`, in `room`, the part of the canvas no panel covers:
 * the whole graph, in the middle, as large as it fits up to `largest`, however small that is down to `smallest`, the
 * least the canvas draws it at. A graph that does not fit even at that size is drawn at it from where it is read: its
 * left end, where it starts, and its top, where it is also too tall, for people to move the canvas to the rest. Each
 * way it fits, it is in the middle.
 */
export function firstViewport(graph: Box, room: Box, smallest: number, largest = 1): Viewport {
  const fitted = Math.min(room.width / graph.width, room.height / graph.height, largest);
  const zoom = Math.max(fitted, Math.min(smallest, largest));
  const place = (start: number, length: number, roomStart: number, roomLength: number) =>
    length * zoom <= roomLength
      ? roomStart + (roomLength - length * zoom) / 2 - start * zoom
      : roomStart - start * zoom;
  return {
    x: place(graph.x, graph.width, room.x, room.width),
    y: place(graph.y, graph.height, room.y, room.height),
    zoom,
  };
}
