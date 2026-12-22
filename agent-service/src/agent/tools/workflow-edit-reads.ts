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

// The reads that a batch of edit_workflow gives an operation, into one of its ports, as they go on the workflow: a
// result, or a version of a kept result the workflow has, into a data port; a version of a dataset or of a model into a
// setting or a parameter, named by its rid and its vno, with the file read of it where the setting names a file; and a
// file of an external resource's code into the code port. A version is read only where the person may read it, and an
// external resource likewise; one that the workflow does not have yet is put on it. A version of a kept result is put
// on the workflow by a person, who finds it in the app. No path is written anywhere: the compiler finds each version's
// files from its rid and vno. A port reads the same thing once.

import type { ExternalResource, Version } from "../../api/v1/gen";
import type { OperationNode, Read, WorkflowContent } from "../../types/workflow";
import type { OperationPort } from "../util/operation-ports";
import { newNodeId } from "../util/workflow-ids";
import { resultsOf } from "../util/workflow-graph";
import { TOOL_NAME_DESCRIBE_RESOURCE } from "./resource-tools";

/** One read into a port, as the model writes it. */
export interface WrittenRead {
  result?: string;
  outputPort?: string;
  rid?: number;
  vno?: number;
  file?: string;
  symbol?: string;
}

/** What the reads of a batch are found in. */
export interface ReadScope {
  /** The workflow as the batch leaves it so far: a version or an external resource it reads is added to it. */
  content: WorkflowContent;
  /** The operations the batch writes, by the ids the batch names them by. */
  batch: ReadonlyMap<string, OperationNode>;
  /** What the batch deletes, by its ids: operations with their results, versions and external resources. */
  deleted: ReadonlySet<string>;
  /** Version `vno` of the dataset or the model `rid`, as the person may read it. It throws, in words, when there is none they may read. */
  version: (rid: number, vno: number) => Promise<Version>;
  /** The external resource `rid`, as the person may read it. It throws, in words, when there is none they may read. */
  externalResource?: (rid: number) => Promise<ExternalResource>;
  /** The external resources read so far, each asked for once however many reads name it. */
  looked: Map<number, ExternalResource>;
  /** The versions read so far, by `<rid>/<vno>`, each asked for once: why one cannot be read, or nothing. */
  lookedVersions: Map<string, string | undefined>;
  /** The nodes the batch put on the workflow so far, by their ids. */
  added: string[];
}

/** What one read reads, by the id it has on the workflow, with the file and the symbol it names. */
type Found = { resource: string; file?: string; symbol?: string } | { mistake: string };

const given = (read: WrittenRead, ...fields: (keyof WrittenRead)[]) =>
  fields.filter(field => read[field] !== undefined);

/**
 * A result, named by its id or by the operation that makes it, of the workflow or of the batch by its batch id; or a
 * version of a kept result the workflow has, by its id there.
 */
function resultOf(scope: ReadScope, reader: OperationNode, port: OperationPort, read: WrittenRead): Found {
  if (read.result === undefined || given(read, "rid", "vno", "file", "symbol").length > 0) {
    return { mistake: `${port.id} is a data port, which reads a result: give {"result": <the result's id>} alone.` };
  }
  const named = read.result;
  const { content, batch, deleted } = scope;
  if (deleted.has(named)) return { mistake: `reads ${named}, which this batch deletes.` };
  if (content.resultVersions.some(each => each.id === named)) {
    return read.outputPort === undefined
      ? { resource: named }
      : { mistake: `reads ${named}, which is a version of a kept result: outputPort goes with an operation's id.` };
  }
  const result = content.results.find(each => each.id === named);
  if (result) {
    if (read.outputPort !== undefined) {
      return { mistake: `reads ${named}, which is a result: outputPort goes with an operation's id, not a result's.` };
    }
    return result.operation === reader.id ? { mistake: "cannot read its own result." } : { resource: result.id };
  }
  const maker = batch.get(named) ?? content.operations.find(each => each.id === named);
  if (!maker) {
    return {
      mistake: content.versions.some(each => each.id === named)
        ? `reads ${named} into ${port.id}, and ${named} is a version: a data port reads results.`
        : `reads ${named}, which is neither a result nor an operation of the workflow or of this batch.`,
    };
  }
  const made = resultsOf(content, maker.id);
  const found = read.outputPort === undefined ? made.at(0) : made.find(each => each.port === read.outputPort);
  if (!found) {
    return {
      mistake:
        read.outputPort === undefined
          ? `reads ${named}, which makes no result.`
          : `reads output port ${read.outputPort} of ${named}, whose output ports are ${made.map(each => each.port).join(", ") || "none"}.`,
    };
  }
  return found.operation === reader.id ? { mistake: "cannot read its own result." } : { resource: found.id };
}

/** Why the person may not read version `vno` of `rid`, in the catalog's words; nothing when they may. */
async function unreadable(scope: ReadScope, rid: number, vno: number): Promise<string | undefined> {
  const key = `${rid}/${vno}`;
  if (!scope.lookedVersions.has(key)) {
    const why = await scope.version(rid, vno).then(
      () => undefined,
      (error: unknown) => (error instanceof Error ? error.message : String(error))
    );
    scope.lookedVersions.set(key, why);
  }
  return scope.lookedVersions.get(key);
}

/** A version of a dataset or of a model, by its rid and its vno: the workflow's node of it, or a new one. */
async function versionOf(scope: ReadScope, port: OperationPort, read: WrittenRead): Promise<Found> {
  const { rid, vno, file } = read;
  const wanted = port.readsFile ? "its rid and vno, and the file" : "its rid and vno";
  if (rid === undefined || vno === undefined || given(read, "result", "symbol", "outputPort").length > 0) {
    return {
      mistake: `${port.id} reads a version of a dataset or of a model: give ${wanted}, as the version lists give them.`,
    };
  }
  if (port.readsFile && !file?.trim()) {
    return {
      mistake: `${port.id} reads a file of a version: give the file, as describe_resource lists the version's files.`,
    };
  }
  if (!port.readsFile && file !== undefined) {
    return { mistake: `${port.id} reads a version as a whole, not a file of it: leave file out.` };
  }
  const why = await unreadable(scope, rid, vno);
  if (why !== undefined) {
    return {
      mistake:
        `reads version ${vno} of resource ${rid}, which cannot be read: ${why} ${TOOL_NAME_DESCRIBE_RESOURCE} lists ` +
        "the versions of a dataset or a model.",
    };
  }
  let version = scope.content.versions.find(each => each.rid === rid && each.vno === vno);
  if (!version) {
    version = { id: newNodeId("version"), rid, vno, position: { x: 0, y: 0 } };
    scope.content.versions.push(version);
    scope.added.push(version.id);
  }
  return { resource: version.id, ...(port.readsFile && { file: file!.trim() }) };
}

/** A file of an external resource's code, by the resource's rid: the workflow's node of it, or a new one. */
async function codeOf(scope: ReadScope, port: OperationPort, read: WrittenRead): Promise<Found> {
  if (!scope.externalResource)
    return { mistake: `reads into ${port.id}, and no code of an external resource is read here.` };
  const { rid, file, symbol } = read;
  if (rid === undefined || !file?.trim() || given(read, "result", "vno", "outputPort").length > 0) {
    return {
      mistake:
        `${port.id} reads a file of an external resource's code: give the resource's rid, the file in it, and the ` +
        "symbol where one function or class is meant.",
    };
  }
  let resource = scope.looked.get(rid);
  if (!resource) {
    try {
      resource = await scope.externalResource(rid);
      scope.looked.set(rid, resource);
    } catch (error) {
      const why = error instanceof Error ? error.message : String(error);
      return {
        mistake:
          `reads the code of resource ${rid}, which could not be read as an external resource: ${why} The rid is ` +
          "an external resource's, as adding it gave back.",
      };
    }
  }
  let node = scope.content.externalResources.find(each => each.rid === rid);
  if (!node) {
    node = {
      id: newNodeId("external-resource"),
      rid,
      name: resource.name,
      revision: resource.revision,
      position: { x: 0, y: 0 },
    };
    scope.content.externalResources.push(node);
    scope.added.push(node.id);
  }
  const named = symbol?.trim();
  return { resource: node.id, file: file.trim(), ...(named && { symbol: named }) };
}

/**
 * The reads of one port of an operation, as the batch gives them, ready to go on the workflow in place of those it
 * has; or why they cannot. Two reads of the same resource, with the same file and symbol, are one read given twice.
 */
export async function readsFor(
  scope: ReadScope,
  reader: OperationNode,
  port: OperationPort,
  written: WrittenRead[]
): Promise<{ reads: Read[] } | { mistake: string }> {
  if (port.takesOne && written.length > 1) {
    return { mistake: `${port.id} takes one read, and this batch gives it ${written.length}.` };
  }
  const reads: Read[] = [];
  const seen = new Set<string>();
  for (const read of written) {
    const found =
      port.kind === "data"
        ? resultOf(scope, reader, port, read)
        : port.kind === "code"
          ? await codeOf(scope, port, read)
          : await versionOf(scope, port, read);
    if ("mistake" in found) return found;
    const same = [found.resource, found.file ?? "", found.symbol ?? ""].join("\n");
    if (seen.has(same)) return { mistake: `reads ${JSON.stringify(read)} into ${port.id} twice. Give each read once.` };
    seen.add(same);
    reads.push({ id: newNodeId("read"), operation: reader.id, port: port.id, ...found });
  }
  return { reads };
}
