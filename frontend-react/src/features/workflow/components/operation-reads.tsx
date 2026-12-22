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
import { XIcon } from "lucide-react";
import { Fragment } from "react";
import { useResultVersionWords } from "@/components/canvas/use-result-version-words";
import { useVersionWords } from "@/components/canvas/use-version-words";
import { PageLink } from "@/components/layout/page-link";
import { resourceKinds } from "@/components/resource/kinds";
import { Button } from "@/components/ui/button";
import type { Reader } from "@/lib/sign-in";
import {
  type OperationNode,
  portIndex,
  portSetting,
  type Read,
  readsInto,
  type ResultVersionNode,
  type VersionNode,
  type WorkflowContent,
} from "@/lib/workflow/model";
import { operatorName } from "@/lib/workflow/operator-name";
import type { OperatorSchema } from "@/lib/workflow/operator-schema";
import { resourcePortsOf } from "@/lib/workflow/resources";

export interface OperationReadsProps {
  content: WorkflowContent;
  operation: OperationNode;
  schemas: Map<string, OperatorSchema>;
  /** Who reads the workflow, among whose resources a version is looked up: the user's, or the public ones. */
  reader: Reader;
  /**
   * Removes a read, by its id, as its line's Delete key does on the canvas: offered for each read, on a card that
   * changes the operation. Without it, nothing is removed here.
   */
  onRemove?: (readId: string) => void;
}

/**
 * What is read into an operation, as its card says it: each read, by the input or the setting it is read into, and
 * what it reads, with the button that removes it where that is offered. A setting that names a file or a version is
 * filled from what is read into it, never typed in, so this is where the card says what it holds. Nothing, for an
 * operation that reads nothing.
 */
export function OperationReads({ content, operation, schemas, reader, onRemove }: OperationReadsProps) {
  const reads = readsInto(content, operation.id);
  if (reads.length === 0) return null;
  const schema = schemas.get(operation.operatorType);
  const labels = new Map(schema ? resourcePortsOf(operation, schema).map(port => [port.port, port.label]) : []);
  // A setting or a parameter the operation no longer has, as one its code stopped declaring, goes by its key or name,
  // and an input without a name of its own, as most are, by its number.
  const labelOf = (port: string) =>
    labels.get(port) ??
    portSetting(port) ??
    (operation.inputPorts.find(each => each.portID === port)?.displayName || `Input ${portIndex(port).index + 1}`);
  return (
    <section
      aria-label="Reads"
      className="space-y-1">
      <h3 className="text-xs font-medium text-muted-foreground uppercase">Reads</h3>
      <dl
        className={cn(
          "grid items-center gap-x-3 gap-y-1 text-sm",
          onRemove ? "grid-cols-[auto_minmax(0,1fr)_auto]" : "grid-cols-[auto_minmax(0,1fr)]"
        )}>
        {reads.map(read => (
          <Fragment key={read.id}>
            <dt className="text-muted-foreground">{labelOf(read.port)}</dt>
            <dd className="truncate">
              <ReadName
                content={content}
                read={read}
                schemas={schemas}
                reader={reader}
              />
            </dd>
            {onRemove && (
              <dd>
                <RemoveRead
                  content={content}
                  read={read}
                  into={labelOf(read.port)}
                  schemas={schemas}
                  reader={reader}
                  onRemove={() => onRemove(read.id)}
                />
              </dd>
            )}
          </Fragment>
        ))}
      </dl>
    </section>
  );
}

/**
 * What a read reads, in words: the result of an operation, a version of a result a workflow keeps, a version and the
 * file in it, or an external resource and the file in it that code was made from, which opens there.
 */
function ReadName({ content, read, schemas, reader }: Omit<OperationReadsProps, "operation"> & { read: Read }) {
  const result = content.results.find(each => each.id === read.resource);
  if (result) {
    const maker = content.operations.find(each => each.id === result.operation);
    return <>The result of {maker ? operatorName(maker, schemas) : "an operation"}</>;
  }
  const kept = content.resultVersions.find(each => each.id === read.resource);
  if (kept) {
    return (
      <ResultVersionName
        version={kept}
        reader={reader}
      />
    );
  }
  const version = content.versions.find(each => each.id === read.resource);
  if (version) {
    return (
      <VersionName
        version={version}
        file={read.file}
        reader={reader}
      />
    );
  }
  const external = content.externalResources.find(each => each.id === read.resource);
  if (!external) return <>Something that is gone</>;
  const named = `${external.name} · ${external.revision.slice(0, 7)}`;
  if (read.file === undefined) return <>{named}</>;
  return (
    <>
      {named}
      <span className="text-muted-foreground"> · </span>
      <PageLink
        page={resourceKinds["external-resource"].filePage(external.rid, read.file, read.symbol)}
        title={read.file}
        className="underline-offset-4 hover:underline">
        {read.file.slice(read.file.lastIndexOf("/") + 1)}
        {read.symbol && ` · ${read.symbol}`}
      </PageLink>
    </>
  );
}

/** A version by the names the catalog gives it, and the file read of it. */
export function VersionName({ version, file, reader }: { version: VersionNode; file?: string; reader: Reader }) {
  const words = useVersionWords(version, reader);
  return (
    <>
      {words}
      {file && <span className="text-muted-foreground"> · {file}</span>}
    </>
  );
}

/** A version of a result a workflow keeps, by the names the catalog gives it. */
export function ResultVersionName({ version, reader }: { version: ResultVersionNode; reader: Reader }) {
  return <>{useResultVersionWords(version, reader)}</>;
}

interface RemoveReadProps extends Pick<OperationReadsProps, "content" | "schemas" | "reader"> {
  read: Read;
  /** The input or the setting it reads into, as the card names it. */
  into: string;
  onRemove: () => void;
}

/** The button that removes a read, named by what it reads, and into what. */
function RemoveRead({ content, read, into, schemas, reader, onRemove }: RemoveReadProps) {
  const kept = content.resultVersions.find(each => each.id === read.resource);
  if (kept) {
    return (
      <RemoveResultVersionRead
        version={kept}
        into={into}
        reader={reader}
        onRemove={onRemove}
      />
    );
  }
  const version = content.versions.find(each => each.id === read.resource);
  if (version) {
    return (
      <RemoveVersionRead
        version={version}
        file={read.file}
        into={into}
        reader={reader}
        onRemove={onRemove}
      />
    );
  }
  const result = content.results.find(each => each.id === read.resource);
  const maker = result && content.operations.find(each => each.id === result.operation);
  const external = content.externalResources.find(each => each.id === read.resource);
  const words = result
    ? `the result of ${maker ? operatorName(maker, schemas) : "an operation"}`
    : external
      ? `${read.file === undefined ? "" : `${read.file} of `}${external.name}`
      : "something that is gone";
  return (
    <RemoveButton
      words={words}
      into={into}
      onRemove={onRemove}
    />
  );
}

/** The button that removes the read of a version of a result, named by the names the catalog gives it. */
function RemoveResultVersionRead({
  version,
  into,
  reader,
  onRemove,
}: Pick<RemoveReadProps, "into" | "reader" | "onRemove"> & { version: ResultVersionNode }) {
  return (
    <RemoveButton
      words={useResultVersionWords(version, reader)}
      into={into}
      onRemove={onRemove}
    />
  );
}

/** The button that removes the read of a version, named by the names the catalog gives the version. */
function RemoveVersionRead({
  version,
  file,
  into,
  reader,
  onRemove,
}: Pick<RemoveReadProps, "into" | "reader" | "onRemove"> & { version: VersionNode; file?: string }) {
  const words = useVersionWords(version, reader);
  return (
    <RemoveButton
      words={file === undefined ? words : `${file} of ${words}`}
      into={into}
      onRemove={onRemove}
    />
  );
}

function RemoveButton({ words, into, onRemove }: { words: string; into: string; onRemove: () => void }) {
  const name = `Remove the read of ${words} into ${into}`;
  return (
    <Button
      variant="ghost"
      size="icon-xs"
      aria-label={name}
      title={name}
      onClick={onRemove}>
      <XIcon />
    </Button>
  );
}
