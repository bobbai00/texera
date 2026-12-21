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
import { useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import type { PortToRead } from "@/lib/resource-graph/edit";
import type { VersionNode } from "@/lib/workflow/model";
import { VersionFiles } from "./version-files";

export interface ReadIntoProps {
  /** What is read, as a person names it. */
  what: string;
  /** The name of the operation that is to read it. */
  operation: string;
  /** The ports it can be read into: one is chosen here, where there are several. */
  ports: PortToRead[];
  /** The version that is read, for a port that reads a file of it, which is chosen here. */
  version?: VersionNode;
  onRead: (port: string, file?: string) => void;
  onClose: () => void;
}

/**
 * What a line drawn from a resource to an operation asks before the operation reads it, in a dialog: which of the
 * operation's inputs or settings reads it, where several can, and which file of a version a setting that names a file
 * reads.
 */
export function ReadInto({ what, operation, ports, version, onRead, onClose }: ReadIntoProps) {
  const [port, setPort] = useState(ports.length === 1 ? ports[0] : undefined);
  const [file, setFile] = useState<string>();
  const ready = port !== undefined && (!port.file || file !== undefined);
  return (
    <Dialog
      open
      onOpenChange={open => {
        if (!open) onClose();
      }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>
            {operation} reads {what}
          </DialogTitle>
          <DialogDescription>
            {ports.length > 1 ? "Into which of its inputs or settings?" : `Into ${ports[0]?.label}.`}
          </DialogDescription>
        </DialogHeader>
        {ports.length > 1 && (
          <ul
            aria-label="Into"
            className="flex flex-col gap-1">
            {ports.map(each => (
              <li key={each.port}>
                <Button
                  variant="outline"
                  aria-pressed={each.port === port?.port}
                  className={cn("w-full justify-start", each.port === port?.port && "border-primary bg-accent")}
                  onClick={() => setPort(each)}>
                  {each.label}
                </Button>
              </li>
            ))}
          </ul>
        )}
        {port?.file && version && (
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
        )}
        <DialogFooter>
          <Button
            variant="ghost"
            onClick={onClose}>
            Cancel
          </Button>
          <Button
            disabled={!ready}
            onClick={() => port && onRead(port.port, port.file ? file : undefined)}>
            Read
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
