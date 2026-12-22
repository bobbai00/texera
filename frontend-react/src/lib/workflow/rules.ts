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
// breaking (WorkflowGraph.scala), one function each: unique ids, each output port making one result, each read reading
// a node of the workflow into a port that takes it, as many as the port takes and each thing once, and no cycle. The
// room refuses a change that breaks one, whoever makes it, and the canvas does not offer it: here they are said in
// words a person reads, by the names the operations go by. A workflow whose parts are not even in the shape these
// rules read, as one a client wrote by hand may be, breaks the first rule of all, and no other is checked.

import { pathBetween } from "./graph";
import { type OperationNode, portIndex, portSetting, type Read, resourceKind, type WorkflowContent } from "./model";
import { kindOfPort, takesOne } from "./resources";

/** A rule of its shape that a workflow breaks. */
export interface BrokenRule {
  /**
   * What it is about, as a key: the rule and the ids of the nodes and ports it names. That stays as it is where the
   * words do not, as when an operation it names is renamed.
   */
  about: string;
  /** The rule in words, by the names the operations go by. */
  words: string;
  /** The nodes and edges that break it, by their ids: what a change that broke it is taken back by. */
  by: string[];
}

/** The rules a workflow breaks, each once, by what it is about. */
export type BrokenRules = ReadonlyMap<string, BrokenRule>;

const broken = (about: unknown[], words: string, by: string[]): BrokenRule => ({
  about: JSON.stringify(about),
  words,
  by,
});

/** What a person calls an operation: the name it goes by, or else its operator's type. */
const nameOf = (operation: OperationNode) => operation.name || operation.operatorType;

/** What a person calls a port that an operation has. */
function portName(operation: OperationNode, port: string): string {
  const kind = kindOfPort(operation, port);
  if (kind === "code") return "its code";
  if (kind === "setting") return `its setting ${portSetting(port)}`;
  if (kind === "parameter") return `its parameter ${portSetting(port)}`;
  const named = operation.inputPorts.find(each => each.portID === port)?.displayName;
  return named ? `its input ${named}` : `input ${portIndex(port).index + 1}`;
}

/** The lists a workflow is made of, by what a person calls what they list. */
const lists = {
  versions: "versions",
  externalResources: "external resources",
  results: "results",
  resultVersions: "versions of results",
  operations: "operations",
  reads: "reads",
  notes: "notes",
} as const;

const isText = (value: unknown): value is string => typeof value === "string";
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * The workflow's parts are in the shape the other rules read, as WorkflowGraph.of wants them: every list, every node
 * and edge with an id of text, every operation with its ports listed and its settings, and every result and read naming
 * what it is of by text.
 */
function formRules(content: WorkflowContent): BrokenRule[] {
  const keys = Object.keys(lists) as (keyof typeof lists)[];
  const unlisted = keys.filter(key => !Array.isArray(content[key]));
  if (unlisted.length > 0) {
    return unlisted.map(key => broken(["no list", key], `The workflow lists no ${lists[key]}.`, []));
  }
  const entries = keys.flatMap((key): unknown[] => content[key]);
  if (entries.some(entry => !isRecord(entry) || !isText(entry.id))) {
    return [broken(["no id"], "Something on the workflow has no id.", [])];
  }
  const texts = (entry: object, keys: string[]) => keys.every(key => isText((entry as Record<string, unknown>)[key]));
  return [
    ...content.operations.flatMap(operationForm),
    ...content.results
      .filter(result => !texts(result, ["operation", "port"]))
      .map(result => broken(["form", result.id], "A result names no operation or no port.", [result.id])),
    ...content.reads
      .filter(read => !texts(read, ["operation", "port", "resource"]))
      .map(read => broken(["form", read.id], "A read names no operation, port or resource.", [read.id])),
  ];
}

/**
 * Why a value is not a workflow in the shape the rules read (formRules), as one a client sent may not be: none where it
 * is. What it holds beyond its shape, the other rules check.
 */
export function formProblem(value: unknown): string | undefined {
  return isRecord(value)
    ? formRules(value as unknown as WorkflowContent)[0]?.words
    : "The workflow lists none of its parts.";
}

/** An operation lists its input and output ports, each with an id of text, and has settings. */
function operationForm(operation: OperationNode): BrokenRule[] {
  const parts: Record<string, unknown> = { ...operation };
  const name = (isText(parts.name) && parts.name) || (isText(parts.operatorType) && parts.operatorType) || operation.id;
  const listed = (ports: unknown) => Array.isArray(ports) && ports.every(port => isRecord(port) && isText(port.portID));
  return [
    ...(listed(parts.inputPorts)
      ? []
      : [broken(["form", operation.id, "input"], `${name} lists no input ports.`, [operation.id])]),
    ...(listed(parts.outputPorts)
      ? []
      : [broken(["form", operation.id, "output"], `${name} lists no output ports.`, [operation.id])]),
    ...(isRecord(parts.settings)
      ? []
      : [broken(["form", operation.id, "settings"], `${name} has no settings.`, [operation.id])]),
  ];
}

/** Every node and edge has an id, and no two have the same one. */
function idRules(content: WorkflowContent): BrokenRule[] {
  const ids = [
    content.versions,
    content.externalResources,
    content.results,
    content.resultVersions,
    content.operations,
    content.reads,
    content.notes,
  ].flatMap(part => part.map(node => node.id));
  const twice = [...new Set(ids.filter((id, at) => ids.indexOf(id) !== at))];
  return [
    ...(ids.includes("") ? [broken(["no id"], "Something on the workflow has no id.", [""])] : []),
    ...twice.map(id => broken(["same id", id], `Two things on the workflow are ${id}.`, [id])),
  ];
}

const portNames = { input: /^input-(0|[1-9][0-9]{0,8})$/, output: /^output-(0|[1-9][0-9]{0,8})$/ };

/** Each port of an operation is named for its side and its place there, once. */
function portRules(content: WorkflowContent): BrokenRule[] {
  return content.operations.flatMap(operation =>
    (["input", "output"] as const).flatMap(side => {
      const ids = (side === "input" ? operation.inputPorts : operation.outputPorts).map(port => port.portID);
      const twice = [...new Set(ids.filter((id, at) => ids.indexOf(id) !== at))];
      return [
        ...ids
          .filter(id => !portNames[side].test(id))
          .map(id =>
            broken(
              ["port name", operation.id, id],
              `${nameOf(operation)} has a port ${id}, which is not named ${side}-<place>.`,
              [operation.id]
            )
          ),
        ...twice.map(id =>
          broken(["same port", operation.id, id], `${nameOf(operation)} has two ports ${id}.`, [operation.id])
        ),
      ];
    })
  );
}

/** A result is made by an output port of an operation of the workflow, the only one it makes. */
function resultRules(content: WorkflowContent, operations: Map<string, OperationNode>): BrokenRule[] {
  return content.results.flatMap(result => {
    const maker = operations.get(result.operation);
    if (!maker) {
      return [
        broken(["maker", result.id], "A result is made by an operation that is not on the workflow.", [result.id]),
      ];
    }
    if (!maker.outputPorts.some(port => port.portID === result.port)) {
      return [
        broken(["maker port", result.id], `A result of ${nameOf(maker)} is made by a port it does not have.`, [
          result.id,
        ]),
      ];
    }
    const same = content.results.filter(other => other.operation === maker.id && other.port === result.port);
    if (same.length < 2) return [];
    const words = `Output ${portIndex(result.port).index + 1} of ${nameOf(maker)} makes two results.`;
    return [
      broken(
        ["two results", maker.id, result.port],
        words,
        same.map(each => each.id)
      ),
    ];
  });
}

/** Each output port of an operation makes a result. */
function unmadeRules(content: WorkflowContent): BrokenRule[] {
  return content.operations.flatMap(operation =>
    operation.outputPorts
      .filter(({ portID }) => !content.results.some(made => made.operation === operation.id && made.port === portID))
      .map(({ portID }) =>
        broken(
          ["no result", operation.id, portID],
          `Output ${portIndex(portID).index + 1} of ${nameOf(operation)} makes no result.`,
          [operation.id]
        )
      )
  );
}

/** A read reads a node of the workflow into a port its operation has, which takes what it reads. */
function readRules(content: WorkflowContent, operations: Map<string, OperationNode>): BrokenRule[] {
  return content.reads.flatMap(read => {
    const words = readProblem(content, read, operations.get(read.operation));
    return words === undefined ? [] : [broken(["read", read.id], words, [read.id])];
  });
}

/**
 * Why a read cannot be: of what it reads, a result, a version of one, a version of a dataset or a model or an external
 * resource, and of where it goes.
 */
function readProblem(content: WorkflowContent, read: Read, operation: OperationNode | undefined): string | undefined {
  if (!operation) return "Something is read into an operation that is not on the workflow.";
  const name = nameOf(operation);
  const what = resourceKind(content, read.resource);
  if (what === undefined) return `${name} reads something that is not on the workflow.`;
  const kind = kindOfPort(operation, read.port);
  if (kind === undefined) return `${name} has no port ${read.port}.`;
  const into = portName(operation, read.port);
  switch (kind) {
    case "data":
      return what === "result" || what === "result-version"
        ? undefined
        : `${name} reads only results and versions of results into ${into}.`;
    case "setting":
      return what === "version" ? undefined : `${name} reads a version of a dataset or a model into ${into}.`;
    case "parameter":
      if (what !== "version") return `${name} reads a version of a dataset or a model into ${into}.`;
      return read.file === undefined ? undefined : `${name} reads a whole version into ${into}, not a file of it.`;
    case "code":
      return what === "external-resource" ? undefined : `${name} reads ${into} from an external resource.`;
  }
}

/** A port that takes one read reads one at most: a setting, a parameter, and an input that says so. */
function arityRules(content: WorkflowContent, operations: Map<string, OperationNode>): BrokenRule[] {
  const into = new Map<string, Read[]>();
  for (const read of content.reads) {
    const key = JSON.stringify([read.operation, read.port]);
    into.set(key, [...(into.get(key) ?? []), read]);
  }
  return [...into.values()].flatMap(reads => {
    const [{ operation: id, port }] = reads;
    const operation = operations.get(id);
    if (reads.length < 2 || !operation || !takesOne(operation, port)) return [];
    const words = `${nameOf(operation)} reads one resource into ${portName(operation, port)}.`;
    return [
      broken(
        ["reads one", id, port],
        words,
        reads.map(read => read.id)
      ),
    ];
  });
}

/** What a person calls what a read reads, by the kind of node it is. */
const thingNames = {
  result: "result",
  "result-version": "version of a result",
  version: "version",
  "external-resource": "external resource",
} as const;

/**
 * An operation reads the same thing into a port once: the same resource, with the same file and symbol. One that
 * reads a resource twice, as a self-join does, reads it into two ports.
 */
function twiceRules(content: WorkflowContent, operations: Map<string, OperationNode>): BrokenRule[] {
  const edges = new Map<string, Read[]>();
  for (const read of content.reads) {
    const edge = JSON.stringify([read.operation, read.port, read.resource, read.file ?? null, read.symbol ?? null]);
    edges.set(edge, [...(edges.get(edge) ?? []), read]);
  }
  return [...edges].flatMap(([edge, reads]) => {
    const [read] = reads;
    const operation = operations.get(read.operation);
    const what = resourceKind(content, read.resource);
    // A read that cannot be at all is readRules' to name.
    if (reads.length < 2 || !operation || !what || readProblem(content, read, operation) !== undefined) return [];
    const words = `${nameOf(operation)} reads that ${thingNames[what]} into ${portName(operation, read.port)} already.`;
    return [
      broken(
        ["twice", edge],
        words,
        reads.map(each => each.id)
      ),
    ];
  });
}

/** A cycle of operations in words, by the names they go by, the first again at the end. */
function cycleWords(content: WorkflowContent, cycle: string[]): string {
  const names = cycle.flatMap(id => content.operations.filter(operation => operation.id === id).map(nameOf));
  return `That would close a cycle: ${names.join(" → ")}.`;
}

/**
 * The cycle a read of a resource into an operation closes (rule 5), as a result of that operation, or of one after it,
 * would: the operations around it, the one it is read into first and again at the end. None where it closes none.
 */
function cycleClosedBy(content: WorkflowContent, read: Pick<Read, "resource" | "operation">): string[] | undefined {
  const maker = content.results.find(result => result.id === read.resource)?.operation;
  const path = maker === undefined ? undefined : pathBetween(content, read.operation, maker);
  return path && [...path, read.operation];
}

/**
 * Why a resource cannot be read into an operation whatever the port: the read would close a cycle (rule 5). None
 * where it can be read. A cycle elsewhere, as in a workflow saved so, refuses nothing here.
 */
export function cycleProblem(content: WorkflowContent, resource: string, operation: string): string | undefined {
  const cycle = cycleClosedBy(content, { resource, operation });
  return cycle && cycleWords(content, cycle);
}

/**
 * The cycles a change closes (rule 5): each by a read that is new after it, or that reads anew, from an operation that
 * comes after the one it goes into. A cycle there was before stays, as in a workflow saved so.
 */
function cycleRules(before: WorkflowContent, after: WorkflowContent): BrokenRule[] {
  const was = new Map(before.reads.map(read => [read.id, JSON.stringify(read)]));
  return after.reads
    .filter(read => was.get(read.id) !== JSON.stringify(read))
    .flatMap(read => {
      const cycle = cycleClosedBy(after, read);
      return cycle ? [broken(["cycle", ...new Set(cycle.toSorted())], cycleWords(after, cycle), [read.id])] : [];
    });
}

/** The rules a workflow breaks, each once, by what it is about, in the order the compiler checks them: no cycle. */
export function brokenRules(content: WorkflowContent): BrokenRules {
  const form = formRules(content);
  const operations = form.length > 0 ? undefined : new Map(content.operations.map(each => [each.id, each]));
  const rules = operations
    ? [
        ...idRules(content),
        ...portRules(content),
        ...resultRules(content, operations),
        ...unmadeRules(content),
        ...readRules(content, operations),
        ...arityRules(content, operations),
        ...twiceRules(content, operations),
      ]
    : form;
  const byAbout = new Map<string, BrokenRule>();
  for (const rule of rules) if (!byAbout.has(rule.about)) byAbout.set(rule.about, rule);
  return byAbout;
}

/**
 * The rules a change of a workflow breaks that it did not break before, in the order the compiler checks them: none
 * for a change that breaks none. A rule that was broken before, as by a workflow saved so, refuses nothing, also where
 * it reads otherwise after the change, as when an operation it names was renamed. What the workflow breaks before and
 * after may be given, where it is known already.
 */
export function newlyBroken(
  before: WorkflowContent,
  after: WorkflowContent,
  brokenBefore: BrokenRules = brokenRules(before),
  brokenAfter: BrokenRules = brokenRules(after)
): BrokenRule[] {
  const anew = [...brokenAfter.values()].filter(rule => !brokenBefore.has(rule.about));
  // A cycle is found by the reads, which the form rules say are in the shape it is read from.
  const formed = formRules(before).length === 0 && formRules(after).length === 0;
  return formed ? [...anew, ...cycleRules(before, after)] : anew;
}

/** Why a change of a workflow is refused: the first rule it breaks anew (newlyBroken). None for one that breaks none. */
export function changeProblem(before: WorkflowContent, after: WorkflowContent): string | undefined {
  return newlyBroken(before, after)[0]?.words;
}
