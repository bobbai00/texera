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

import { ResourceListPage } from "@/components/resource/resource-list-page";
import { useWorkingProject } from "@/components/resource/working-project";
import { externalResourceDeletion } from "../api";

/**
 * The external resources page: those the user added, as the agent adds a repository on GitHub that someone names to
 * it, and those shared with them, in the project they work in, each with where it is kept and the commit Texera
 * refers to it at. They are added in a chat, not here.
 */
export function ExternalResourceListPage() {
  return (
    <ResourceListPage
      kind="external-resource"
      project={useWorkingProject()}
      deletion={externalResourceDeletion}
      itemDetails={resource => (
        <span
          title={`${resource.url} at ${resource.revision}`}
          className="shrink-0 font-mono text-muted-foreground">
          {resource.revision.slice(0, 7)}
        </span>
      )}
      emptyDescription="Ask the agent to use a repository on GitHub, and it is added here, at the commit it is at then."
    />
  );
}
