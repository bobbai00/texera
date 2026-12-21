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

import type { ReactNode } from "react";

export interface EditorNoticeProps {
  /** "alert" for what went wrong, and "status" for what is so. */
  role: "alert" | "status";
  children: ReactNode;
  /** The buttons that answer it. */
  actions?: ReactNode;
}

/** A line under the workflow editor's toolbar that tells the user something about the workflow, with what answers it. */
export function EditorNotice({ role, children, actions }: EditorNoticeProps) {
  return (
    <div
      role={role}
      className="flex items-center gap-3 border-b bg-muted px-3 py-2 text-sm">
      <p className="min-w-0 flex-1">{children}</p>
      {actions}
    </div>
  );
}
