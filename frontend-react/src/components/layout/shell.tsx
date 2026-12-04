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
import { Sidebar, type SidebarProps } from "./sidebar";

export interface ShellProps extends SidebarProps {
  children: ReactNode;
}

/** A page with the navigation to its left, which scrolls with the window while the navigation stays in place. */
export function Shell({ user, navigation, projectPicker, children }: ShellProps) {
  return (
    <div className="flex min-h-svh flex-col md:flex-row">
      <Sidebar
        user={user}
        navigation={navigation}
        projectPicker={projectPicker}
      />
      <main className="min-w-0 flex-1 p-6">{children}</main>
    </div>
  );
}

/** A page that takes the whole window beside the navigation, as a workflow's editor does, and scrolls inside itself. */
export function FullPageShell({ user, navigation, projectPicker, children }: ShellProps) {
  return (
    <div className="flex h-svh flex-col md:flex-row">
      <Sidebar
        user={user}
        navigation={navigation}
        projectPicker={projectPicker}
      />
      <main className="flex min-h-0 min-w-0 flex-1 flex-col">{children}</main>
    </div>
  );
}
