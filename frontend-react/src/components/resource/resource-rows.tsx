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

import { Card } from "@/components/ui/card";
import {
  ResourceDescription,
  type ResourceLayoutProps,
  ResourceName,
  ResourceOwner,
  ResourceSharedThrough,
} from "./resource-item";

/**
 * A list of resources as rows, one under another: the most of them on a screen. In a narrow place, such as a chat
 * message, a row's owner and date move under its name.
 */
export function ResourceRows({ label, items, hasActions }: ResourceLayoutProps) {
  return (
    <Card className="gap-0 py-0">
      <ul
        aria-label={label}
        className="@container divide-y">
        {items.map(item => (
          <li
            key={item.key}
            className="flex items-center gap-3 px-4 py-3">
            <div className="grid min-w-0 flex-1 gap-x-6 gap-y-1 @2xl:grid-cols-[minmax(0,1fr)_auto] @2xl:items-center">
              <div className="min-w-0 space-y-0.5">
                <div className="flex min-w-0 items-center gap-2">
                  <ResourceName item={item} /> {item.details}
                </div>{" "}
                <ResourceDescription
                  resource={item.resource}
                  className="truncate"
                />{" "}
                <ResourceSharedThrough resource={item.resource} />
              </div>{" "}
              <ResourceOwner resource={item.resource} />
            </div>{" "}
            {/* A row without buttons keeps their place, so the owners and dates line up down the list. */}
            {hasActions && <div className="flex min-w-8 shrink-0 justify-end">{item.actions}</div>}
          </li>
        ))}
      </ul>
    </Card>
  );
}
