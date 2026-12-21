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
  PlayIcon,
  ServerIcon,
  SettingsIcon,
  UsersIcon,
} from "lucide-react";
import { linkOptions } from "@tanstack/react-router";
import type { ReactNode } from "react";
import type { NavigationGroup } from "@/components/layout/sidebar";
import type { SearchableKind } from "@/components/resource/api";
import { resourceKinds, unlistedKinds } from "@/components/resource/kinds";
import { isOn, type Settings } from "@/components/settings/api";
import { readerOf, type SignedInUser } from "@/lib/sign-in";

/**
 * The switch of the settings for each kind that can be public: whether guests are shown the kind's public ones. The
 * settings count these among their Hub switches, after the Angular app's hub, which they switch too.
 */
const publicSwitches = {
  workflow: "workflow_enabled",
  dataset: "dataset_enabled",
  model: "model_enabled",
} as const satisfies Record<SearchableKind, string>;

/** Whether the page of a kind lists the kind's public ones to a guest: as the settings of the deployment say. */
export function listsPublic(settings: Settings, kind: SearchableKind): boolean {
  return isOn(settings, "hub_enabled") && isOn(settings, publicSwitches[kind]);
}

/** Whether the signed-in user has work of their own here: an account that may use Texera, where the deployment has that area. */
export function worksHere(signedIn: Pick<SignedInUser, "role"> | null, settings: Settings): boolean {
  return readerOf(signedIn) === "user" && isOn(settings, "your_work_enabled");
}

/**
 * The main navigation for whoever reads the page. A user has their work, under it their chats with the agent, and,
 * as an administrator, the administration pages. A guest, and a user on a deployment without the work area, has the
 * pages of the kinds whose public ones the deployment lists to guests. An area the administrator switched off in the
 * settings is not in it. The pages that have not moved to React yet are named by their path in the Angular app
 * (app-routing.constant.ts).
 *
 * @param recentChats the user's recent chats, as items of a list, from the feature that has them: they stand under
 *   "New chat"
 */
export function navigationFor(
  signedIn: Pick<SignedInUser, "role"> | null,
  settings: Settings,
  recentChats?: ReactNode
): NavigationGroup[] {
  const kinds = resourceKinds;
  const yourWork: NavigationGroup = {
    label: "Your work",
    items: [
      // Where people and agents work together, on what the kinds below hold: first, as the place work starts from.
      { label: kinds.session.plural, icon: kinds.session.icon, page: kinds.session.listPage },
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
        kind: "external-resource" as const,
      },
      {
        label: kinds["computing-unit"].plural,
        icon: kinds["computing-unit"].icon,
        page: kinds["computing-unit"].listPage,
        switch: "compute_enabled",
      },
      { label: kinds.project.plural, icon: kinds.project.icon, page: kinds.project.listPage },
      { label: kinds.environment.plural, icon: kinds.environment.icon, page: kinds.environment.listPage },
      { label: "Quota", icon: GaugeIcon, page: linkOptions({ to: "/quota" }), switch: "quota_enabled" },
    ]
      // A kind the app does not list among a user's work for now has no place here either (kinds.tsx).
      .filter(item => item.kind === undefined || !unlistedKinds.has(item.kind))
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
  // The same pages a user has for these kinds, which list a guest the public ones.
  const publicPages: NavigationGroup = {
    label: "Public",
    items: (Object.keys(publicSwitches) as SearchableKind[])
      .filter(kind => listsPublic(settings, kind))
      .map(kind => ({ label: kinds[kind].plural, icon: kinds[kind].icon, page: kinds[kind].listPage })),
  };
  const groups = worksHere(signedIn, settings) ? [yourWork, chats] : publicPages.items.length > 0 ? [publicPages] : [];
  return signedIn?.role === "ADMIN" ? [...groups, admin] : groups;
}
