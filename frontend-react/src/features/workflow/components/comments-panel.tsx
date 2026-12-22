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

import { MessageSquareTextIcon } from "lucide-react";
import { FloatingPanel } from "@/components/floating/floating-panel";
import type { FloatingPanelState } from "@/components/floating/use-floating-panel";
import type { WorkflowDocument } from "@/lib/workflow/document";
import { newNodeId, type Note, type Point } from "@/lib/workflow/model";
import { CommentThread } from "./comment-thread";

export interface CommentsPanelProps {
  panel: FloatingPanelState;
  /** The note whose comments are shown. Without it, the first comment of a note at `draft` is written. */
  note?: Note;
  /** Where the note that is being written goes. */
  draft?: Point;
  document: WorkflowDocument;
  /** The signed-in user, who writes the comments here, and whose own comments are theirs to change. */
  user: { id: number; name: string };
  /** Whether the user may only read the comments. */
  readonly: boolean;
  onClose: () => void;
  /** The note that was being written is on the workflow, with its first comment, by its id. */
  onAdded: (noteId: string) => void;
  /** Why the note that was being written could not be put on the workflow. */
  onRefused: (problem: string) => void;
}

/**
 * The comments of a note on the canvas, in the panel on the right, or the first comment of a note that is being
 * written: the note is put on the workflow with it.
 */
export function CommentsPanel({
  panel,
  note,
  draft,
  document,
  user,
  readonly,
  onClose,
  onAdded,
  onRefused,
}: CommentsPanelProps) {
  /** A comment as this user makes it now. */
  const commentOf = (text: string) => ({
    content: text,
    creationTime: new Date().toISOString(),
    creatorName: user.name,
    creatorID: user.id,
  });

  function add(text: string) {
    if (note) return document.addComment(note.id, commentOf(text));
    if (!draft) return;
    const added = { id: newNodeId("note"), comments: [commentOf(text)], position: draft };
    const refused = document.add({ notes: [added] });
    if (refused !== undefined) return onRefused(refused);
    onAdded(added.id);
  }

  return (
    <FloatingPanel
      panel={panel}
      title={note ? "Comments" : "New comment"}
      label="Comments"
      icon={MessageSquareTextIcon}
      onClose={onClose}
      closeLabel="Close the comments">
      <CommentThread
        // Another note is another thread: nothing written for one may show in the next.
        key={note?.id ?? "draft"}
        comments={note?.comments ?? []}
        userId={user.id}
        canComment={!readonly}
        onAdd={add}
        onEdit={(comment, text) => note && document.editComment(note.id, comment, text)}
        onRemove={comment => note && document.removeComment(note.id, comment)}
        onClose={onClose}
      />
    </FloatingPanel>
  );
}
