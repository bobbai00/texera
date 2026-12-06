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
  ResourceDescription,
  type ResourceLayoutProps,
  ResourceName,
  ResourceOwner,
  ResourceSharedThrough,
} from "./resource-item";

/**
 * A list of resources as cards, side by side: more of each one's description, and room for what else the list says
 * of it under its name. In a narrow place, such as a chat message, the cards stand in one column.
 */
export function ResourceCards({ label, items }: ResourceLayoutProps) {
  return (
    <div className="@container">
      <ul
        aria-label={label}
        className="grid gap-3 @xl:grid-cols-2 @4xl:grid-cols-3">
        {items.map(item => (
          <li
            key={item.key}
            className="flex min-w-0 flex-col gap-2 rounded-xl bg-card p-4 text-card-foreground ring-1 ring-foreground/10">
            <div className="flex items-start gap-2">
              <div className="flex min-w-0 flex-1 items-center gap-2">
                <ResourceName item={item} />
              </div>{" "}
              {item.actions && <div className="-my-1 shrink-0">{item.actions}</div>}
            </div>{" "}
            <div className="hidden flex-wrap items-center gap-2 has-[*]:flex">{item.details}</div>{" "}
            <ResourceDescription
              resource={item.resource}
              className="line-clamp-2"
            />{" "}
            <ResourceSharedThrough resource={item.resource} />{" "}
            {/* The owners stand at the foot of the cards, level across a row of them. */}
            <div className="mt-auto pt-2">
              <ResourceOwner resource={item.resource} />
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
