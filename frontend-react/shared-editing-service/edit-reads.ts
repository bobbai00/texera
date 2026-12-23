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

// What the operations of a batch read (edit.ts), port by port, as the reads go on the workflow: a result, or a version
// of a kept result that the workflow has, into an input; a version of a dataset or of a model, by its rid and its vno,
// into a setting or a parameter, with the file read of it where the setting names a file; and a file of an external
// resource into the code. A version or an external resource that is not on the workflow yet is put there.

import type { OperationRead } from "@/lib/contract/gen/types.gen";
import { codePort, newNodeId, type OperationNode, type Read, type ResultNode, resultsOf } from "@/lib/workflow/model";
import type { OperatorSchema } from "@/lib/workflow/operator-schema";
import { kindOfPort, resourcePortsOf } from "@/lib/workflow/resources";
import { type Batch, mistaken } from "./edit-batch";
import { holdsValue } from "./settings";

/** A port of an operation that a batch can give reads, and what it reads there. */
interface ReadingPort {
  port: string;
  reads: "result" | "file" | "version" | "external-resource";
}

/** What a port reads, in words, with how a batch writes a read into it. */
const written: Record<ReadingPort["reads"], string> = {
  result: 'a result, as {"result": …}',
  file: 'a file of a version of a dataset or a model, as {"rid": …, "vno": …, "file": …}',
  version: 'a whole version of a dataset or a model, as {"rid": …, "vno": …}',
  "external-resource":
    'a file of an external resource, as {"rid": …, "file": …}, with the "symbol" where one function or class is meant',
};

/** How many of a version's files are named where a read names none of them: a version may hold thousands. */
const mostFiles = 50;

/**
 * What one read reads, by the id it has on the workflow, or why it cannot be. Neither for a read of an operation that
 * the batch writes wrong: that mistake is said already.
 */
type Resolved = Pick<Read, "resource" | "file" | "symbol"> | { mistake: string } | undefined;

/** Writes what each operation of a batch reads, port by port, in place of what it read there. */
export function writeReads(batch: Batch): void {
  const { next, operations, schemas } = batch;
  const results = resultsByName(batch);
  for (const { id, reads } of batch.written) {
    const operation = operations.get(id);
    if (!operation) continue;
    // A parameter that the batch's settings took away reads nothing any more.
    next.reads = next.reads.filter(
      read => read.operation !== operation.id || kindOfPort(operation, read.port) !== undefined
    );
    const ports = portsOf(operation, schemas.get(operation.operatorType));
    for (const [name, given] of Object.entries(reads ?? {})) {
      const port = ports.find(each => each.port === name);
      if (!port) {
        mistaken(batch, id, `has no port ${name}. Its ports are ${ports.map(each => each.port).join(", ")}.`);
        continue;
      }
      next.reads = next.reads.filter(read => read.operation !== operation.id || read.port !== name);
      for (const read of given) {
        const resolved = resolve(batch, results, port, withoutBlanks(read));
        if (resolved === undefined) continue;
        if ("mistake" in resolved) mistaken(batch, id, resolved.mistake);
        else next.reads.push({ id: newNodeId("read"), operation: operation.id, port: name, ...resolved });
      }
    }
  }
}

/** The ports of an operation, its code among them, which any operation may have been made from. */
function portsOf(operation: OperationNode, schema: OperatorSchema | undefined): ReadingPort[] {
  const others = schema ? resourcePortsOf(operation, schema).filter(({ port }) => port !== codePort) : [];
  return [
    ...operation.inputPorts.map(({ portID }) => ({ port: portID, reads: "result" as const })),
    ...others.map(({ port, reads }) => ({ port, reads })),
    { port: codePort, reads: "external-resource" },
  ];
}

/** A read without what it gives blank, as an agent may write an argument it has no value for. */
const withoutBlanks = (read: OperationRead): OperationRead =>
  Object.fromEntries(
    Object.entries(read)
      .map(([key, value]) => [key, typeof value === "string" ? value.trim() : value] as const)
      .filter(([, value]) => holdsValue(value))
  );

function resolve(batch: Batch, results: Map<string, ResultNode>, port: ReadingPort, read: OperationRead): Resolved {
  if (port.reads === "result") return resultOf(batch, results, port, read);
  return port.reads === "external-resource" ? codeOf(batch, port, read) : versionOf(batch, port, read);
}

/** Whether a read says something that a port of its kind does not take. */
const saysMore = (read: OperationRead, ...takes: (keyof OperationRead)[]): boolean =>
  Object.keys(read).some(key => !(takes as string[]).includes(key));

/** A read that is not written as its port takes one. */
const miswritten = ({ port, reads }: ReadingPort, read: OperationRead): Resolved => ({
  mistake: `gives ${port} ${JSON.stringify(read)}, and it reads ${written[reads]}.`,
});

/**
 * The results of the workflow as a batch leaves it, by each name a read may give one: its id; the operation that makes
 * it, for the first one that operation makes; and that operation with the output port. An operation goes by its id,
 * and one that the batch writes also by the name it has there.
 */
function resultsByName({ next, operations }: Batch): Map<string, ResultNode> {
  const byName = new Map(next.results.map(result => [result.id, result]));
  const makers = [...next.operations.map(operation => [operation.id, operation] as const), ...operations];
  for (const [name, operation] of makers) {
    const made = resultsOf(next, operation);
    for (const result of made) byName.set(`${name}:${result.port}`, result);
    if (made.length > 0) byName.set(name, made[0]);
  }
  return byName;
}

/** A result an input reads, or a version of a kept result, which the workflow has. */
function resultOf(
  { before, next, deleting, written: entries, operations }: Batch,
  results: Map<string, ResultNode>,
  port: ReadingPort,
  read: OperationRead
): Resolved {
  const named = read.result;
  if (named === undefined || saysMore(read, "result")) return miswritten(port, read);
  if (next.resultVersions.some(version => version.id === named)) return { resource: named };
  const result = results.get(named);
  if (result) return { resource: result.id };

  const separator = named.lastIndexOf(":");
  const maker = separator < 0 ? named : named.slice(0, separator);
  if (entries.some(entry => entry.id === maker) && !operations.has(maker)) return undefined;
  const gone = before.results.find(each => each.id === named)?.operation ?? maker;
  if (deleting.has(gone) || deleting.has(named)) return { mistake: `reads ${named}, which this batch deletes.` };
  const made = [...results.keys()].filter(name => name.startsWith(`${maker}:`));
  return {
    mistake:
      made.length > 0
        ? `reads ${named}, and ${maker} makes ${made.join(", ")}.`
        : `reads ${named}, which is neither a result nor an operation, of the workflow or of this batch.`,
  };
}

/** A version of a dataset or of a model, with the file read of it where the port reads one. */
function versionOf({ next, added, lookedUp }: Batch, port: ReadingPort, read: OperationRead): Resolved {
  const { rid, vno, file } = read;
  const readsFile = port.reads === "file";
  if (
    rid === undefined ||
    vno === undefined ||
    (readsFile ? saysMore(read, "rid", "vno", "file") : saysMore(read, "rid", "vno"))
  ) {
    return miswritten(port, read);
  }
  const version = `version ${vno} of resource ${rid}`;
  const files = lookedUp.files(rid, vno);
  if ("refused" in files) return { mistake: `reads ${version}, which cannot be read. ${files.refused}` };
  if (readsFile && (file === undefined || !files.found.includes(file))) {
    const what = file === undefined ? `names no file of ${version}` : `reads ${file}, which ${version} does not have`;
    return { mistake: `${what}. ${filesSaid(files.found)}` };
  }
  let node = next.versions.find(each => each.rid === rid && each.vno === vno);
  if (!node) {
    // Its place is found once the whole batch is checked (placeNodes).
    node = { id: newNodeId("version"), rid, vno, position: { x: 0, y: 0 } };
    next.versions.push(node);
    added.add(node.id);
  }
  return { resource: node.id, ...(file !== undefined && { file }) };
}

/** The files a version has, in words. */
function filesSaid(files: string[]): string {
  if (files.length === 0) return "It has no files.";
  const more = files.length > mostFiles ? `, and ${files.length - mostFiles} more` : "";
  return `Its files are ${files.slice(0, mostFiles).join(", ")}${more}.`;
}

/** A file of an external resource, with the function or the class whose work the operation does. */
function codeOf({ next, added, lookedUp }: Batch, port: ReadingPort, read: OperationRead): Resolved {
  const { rid, file, symbol } = read;
  if (rid === undefined || file === undefined || saysMore(read, "rid", "file", "symbol")) return miswritten(port, read);
  const resource = lookedUp.externalResource(rid);
  if ("refused" in resource) {
    return { mistake: `reads resource ${rid}, which cannot be read as an external resource. ${resource.refused}` };
  }
  let node = next.externalResources.find(each => each.rid === rid);
  if (!node) {
    const { name, revision } = resource.found;
    node = { id: newNodeId("external-resource"), rid, name, revision, position: { x: 0, y: 0 } };
    next.externalResources.push(node);
    added.add(node.id);
  }
  return { resource: node.id, file, ...(symbol !== undefined && { symbol }) };
}

/**
 * Takes each resource off the workflow that an operation read before a batch and that nothing reads after it.
 *
 * @returns those it took off, by their ids
 */
export function takeOffUnread({ before, next }: Batch): Set<string> {
  const read = new Set(next.reads.map(each => each.resource));
  const unread = new Set(before.reads.map(each => each.resource).filter(id => !read.has(id)));
  const takenOff = new Set<string>();
  const stays = ({ id }: { id: string }) => {
    if (unread.has(id)) takenOff.add(id);
    return !unread.has(id);
  };
  next.versions = next.versions.filter(stays);
  next.resultVersions = next.resultVersions.filter(stays);
  next.externalResources = next.externalResources.filter(stays);
  return takenOff;
}
