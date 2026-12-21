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

// A workflow's versions. The backend keeps, for each save that changed what the workflow reads or makes, the whole
// workflow as that save saved it (WorkflowVersionResource.scala): a save that only moved nodes makes no version.

import { parseContent, type WorkflowContent } from "./model";

/** A version as the backend lists it (VersionEntry). Its content is the workflow as it was saved, as JSON in a string. */
export interface VersionRecord {
  vId: number;
  /** Its number in the workflow, whose versions are numbered from 1 in the order they were saved. */
  vNo: number;
  /** In epoch milliseconds. */
  creationTime: number;
  content: string;
}

/** What one save of a workflow saved, and when. */
export interface WorkflowVersion {
  id: number;
  /** Its number in the workflow, whose versions are numbered from 1 in the order they were saved. */
  number: number;
  /** In epoch milliseconds. */
  savedAt: number;
  content: WorkflowContent;
}

export interface WorkflowHistory {
  /** Newest first: the first is the workflow as it was saved last. */
  versions: WorkflowVersion[];
}

/** Saves close together that are read as one stretch of work. */
export interface WorkStretch {
  /** Newest first. */
  versions: WorkflowVersion[];
  /** The version just before the stretch, which its changes lead from. None for the first stretch. */
  before?: WorkflowVersion;
}

/** Every version of a workflow, newest first, from the backend's versions. */
export function historyOf(records: VersionRecord[]): WorkflowHistory {
  return {
    versions: records
      .toSorted((a, b) => b.vId - a.vId)
      .map(record => ({
        id: record.vId,
        number: record.vNo,
        savedAt: record.creationTime,
        content: parseContent(record.content),
      })),
  };
}

/** Versions, newest first, in stretches: each saved within `gapMs` of the one before it is in the same stretch. */
export function stretchesOf(versions: WorkflowVersion[], gapMs: number): WorkStretch[] {
  const stretches: WorkStretch[] = [];
  for (const version of versions) {
    const current = stretches.at(-1);
    const newer = current?.versions.at(-1);
    if (current && newer && newer.savedAt - version.savedAt <= gapMs) current.versions.push(version);
    else {
      if (current) current.before = version;
      stretches.push({ versions: [version] });
    }
  }
  return stretches;
}
