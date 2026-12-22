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

// The rules of a workflow's shape (design/workflow-graph.md, "Rules"), which the compiler refuses a workflow for
// breaking (WorkflowGraph.scala): unique ids, each output port making one result, each read reading a node of the
// workflow into a port that takes it, as many as the port takes, and no cycle. The room refuses a change that breaks
// one, whoever makes it, and the canvas does not offer it: here they are said in words a person reads, by the names
// the operations go by.

import { cycleIn } from "./graph";
import {
  kindOfPort,
  type OperationNode,
  portIndex,
  portSetting,
  type Read,
  takesOne,
  type WorkflowContent,
} from "./model";

/** What a person calls an operation: the name it goes by, or else its operator's type. */
const nameOf = (operation: OperationNode) => operation.name || operation.operatorType;

/** What a person calls a port of an operation. */
export function portName(operation: OperationNode, port: string): string {
  const kind = kindOfPort(operation, port);
  if (kind === "code") return "its code";
  if (kind === "setting") return `its setting ${portSetting(port)}`;
  if (kind === "parameter") return `its parameter ${portSetting(port)}`;
  const named = operation.inputPorts.find(each => each.portID === port)?.displayName;
  return named ? `its input ${named}` : `input ${portIndex(port).index + 1}`;
}

/** Every rule of its shape that a workflow breaks, each once, in words. None for a workflow that keeps them all. */
export function shapeProblems(content: WorkflowContent): string[] {
  return [...new Set(problemsOf(content).values())];
}

/**
 * Every rule of its shape that a workflow breaks, in words, each by what breaks it: the ids of the nodes and ports it
 * is about. Those stay as they are where the words do not, as when an operation it names is renamed, or a cycle is
 * found from another of its operations.
 */
function problemsOf(content: WorkflowContent): Map<string, string> {
  const operations = new Map(content.operations.map(operation => [operation.id, operation]));
  const resultIds = new Set(content.results.map(result => result.id));
  const versionIds = new Set(content.versions.map(version => version.id));
  const externalIds = new Set(content.externalResources.map(resource => resource.id));
  const problems = new Map<string, string>();
  const add = (about: string[], problem: string) => {
    const key = JSON.stringify(about);
    if (!problems.has(key)) problems.set(key, problem);
  };

  const ids = [content.versions, content.externalResources, content.results, content.operations, content.reads]
    .flat()
    .map(node => node.id)
    .concat(content.notes.map(note => note.id));
  if (ids.some(id => !id)) add(["no id"], "Something on the workflow has no id.");
  for (const id of ids.filter((id, at) => ids.indexOf(id) !== at))
    add(["same id", id], `Two things on the workflow are ${id}.`);

  for (const operation of content.operations) {
    for (const [side, ports] of [
      ["input", operation.inputPorts],
      ["output", operation.outputPorts],
    ] as const) {
      const portIds = ports.map(port => port.portID);
      for (const id of portIds) {
        if (!new RegExp(`^${side}-(0|[1-9][0-9]{0,8})$`).test(id)) {
          add(
            ["port name", operation.id, id],
            `${nameOf(operation)} has a port ${id}, which is not named ${side}-<place>.`
          );
        }
      }
      for (const id of portIds.filter((id, at) => portIds.indexOf(id) !== at)) {
        add(["same port", operation.id, id], `${nameOf(operation)} has two ports ${id}.`);
      }
    }
  }

  for (const result of content.results) {
    const maker = operations.get(result.operation);
    if (!maker) add(["maker", result.id], "A result is made by an operation that is not on the workflow.");
    else if (!maker.outputPorts.some(port => port.portID === result.port)) {
      add(["maker port", result.id], `A result of ${nameOf(maker)} is made by a port it does not have.`);
    } else if (
      content.results.some(other => other !== result && other.operation === maker.id && other.port === result.port)
    ) {
      add(
        ["two results", maker.id, result.port],
        `Output ${portIndex(result.port).index + 1} of ${nameOf(maker)} makes two results.`
      );
    }
  }
  for (const operation of content.operations) {
    for (const { portID } of operation.outputPorts) {
      if (!content.results.some(result => result.operation === operation.id && result.port === portID)) {
        add(
          ["no result", operation.id, portID],
          `Output ${portIndex(portID).index + 1} of ${nameOf(operation)} makes no result.`
        );
      }
    }
  }

  for (const read of content.reads) {
    const problem = readProblem(read, operations.get(read.operation), {
      result: resultIds.has(read.resource),
      version: versionIds.has(read.resource),
      external: externalIds.has(read.resource),
    });
    if (problem) add(["read", read.id], problem);
  }

  for (const operation of content.operations) {
    const into = content.reads.filter(read => read.operation === operation.id);
    for (const port of new Set(into.map(read => read.port))) {
      if (into.filter(read => read.port === port).length > 1 && takesOne(operation, port)) {
        add(
          ["reads one", operation.id, port],
          `${nameOf(operation)} reads one resource into ${portName(operation, port)}.`
        );
      }
    }
  }

  const cycle = cycleIn(content);
  // A cycle is the same one whichever of its operations it is found from.
  if (cycle) add(["cycle", ...new Set(cycle.toSorted())], cycleWords(content, cycle));
  return problems;
}

/** Why a workflow cannot be as it is, for one with a cycle (rule 5): the operations around it, in words. */
export function cycleProblem(content: WorkflowContent): string | undefined {
  const cycle = cycleIn(content);
  return cycle && cycleWords(content, cycle);
}

/** A cycle of operations in words, by the names they go by, the first again at the end. */
function cycleWords(content: WorkflowContent, cycle: string[]): string {
  const names = cycle.flatMap(id => content.operations.filter(operation => operation.id === id).map(nameOf));
  return `That would close a cycle: ${names.join(" → ")}.`;
}

/** Why a read cannot be: of what it reads, a result, a version or an external resource, and of where it goes. */
function readProblem(
  read: Read,
  operation: OperationNode | undefined,
  what: { result: boolean; version: boolean; external: boolean }
): string | undefined {
  if (!operation) return "Something is read into an operation that is not on the workflow.";
  const name = nameOf(operation);
  if (!what.result && !what.version && !what.external) return `${name} reads something that is not on the workflow.`;
  const into = portName(operation, read.port);
  switch (kindOfPort(operation, read.port)) {
    case undefined:
      return `${name} has no port ${read.port}.`;
    case "data":
      return what.result ? undefined : `${name} reads only results into ${into}.`;
    case "setting":
      return what.version ? undefined : `${name} reads a version of a dataset or a model into ${into}.`;
    case "parameter":
      if (!what.version) return `${name} reads a version of a dataset or a model into ${into}.`;
      return read.file === undefined ? undefined : `${name} reads a whole version into ${into}, not a file of it.`;
    case "code":
      return what.external ? undefined : `${name} reads ${into} from an external resource.`;
  }
}

/**
 * Why a change of a workflow is refused: the first rule that the workflow breaks after it and did not break before.
 * None for a change that breaks none. A rule that was broken before, as by a workflow saved so, refuses nothing, also
 * where it reads otherwise after the change, as when an operation it names was renamed.
 */
export function changeProblem(before: WorkflowContent, after: WorkflowContent): string | undefined {
  const already = problemsOf(before);
  return [...problemsOf(after)].find(([about]) => !already.has(about))?.[1];
}
