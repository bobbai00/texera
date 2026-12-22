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

// The keys of a workflow's canvas and of the editor around it, which the features that draw and edit a workflow, and
// what hangs under a node of the canvas, each ask the same way.

/** What is typed in: a field, a list to choose from, or text that can be edited, as code is. */
const fields = "input, textarea, select, [contenteditable]";

/**
 * Whether what is pressed, copied, cut or pasted at `target` is meant for a field being typed in, rather than for
 * what is selected on the canvas or for the editor: there, Backspace deletes a character, Ctrl+A selects the field's
 * text and Ctrl+Z undoes what was typed.
 */
export const typing = (target: EventTarget | null) => target instanceof Element && target.closest(fields) !== null;

/** Whether a key undoes or redoes: ⌘Z and ⇧⌘Z on a Mac, Ctrl+Z and Shift+Ctrl+Z elsewhere. */
export const undoing = ({ key, metaKey, ctrlKey }: { key: string; metaKey: boolean; ctrlKey: boolean }) =>
  (metaKey || ctrlKey) && key.toLowerCase() === "z";
