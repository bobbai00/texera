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
import { PageHeader } from "@/components/layout/page";
import { formatDate } from "@/lib/format";
import type { Resource } from "@/lib/resource";
import { resourceKinds } from "./kinds";
import { AccessBadge, VisibilityBadge } from "./resource-badges";
import { ResourceOrigin } from "./resource-origin";

export interface ResourcePageHeaderProps {
  resource: Resource;
  /** The page's buttons, such as the resource's actions. */
  actions?: ReactNode;
}

/**
 * The top of a resource's own page, the same for every kind: the list it belongs to, its name and description,
 * whether it is public, what the signed-in user may do with it, its owner, when it was made, and the chat it was made
 * in, if it was made in one.
 */
export function ResourcePageHeader({ resource, actions }: ResourcePageHeaderProps) {
  const kind = resourceKinds[resource.kind];
  return (
    <PageHeader
      parents={[{ label: kind.plural, page: kind.listPage }]}
      title={resource.name}
      badges={
        <>
          <VisibilityBadge resource={resource} />
          <AccessBadge resource={resource} />
        </>
      }
      description={resource.description}
      meta={
        <>
          Owner: {resource.owner} · Created {formatDate(resource.createdAt)}
          {(resource.createdIn ?? resource.sharedThrough) && " · "}
          <ResourceOrigin resource={resource} />
        </>
      }
      actions={actions}
    />
  );
}
