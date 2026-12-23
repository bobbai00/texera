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

import { UserAvatar } from "@/components/user-avatar";
import { type Collaborator, collaboratorName } from "@/lib/workflow/presence";
import { presenceClassNames } from "./presence";

/** Someone else in the workflow's room, as their avatar in their color, the color of their cursor. */
export function CollaboratorAvatar({ collaborator }: { collaborator: Collaborator }) {
  return (
    <span
      title={collaboratorName(collaborator)}
      className="flex">
      <UserAvatar
        name={collaborator.name}
        className={presenceClassNames(collaborator).label}
      />
      <span className="sr-only">{collaboratorName(collaborator)}</span>
    </span>
  );
}
