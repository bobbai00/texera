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

import { useCallback, useState } from "react";
import type { Collaborator } from "@/lib/workflow/presence";

export interface Following {
  /** Whom this user follows, while they are in the room: the canvas selects what they select. */
  followed: Collaborator | undefined;
  /** Starts following someone, by their id in the room, or stops. */
  follow: (clientId: number | undefined) => void;
  /** Follows no one from here on: not whom this user chose to follow, and not their agent while it stays. */
  goOwnWay: () => void;
}

/**
 * Whom this user follows in the workflow's room: the person or the agent they chose, or else an agent that works for
 * them, once it wrote something, so that the canvas shows each operation as it adds it. When they go their own way
 * meanwhile, their agent leads them again only once it comes anew.
 */
export function useFollowing(
  collaborators: Collaborator[],
  /** What this user is called in the room, once they are in it. */
  me: string | undefined
): Following {
  /** The one this user chose to follow. */
  const [followedId, setFollowedId] = useState<number>();
  /** An agent of this user's, while it is in the room. One that only read the workflow has nothing to show. */
  const guide = collaborators.find(
    ({ worksFor, selection }) => worksFor !== undefined && worksFor === me && selection.length > 0
  );
  /** Whether this user went their own way while their agent was here: they are led again once it comes anew. */
  const [ownWay, setOwnWay] = useState(false);
  if (!guide && ownWay) setOwnWay(false);
  const followed = collaborators.find(each => each.clientId === followedId) ?? (ownWay ? undefined : guide);
  const guided = guide !== undefined;
  const goOwnWay = useCallback(() => {
    setFollowedId(undefined);
    if (guided) setOwnWay(true);
  }, [guided]);
  return { followed, follow: setFollowedId, goOwnWay };
}
