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

import { useQuery } from "@tanstack/react-query";
import { CopyIcon, HeartIcon } from "lucide-react";
import type { ResourceKind } from "@/lib/resource";
import { receptionQuery } from "./reception";

export interface ResourceReceptionProps {
  kind: ResourceKind;
  id: number;
  /** The ids of every public resource of the kind shown with it: one request answers for them all. */
  shown: number[];
}

/** How many people like a public resource, and how many copied it: each once someone has. */
export function ResourceReception({ kind, id, shown }: ResourceReceptionProps) {
  const { data: reception } = useQuery(receptionQuery(kind, shown));
  const { likes = 0, clones = 0 } = reception?.[id] ?? {};
  if (likes === 0 && clones === 0) return null;
  return (
    <span className="flex shrink-0 items-center gap-3 text-muted-foreground">
      {likes > 0 && (
        <span className="flex items-center gap-1">
          <HeartIcon
            aria-hidden
            className="size-4"
          />
          {likes}
          <span className="sr-only"> likes</span>
        </span>
      )}{" "}
      {clones > 0 && (
        <span className="flex items-center gap-1">
          <CopyIcon
            aria-hidden
            className="size-4"
          />
          {clones}
          <span className="sr-only"> copies</span>
        </span>
      )}
    </span>
  );
}
