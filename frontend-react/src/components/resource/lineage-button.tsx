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

import { GitForkIcon } from "lucide-react";
import { PageLink } from "@/components/layout/page-link";
import { Button } from "@/components/ui/button";
import { type LineageKind, resourceKinds } from "./kinds";

/**
 * The button on a resource's page that opens its lineage: what it came from and what came of it, version by version.
 * Everyone who may open the resource may open its lineage.
 */
export function LineageButton({ kind, id }: { kind: LineageKind; id: number }) {
  return (
    <Button
      variant="outline"
      asChild>
      <PageLink page={resourceKinds[kind].lineagePage(id)}>
        <GitForkIcon />
        Lineage
      </PageLink>
    </Button>
  );
}
