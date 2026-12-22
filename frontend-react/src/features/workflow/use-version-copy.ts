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

import { useState } from "react";
import { formatTime } from "@/lib/format";
import type { WorkflowVersion } from "@/lib/workflow/versions";
import { createWorkflow } from "./api";

export interface VersionCopy {
  /** Whether a version is being copied now. */
  copying: boolean;
  /** What kept the last copy from being made. */
  problem: Error | undefined;
  /** Copies a version into a new workflow, named by the workflow's name and when the version was saved. */
  copy: (version: WorkflowVersion) => Promise<void>;
}

/** Copying a version of a workflow into a new workflow of the project the user works in, which is theirs to open then. */
export function useVersionCopy(
  workflowName: string,
  /** The project the user works in, which the copy goes into. */
  project: number | undefined,
  /** The copy was made: a new workflow, by its id. */
  onCopied: ((workflowId: number) => void) | undefined
): VersionCopy {
  const [copying, setCopying] = useState(false);
  const [problem, setProblem] = useState<Error>();
  async function copy(version: WorkflowVersion) {
    setCopying(true);
    setProblem(undefined);
    try {
      const name = `${workflowName} (${formatTime(version.savedAt)})`;
      onCopied?.(await createWorkflow(name, { content: version.content, project }));
    } catch (error) {
      setProblem(error instanceof Error ? error : new Error(String(error)));
    } finally {
      setCopying(false);
    }
  }
  return { copying, problem, copy };
}
