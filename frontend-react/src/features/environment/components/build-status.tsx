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

import { cn } from "cn";
import type { EnvironmentBuildStatus } from "@/components/resource/api";
import { Badge } from "@/components/ui/badge";

/** How each status of a build reads, and its color. */
const statuses: Record<EnvironmentBuildStatus, { label: string; className: string }> = {
  PENDING: { label: "Waiting", className: "border-warning/40 text-warning" },
  BUILDING: { label: "Building", className: "border-warning/40 text-warning" },
  READY: { label: "Ready", className: "border-success/40 text-success" },
  FAILED: { label: "Failed", className: "border-destructive/40 text-destructive" },
};

/** How far a build has come: waiting for a builder, or for the build it stacks on; being built; ready; or failed. */
export function BuildStatusBadge({ status }: { status: EnvironmentBuildStatus }) {
  const { label, className } = statuses[status];
  return (
    <Badge
      variant="outline"
      className={cn(className)}>
      {label}
    </Badge>
  );
}
