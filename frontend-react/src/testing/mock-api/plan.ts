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

// The plan the mock services make of a workflow, as the compiling service makes the engine's (WorkflowToPlan.scala):
// each operation that is not disabled becomes an operator, its settings beside its id and type, and the settings that
// reads fill filled with the path of the version read, the file after it; each read of a result into a data port
// becomes a link from the port that makes the result; and an operation whose result is kept has its output viewed. A
// setting that names a file or a version is refused where it holds a path of its own, as the compiler refuses it. The
// mock engine computes what such a plan puts out (engine.ts).

import { kindOfPort, portIndex, portSetting, type VersionNode, type WorkflowContent } from "@/lib/workflow/model";
import { keptParameters } from "@/lib/workflow/resources";
import { udfParametersProperty } from "@/lib/workflow/udf-parameters";
import type { MockDb } from "./index";

export interface PortIdentity {
  id: number;
  internal: boolean;
}

export interface LogicalLink {
  fromOpId: string;
  fromPortId: PortIdentity;
  toOpId: string;
  toPortId: PortIdentity;
}

export interface LogicalPlan {
  operators: Record<string, unknown>[];
  links: LogicalLink[];
  /** The operators whose output an execution keeps for viewing. */
  opsToViewResult: string[];
}

/** A workflow the compiler refuses, and why. */
export class WorkflowRefused extends Error {}

/** The settings the compiler fills from reads alone (WorkflowToPlan.scala): a file, and a version of a dataset. */
const readSettings = ["fileName", "datasetVersionPath"];

/**
 * The path of each version node of a workflow, by its id, as the File Service names it: "/dataset/<owner's email>/
 * <name>/<version's name>". A version the mock does not have has none.
 */
export function versionPathsOf(db: MockDb, workflow: Pick<WorkflowContent, "versions">): Record<string, string> {
  const paths: Record<string, string> = {};
  for (const node of workflow.versions) {
    const path = versionPath(db, node);
    if (path) paths[node.id] = path;
  }
  return paths;
}

function versionPath(db: MockDb, { rid, vno }: Pick<VersionNode, "rid" | "vno">): string | undefined {
  const dataset = db.datasets.find(each => each.did === rid);
  const model = db.models.find(each => each.mid === rid);
  const kind = dataset ? "dataset" : model ? "model" : undefined;
  const resource = dataset ?? model;
  const owner = db.resources.find(each => each.id === rid)?.ownerUid;
  const email = db.users.find(user => user.uid === owner)?.email;
  const version = resource?.versions[vno - 1];
  return kind && resource && email && version ? `/${kind}/${email}/${resource.name}/${version.name}` : undefined;
}

/**
 * The plan of a workflow, with each version read by its path in `paths`. Up to a result, `target`, only what its
 * operation needs, which views the result too.
 *
 * @throws WorkflowRefused where a setting that a read fills holds a path of its own, or a read is of a version the
 *         mock does not have
 */
export function planOf(workflow: WorkflowContent, target?: string, paths: Record<string, string> = {}): LogicalPlan {
  const executed = workflow.operations.filter(operation => operation.disabled !== true);
  const ids = new Set(executed.map(operation => operation.id));
  const results = new Map(workflow.results.map(result => [result.id, result]));
  const links = workflow.reads.flatMap(read => {
    const made = results.get(read.resource);
    const into = workflow.operations.find(operation => operation.id === read.operation);
    if (!made || !into || !ids.has(made.operation) || !ids.has(read.operation)) return [];
    if (kindOfPort(into, read.port) !== "data") return [];
    return [
      {
        fromOpId: made.operation,
        fromPortId: { id: portIndex(made.port).index, internal: false },
        toOpId: read.operation,
        toPortId: { id: portIndex(read.port).index, internal: false },
      },
    ];
  });
  const viewed = executed
    .map(operation => operation.id)
    .filter(id => workflow.results.some(result => result.operation === id && result.kept));
  const whole: LogicalPlan = {
    operators: executed.map(operation => ({
      ...settingsOf(workflow, operation.id, operation.settings, paths),
      operatorID: operation.id,
      operatorType: operation.operatorType,
      inputPorts: operation.inputPorts,
      outputPorts: operation.outputPorts,
    })),
    links,
    opsToViewResult: viewed,
  };
  const maker = target === undefined ? undefined : results.get(target)?.operation;
  if (maker === undefined || !ids.has(maker)) return whole;
  const needed = new Set<string>();
  const visit = (id: string) => {
    if (needed.has(id)) return;
    needed.add(id);
    for (const link of links) if (link.toOpId === id) visit(link.fromOpId);
  };
  visit(maker);
  return {
    operators: whole.operators.filter(operator => needed.has(operator.operatorID as string)),
    links: links.filter(link => needed.has(link.toOpId)),
    opsToViewResult: [...new Set([...viewed.filter(id => needed.has(id)), maker])],
  };
}

/** An operation's settings with those that reads fill filled: a setting with the version's path and the file in it. */
function settingsOf(
  workflow: WorkflowContent,
  operation: string,
  settings: Record<string, unknown>,
  paths: Record<string, string>
): Record<string, unknown> {
  for (const key of readSettings) {
    if (typeof settings[key] === "string" && settings[key] !== "") {
      throw new WorkflowRefused(`Setting ${key} of operation ${operation} holds a path: a version is read into it.`);
    }
  }
  const parameters = keptParameters(settings[udfParametersProperty]);
  if (parameters.some(parameter => parameter.inputType && parameter.value !== "")) {
    throw new WorkflowRefused(`A parameter of operation ${operation} holds a path: a version is read into it.`);
  }
  const filled: Record<string, unknown> = { ...settings };
  for (const read of workflow.reads.filter(each => each.operation === operation)) {
    const key = portSetting(read.port);
    const path = paths[read.resource];
    if (key === undefined || !workflow.versions.some(node => node.id === read.resource)) continue;
    if (path === undefined) throw new WorkflowRefused(`Operation ${operation} reads a version that is not there.`);
    if (read.port.startsWith("setting:")) filled[key] = read.file ? `${path}/${read.file}` : path;
    else {
      filled[udfParametersProperty] = keptParameters(filled[udfParametersProperty]).map(parameter =>
        parameter.attribute.attributeName === key ? { ...parameter, value: path } : parameter
      );
    }
  }
  return filled;
}
