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
import { FolderOpenIcon } from "lucide-react";
import { type ReactNode, useState } from "react";
import { EmptyState } from "@/components/feedback/empty-state";
import { ErrorAlert } from "@/components/feedback/error-alert";
import { FileTree } from "@/components/files/file-tree";
import { filePath, filesInOrder } from "@/components/files/files";
import { resourceLookupQuery, versionListQuery } from "@/components/resource/api";
import { fileTreeQuery } from "@/components/resource/version-files";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { whyNotFrom } from "@/lib/resource-graph/edit";
import type { VersionNode } from "@/lib/resource-graph/graph";
import type { OperatorSchema } from "@/lib/workflow/operator-schema";

/** Why an operator type cannot be added, for one that cannot: the menu greys it, and says why. */
export type Unavailable = (type: OperatorSchema) => string | undefined;

export interface AddOperationProps {
  /** What the operation reads: a version, one file of which is chosen here, or a result, by what it is called. */
  from: { version: VersionNode } | { result: string };
  /**
   * The menu of operator types, from the feature that edits workflows, with those that cannot read what the operation
   * is added from greyed: a type that reads no input cannot read a result, and one that reads no file no version.
   */
  menu: (unavailable: Unavailable, onAdd: (operatorType: string) => void) => ReactNode;
  /** Adds an operator of the type chosen, which reads the file chosen, for a version. */
  onAdd: (operatorType: string, file?: string) => void;
  onClose: () => void;
}

/**
 * Adds an operation to a workflow's graph from what it reads, in a dialog: for a version, which of its files, the first
 * one to begin with, and then the operator, as the editor's menu offers them.
 */
export function AddOperation({ from, menu, onAdd, onClose }: AddOperationProps) {
  const what =
    "version" in from ? `${from.version.path.name} ${from.version.path.version}` : `the result of ${from.result}`;
  return (
    <Dialog
      open
      onOpenChange={open => {
        if (!open) onClose();
      }}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Add an operation</DialogTitle>
          <DialogDescription>It reads {what}.</DialogDescription>
        </DialogHeader>
        {"version" in from ? (
          <FromVersion
            version={from.version}
            menu={menu}
            onAdd={onAdd}
          />
        ) : (
          <div className="max-h-96 overflow-y-auto">{menu(type => whyNotFrom(type, { kind: "result" }), onAdd)}</div>
        )}
      </DialogContent>
    </Dialog>
  );
}

/** The files of a version, to choose the one the operation reads, and the operators that read a file. */
function FromVersion({
  version: { path },
  menu,
  onAdd,
}: {
  version: VersionNode;
  menu: AddOperationProps["menu"];
  onAdd: AddOperationProps["onAdd"];
}) {
  const { kind } = path;
  // The version is found by its path: the resource by its owner and its name, then the version by its name.
  const resource = useQuery(resourceLookupQuery(path, "user"));
  const id = resource.data?.id ?? 0;
  const versions = useQuery({ ...versionListQuery({ kind, id }), enabled: resource.data != null });
  const versionId = versions.data?.find(each => each.name === path.version)?.id;
  const files = useQuery({ ...fileTreeQuery({ kind, id }, versionId ?? 0), enabled: versionId !== undefined });
  const [chosen, setChosen] = useState<string>();
  const first = files.data && filesInOrder(files.data).at(0);
  const file = chosen ?? (first && filePath(first));

  const unavailable: Unavailable = type => whyNotFrom(type, { kind }) ?? (file ? undefined : "Choose a file first.");
  return (
    <div className="flex min-h-0 flex-col gap-3">
      <ErrorAlert error={resource.error ?? versions.error ?? files.error} />
      <section
        aria-label="File"
        className="space-y-1">
        <h3 className="text-xs font-medium text-muted-foreground uppercase">File</h3>
        {resource.data === null || (versions.data && versionId === undefined) ? (
          <p className="text-sm text-muted-foreground">This version cannot be found among what you may read.</p>
        ) : !files.data ? (
          <Skeleton className="h-16" />
        ) : files.data.length === 0 ? (
          <EmptyState
            icon={FolderOpenIcon}
            title="No files"
            description="This version holds no file to read."
          />
        ) : (
          <FileTree
            aria-label="Files"
            nodes={files.data}
            chosen={file}
            onChoose={each => setChosen(filePath(each))}
            className="max-h-32 overflow-y-auto rounded-md border"
          />
        )}
      </section>
      <section
        aria-label="Operator"
        className="min-h-0 space-y-1">
        <h3 className="text-xs font-medium text-muted-foreground uppercase">Operator</h3>
        <div className="max-h-72 overflow-y-auto">{menu(unavailable, type => onAdd(type, file))}</div>
      </section>
    </div>
  );
}
