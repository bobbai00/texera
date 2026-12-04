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

import {
  GaugeIcon,
  MessageSquarePlusIcon,
  ImagesIcon,
  MailIcon,
  PackageIcon,
  PlayIcon,
  ServerIcon,
  SettingsIcon,
  UsersIcon,
} from "lucide-react";
import { linkOptions } from "@tanstack/react-router";
import type { ReactNode } from "react";
import type { NavigationGroup } from "@/components/layout/sidebar";
import { resourceKinds } from "@/components/resource/kinds";
import { isOn, type Settings } from "@/components/settings/api";
import { isActive, type Session } from "@/lib/session";

/**
 * The main navigation for a user, as the Angular app's sidebar has it: the hub, their work, under it their chats with
 * the agent, and for an administrator the administration pages. An area the administrator switched off in the settings
 * is not in it. The pages that have not moved to React yet are named by their path in the Angular app
 * (app-routing.constant.ts).
 *
 * @param recentChats the user's recent chats, as items of a list, from the feature that has them: they stand under
 *   "New chat"
 */
export function navigationFor(
  session: Pick<Session, "role"> | null,
  settings: Settings,
  recentChats?: ReactNode
): NavigationGroup[] {
  const kinds = resourceKinds;
  const yourWork: NavigationGroup = {
    label: "Your work",
    items: [
      {
        label: kinds.workflow.plural,
        icon: kinds.workflow.icon,
        page: kinds.workflow.listPage,
        switch: "workflows_enabled",
      },
      {
        label: kinds.dataset.plural,
        icon: kinds.dataset.icon,
        page: kinds.dataset.listPage,
        switch: "datasets_enabled",
      },
      { label: kinds.model.plural, icon: kinds.model.icon, page: kinds.model.listPage, switch: "models_enabled" },
      {
        label: kinds["external-resource"].plural,
        icon: kinds["external-resource"].icon,
        page: kinds["external-resource"].listPage,
      },
      {
        label: kinds["computing-unit"].plural,
        icon: kinds["computing-unit"].icon,
        page: kinds["computing-unit"].listPage,
        switch: "compute_enabled",
      },
      { label: kinds.project.plural, icon: kinds.project.icon, page: kinds.project.listPage },
      { label: "Environments", icon: PackageIcon, page: linkOptions({ to: "/environments" }) },
      { label: "Quota", icon: GaugeIcon, page: linkOptions({ to: "/quota" }), switch: "quota_enabled" },
    ]
      .filter(item => item.switch === undefined || isOn(settings, item.switch))
      .map(({ label, icon, page }) => ({ label, icon, page })),
  };
  const chats: NavigationGroup = {
    label: kinds.conversation.plural,
    items: [
      // Where the app opens: a chat with the agent that the first message starts. Only that page with no chat open
      // is it, not a chat that is open there, nor every page under "/".
      {
        label: "New chat",
        icon: MessageSquarePlusIcon,
        page: linkOptions({ to: "/", activeOptions: { exact: true } }),
        rail: true,
      },
    ],
    more: recentChats,
  };
  const admin: NavigationGroup = {
    label: "Admin",
    items: [
      { label: "Users", icon: UsersIcon, page: linkOptions({ to: "/admin/users" }) },
      { label: "Executions", icon: PlayIcon, page: linkOptions({ to: "/admin/executions" }) },
      { label: "Computing units", icon: ServerIcon, page: linkOptions({ to: "/admin/computing-units" }) },
      { label: "Gmail", icon: MailIcon, page: { angularPath: "/admin/gmail" } },
      { label: "Settings", icon: SettingsIcon, page: linkOptions({ to: "/admin/settings" }) },
      { label: "CU images", icon: ImagesIcon, page: { angularPath: "/admin/cu-image" } },
    ],
  };
  const hub: NavigationGroup = {
    label: "Hub",
    items: [
      { label: "Public workflows", kind: "workflow" as const, switch: "workflow_enabled" },
      { label: "Public datasets", kind: "dataset" as const, switch: "dataset_enabled" },
      { label: "Public models", kind: "model" as const, switch: "model_enabled" },
    ]
      .filter(item => isOn(settings, item.switch))
      .map(({ label, kind }) => ({
        label,
        icon: kinds[kind].icon,
        page: linkOptions({ to: "/hub", search: { kind } }),
      })),
  };
  const signedInToWork = session !== null && isOn(settings, "your_work_enabled");
  const groups = [
    // Someone who is not signed in has only the hub. Anyone else has their own work under it, and then their chats,
    // once their account is one that may use Texera: the catalog lists nothing for any other.
    ...(isOn(settings, "hub_enabled") ? [hub] : []),
    ...(signedInToWork ? [yourWork] : []),
    ...(signedInToWork && isActive(session) ? [chats] : []),
  ];
  return session?.role === "ADMIN" ? [...groups, admin] : groups;
}
