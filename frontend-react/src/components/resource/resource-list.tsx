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
import type { Resource } from "@/lib/resource";
import { resourcePage } from "./kinds";
import { VisibilityBadge } from "./resource-badges";
import { type ResourceView, resourceViews } from "./resource-views";

export interface ResourceListProps<T extends Resource> {
  /** What the list holds, for assistive technology, such as "Datasets". */
  label: string;
  /** In the order to show them. They may be of different kinds. */
  resources: T[];
  /** The view the user has their lists in (use-resource-view.ts), which the switch above the list changes. */
  view: ResourceView;
  /** The buttons of each resource, such as its menu. */
  itemActions?: (resource: T) => ReactNode;
  /** What else each says about its resource, beside its name, such as where a computing unit stands. */
  itemDetails?: (resource: T) => ReactNode;
  /** The list holds public resources only, as a guest's does, so none says that it is public. */
  publicOnly?: boolean;
  /**
   * The list holds everyone's resources, as an administrator's does, so each names its owner, and none says that it
   * is the user's or shared with them.
   */
  everyones?: boolean;
}

/**
 * Resources of any kind, in one of the views a list has (resource-views.ts): what each is, whether it is public or
 * private, whose it is, when it was made and last changed, and what its files take. Each name opens the resource's
 * page. One of the user's own says "Yours"; one of someone else's says who shared it, and the chat or the project it
 * reached the user through, with the way to it; a list of everyone's names each owner alone. What is said of a resource is settled here, once for every view, which lays
 * it out to fit the space the list is given, not the screen.
 */
export function ResourceList<T extends Resource>({
  label,
  resources,
  view,
  itemActions,
  itemDetails,
  publicOnly = false,
  everyones = false,
}: ResourceListProps<T>) {
  // A list of one kind says the kind once, in its name; an item says it only among items of other kinds.
  const showKind = new Set(resources.map(resource => resource.kind)).size > 1;
  const { Layout } = resourceViews[view];
  return (
    <Layout
      label={label}
      hasActions={itemActions !== undefined}
      items={resources.map(resource => ({
        key: `${resource.kind}/${resource.id}`,
        resource,
        showKind,
        showSharing: !everyones,
        page: resourcePage(resource),
        details: (
          <>
            {!publicOnly && <VisibilityBadge resource={resource} />} {itemDetails?.(resource)}
          </>
        ),
        actions: itemActions?.(resource),
      }))}
    />
  );
}
