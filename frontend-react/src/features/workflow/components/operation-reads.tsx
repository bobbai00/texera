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
import { Fragment } from "react";
import { PageLink } from "@/components/layout/page-link";
import { resourceKinds } from "@/components/resource/kinds";
import { versionNodeQuery } from "@/components/resource/version-node";
import type { Reader } from "@/lib/sign-in";
import {
  type OperationNode,
  portIndex,
  portSetting,
  type Read,
  readsInto,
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
}

/**
 * What is read into an operation, as its card says it: each read, by the input or the setting it is read into, and
 * what it reads. A setting that names a file or a version is filled from what is read into it, never typed in, so this
 * is where the card says what it holds. Nothing, for an operation that reads nothing.
 */
export function OperationReads({ content, operation, schemas, reader }: OperationReadsProps) {
  const reads = readsInto(content, operation.id);
  if (reads.length === 0) return null;
  const schema = schemas.get(operation.operatorType);
  const labels = new Map(schema ? resourcePortsOf(operation, schema).map(port => [port.port, port.label]) : []);
  // A setting or a parameter the operation no longer has, as one its code stopped declaring, goes by its key or name.
  const labelOf = (port: string) =>
    labels.get(port) ??
    portSetting(port) ??
    operation.inputPorts.find(each => each.portID === port)?.displayName ??
    `Input ${portIndex(port).index + 1}`;
  return (
    <section
      aria-label="Reads"
      className="space-y-1">
      <h3 className="text-xs font-medium text-muted-foreground uppercase">Reads</h3>
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-sm">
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
          </Fragment>
        ))}
      </dl>
    </section>
  );
}

/**
 * What a read reads, in words: the result of an operation, a version and the file in it, or an external resource and
 * the file in it that code was made from, which opens there.
 */
function ReadName({ content, read, schemas, reader }: Omit<OperationReadsProps, "operation"> & { read: Read }) {
  const result = content.results.find(each => each.id === read.resource);
  if (result) {
    const maker = content.operations.find(each => each.id === result.operation);
    return <>The result of {maker ? operatorName(maker, schemas) : "an operation"}</>;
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
  const { data: path } = useQuery(versionNodeQuery(version, reader));
  return (
    <>
      {path ? `${path.name} ${path.version}` : `Version ${version.vno} of resource ${version.rid}`}
      {file && <span className="text-muted-foreground"> · {file}</span>}
    </>
  );
}
