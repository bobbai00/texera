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

import { useSuspenseQuery } from "@tanstack/react-query";
import type { SidebarProps } from "@/components/layout/sidebar";
import { isOn, publicSettingsQuery } from "@/components/settings/api";
import { ChatList } from "@/features/agent/components/chat-list";
import { ProjectPicker } from "@/features/project/components/project-picker";
import { isActive } from "@/lib/session";
import { navigationFor } from "./navigation";
import { useSession } from "./use-session";

/**
 * The main navigation of the page being shown, for whoever is signed in, with their chats under "New chat", and the
 * project they work in at its top, for a user whose own work it lists. The route loads the public settings first,
 * which say what areas the navigation has, and, for a signed-in user, the project they work in.
 */
export function useMainNavigation(): Pick<SidebarProps, "navigation" | "projectPicker"> {
  const session = useSession();
  const { data: settings } = useSuspenseQuery(publicSettingsQuery());
  const working = session !== null && isActive(session) && isOn(settings, "your_work_enabled");
  return {
    navigation: navigationFor(session, settings, <ChatList />),
    ...(working && { projectPicker: (compact: boolean) => <ProjectPicker compact={compact} /> }),
  };
}
