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
  /** The person this user follows, while they are in the room: the canvas selects what they select. */
  followed: Collaborator | undefined;
  /** Starts following someone, by their id in the room, or stops. */
  follow: (clientId: number | undefined) => void;
  /** Follows no one from here on: not whom this user chose to follow, and not the guide while they stay. */
  goOwnWay: () => void;
}

/**
 * Whom this user follows in the workflow's room: the person they chose, or else the guide the page names, as the agent,
 * whenever the guide is there, until this user goes their own way. Then the guide leads them again only once the guide
 * comes anew.
 */
export function useFollowing(
  collaborators: Collaborator[],
  /** Someone to follow whenever they are in the room, by their name, without being asked to. */
  guide: string | undefined
): Following {
  /** The person this user chose to follow. */
  const [followedId, setFollowedId] = useState<number>();
  /** The one the page says to follow, while they are in the room. */
  const guiding = guide === undefined ? undefined : collaborators.find(each => each.name === guide);
  /** Whether this user went their own way while the guide was here: they are led again once the guide comes anew. */
  const [ownWay, setOwnWay] = useState(false);
  if (!guiding && ownWay) setOwnWay(false);
  const followed = collaborators.find(each => each.clientId === followedId) ?? (ownWay ? undefined : guiding);
  const guided = guiding !== undefined;
  const goOwnWay = useCallback(() => {
    setFollowedId(undefined);
    if (guided) setOwnWay(true);
  }, [guided]);
  return { followed, follow: setFollowedId, goOwnWay };
}
