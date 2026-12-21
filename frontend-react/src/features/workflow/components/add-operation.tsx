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
import { type ReactNode, useState } from "react";
import { versionNodeQuery } from "@/components/resource/version-node";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { whyNotFrom } from "@/lib/resource-graph/edit";
import type { VersionNode } from "@/lib/workflow/model";
import type { OperatorSchema } from "@/lib/workflow/operator-schema";
import { VersionFiles } from "./version-files";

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
  /** Adds an operation of the type chosen, which reads the file chosen, for a version. */
  onAdd: (operatorType: string, file?: string) => void;
  onClose: () => void;
}

/**
 * Adds an operation to a workflow from what it reads, in a dialog: for a version, which of its files, the first one to
 * begin with, and then the operator, as the editor's menu offers them.
 */
export function AddOperation({ from, menu, onAdd, onClose }: AddOperationProps) {
  const named = useQuery({
    ...versionNodeQuery("version" in from ? from.version : { rid: 0, vno: 0 }, "user"),
    enabled: "version" in from,
  });
  const what =
    "version" in from
      ? named.data
        ? `${named.data.name} ${named.data.version}`
        : "a version"
      : `the result of ${from.result}`;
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
  version,
  menu,
  onAdd,
}: {
  version: VersionNode;
  menu: AddOperationProps["menu"];
  onAdd: AddOperationProps["onAdd"];
}) {
  const [file, setFile] = useState<string>();
  const unavailable: Unavailable = type =>
    whyNotFrom(type, { kind: "version" }) ?? (file ? undefined : "Choose a file first.");
  return (
    <div className="flex min-h-0 flex-col gap-3">
      <section
        aria-label="File"
        className="space-y-1">
        <h3 className="text-xs font-medium text-muted-foreground uppercase">File</h3>
        <VersionFiles
          version={version}
          chosen={file}
          onChoose={setFile}
        />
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
