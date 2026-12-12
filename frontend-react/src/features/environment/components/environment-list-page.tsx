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

import type { Environment } from "@/components/resource/api";
import { ResourceListPage } from "@/components/resource/resource-list-page";
import { useWorkingProject } from "@/components/resource/working-project";
import { environmentDeletion, versionStatus } from "../api";
import { BuildStatusBadge } from "./build-status";
import { NewEnvironmentDialog } from "./environment-dialogs";

/**
 * The environments page: the Python environments the user may use, in the project they work in or in all: the ones
 * that come with Texera, their own and those shared with them, each with its newest version and how far that
 * version's builds have come.
 */
export function EnvironmentListPage() {
  return (
    <ResourceListPage
      kind="environment"
      project={useWorkingProject()}
      description="The Python that operators run with. Each adds packages to the one it is based on, down to Default, which brings Python."
      actions={<NewEnvironmentDialog />}
      deletion={environmentDeletion}
      itemDetails={environment => <NewestVersion environment={environment} />}
      emptyDescription="Make one to add the packages a UDF needs to Default, or to an environment that comes with Texera."
    />
  );
}

/** An environment's newest version, by its number, and how far its builds for this Texera's Python runtime have come. */
function NewestVersion({ environment: { latest } }: { environment: Environment }) {
  const status = versionStatus(latest);
  return (
    <>
      <span className="shrink-0 text-muted-foreground">Version {latest.number}</span>
      {status && <BuildStatusBadge status={status} />}
    </>
  );
}
