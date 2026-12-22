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
import { useEffect } from "react";
import { FolderOpenIcon } from "lucide-react";
import { EmptyState } from "@/components/feedback/empty-state";
import { ErrorAlert } from "@/components/feedback/error-alert";
import { FileTree } from "@/components/files/file-tree";
import { filesInOrder, pathFrom } from "@/components/files/files";
import { versionListQuery } from "@/components/resource/api";
import { fileTreeQuery } from "@/components/resource/version-files";
import { versionNodeQuery } from "@/components/resource/version-node";
import { Skeleton } from "@/components/ui/skeleton";
import type { VersionNode } from "@/lib/workflow/model";

export interface VersionFilesProps {
  /** The version on the workflow, by its ids. */
  version: Pick<VersionNode, "rid" | "vno">;
  /**
   * The file chosen, by its path within the version, as a read names it: "biscoe.csv", or "2024/biscoe.csv". Until one
   * is, the first file is chosen once the files are read.
   */
  chosen?: string;
  onChoose: (file: string) => void;
}

/**
 * The files of a version on a workflow, to choose the one that an operation reads. The catalog says which kind of
 * resource the ids name, and the version is found by its number among the resource's versions, as a rename of either
 * leaves its ids as they are.
 */
export function VersionFiles({ version, chosen, onChoose }: VersionFilesProps) {
  const named = useQuery(versionNodeQuery(version, "user"));
  const kind = named.data?.kind ?? "dataset";
  const resource = { kind, id: version.rid };
  const versions = useQuery({ ...versionListQuery(resource), enabled: named.data !== undefined });
  const versionId = versions.data?.find(each => each.vno === version.vno)?.id;
  const files = useQuery({ ...fileTreeQuery(resource, versionId ?? 0), enabled: versionId !== undefined });
  // Every path in a version starts with the version's own folder, which a read leaves out: the compiler finds the
  // folder from the version's ids.
  const root = files.data?.[0]?.parentDir ?? "";
  const first = files.data && filesInOrder(files.data).at(0);
  const firstPath = first && pathFrom(root, first);
  useEffect(() => {
    if (chosen === undefined && firstPath !== undefined) onChoose(firstPath);
  }, [chosen, firstPath, onChoose]);
  if (named.error ?? versions.error ?? files.error) {
    return <ErrorAlert error={named.error ?? versions.error ?? files.error} />;
  }
  if (versions.data && versionId === undefined) {
    return <p className="text-sm text-muted-foreground">This version cannot be found among what you may read.</p>;
  }
  if (!files.data) return <Skeleton className="h-16" />;
  if (files.data.length === 0) {
    return (
      <EmptyState
        icon={FolderOpenIcon}
        title="No files"
        description="This version holds no file to read."
      />
    );
  }
  return (
    <FileTree
      aria-label="Files"
      nodes={files.data}
      chosen={chosen && `${root}/${chosen}`}
      onChoose={each => onChoose(pathFrom(root, each))}
      className="max-h-32 overflow-y-auto rounded-md border"
    />
  );
}
