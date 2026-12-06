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

import { LayoutGridIcon, ListIcon, type LucideIcon } from "lucide-react";
import type { ComponentType } from "react";
import { ResourceCards } from "./resource-cards";
import type { ResourceLayoutProps } from "./resource-item";
import { ResourceRows } from "./resource-rows";

/** What the app needs to know about a view of a list: how the switch names and draws it, and what lays a list out in it. */
export interface ResourceViewInfo {
  label: string;
  icon: LucideIcon;
  Layout: ComponentType<ResourceLayoutProps>;
}

/**
 * Every view a list of resources can be in, in the order the switch offers them. This is the one place that says
 * what views there are: another, such as a table with columns, is its layout and a line here.
 */
export const resourceViews = {
  list: { label: "List", icon: ListIcon, Layout: ResourceRows },
  cards: { label: "Cards", icon: LayoutGridIcon, Layout: ResourceCards },
} satisfies Record<string, ResourceViewInfo>;

export type ResourceView = keyof typeof resourceViews;

/** The view a list is in until the user chooses one. */
export const defaultResourceView: ResourceView = "list";

/** Whether something names a view, such as what a browser kept from a version of the app with other views. */
export function isResourceView(value: unknown): value is ResourceView {
  return typeof value === "string" && Object.hasOwn(resourceViews, value);
}
