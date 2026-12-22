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

// The ports of an operation that reads go into (design/workflow-graph.md), named as a read names them, as the app
// (frontend-react/src/lib/workflow/model.ts) and the compiler's WorkflowGraph.kindOfPort name them:
//   input-0                       a data port: it reads results, one at most where the operator type says so
//   setting:fileName              a setting that names a file of a version, as a scan's file: one version and the file
//   setting:datasetVersionPath    a setting that names a whole version, as a file lister's: one version
//   parameter:<name>              a UDF's parameter that takes a version of a dataset or of a model: one version
//   code                          the code the operation does the work of, which any operation may read: files of
//                                 external resources, one read for each file
// A setting or a parameter that a version is read into holds no value of its own: the compiler fills it from the read,
// and refuses one that holds a path. A port reads each thing once: the same resource, with the same file and symbol,
// is never read into it twice.

import type { OperationNode } from "../../types/workflow";

/** What a port of an operation takes. */
export type PortKind = "data" | "setting" | "parameter" | "code";

const settingPrefix = "setting:";
const parameterPrefix = "parameter:";
export const codePort = "code";

/** The port of a setting that names a file or a version, as a scan's file: `setting:fileName`. */
export const settingPort = (key: string) => `${settingPrefix}${key}`;

/** The port of a UDF's parameter that takes a version: `parameter:<its name>`. */
export const parameterPort = (name: string) => `${parameterPrefix}${name}`;

/** The setting that names the file of a version that a scan reads. */
export const fileSetting = "fileName";
/** The setting that names the version a file lister lists. */
const versionSetting = "datasetVersionPath";

/** The setting of a UDF that holds its parameters, each by its name (udf-parameters.ts in the app). */
const udfParametersProperty = "uiParameters";

/** A port of an operation that reads go into. */
export interface OperationPort {
  /** The port, as a read names it. */
  id: string;
  kind: PortKind;
  /** Whether it takes one read at most. */
  takesOne: boolean;
  /** Whether a read into it names a file of what it reads: of a version for a scan's file, or of the code's source. */
  readsFile: boolean;
}

/** A UDF's parameter that takes a version of a dataset or of a model, with the value it holds. */
export interface VersionParameter {
  name: string;
  inputType: "dataset" | "model";
  value: unknown;
}

/** The settings of an operator type that a version is read into, of those its schema has, by their keys. */
export function readSettingsOf(schemaProperties: Record<string, unknown> | undefined): string[] {
  return [fileSetting, versionSetting].filter(key => schemaProperties !== undefined && key in schemaProperties);
}

/** The parameters among a UDF's settings that take a version, in their order: none for another operator. */
export function versionParametersOf(settings: Record<string, unknown>): VersionParameter[] {
  const parameters = settings[udfParametersProperty];
  if (!Array.isArray(parameters)) return [];
  return parameters.flatMap((parameter: unknown): VersionParameter[] => {
    const { attribute, inputType, value } = (parameter ?? {}) as {
      attribute?: { attributeName?: unknown };
      inputType?: unknown;
      value?: unknown;
    };
    const name = attribute?.attributeName;
    if (typeof name !== "string" || name === "" || (inputType !== "dataset" && inputType !== "model")) return [];
    return [{ name, inputType, value }];
  });
}

/**
 * The ports of an operation: its data ports, then each setting a version is read into, each parameter that takes a
 * version, and its code.
 *
 * @param readSettings the settings of its operator type that a version is read into (readSettingsOf)
 */
export function portsOf(operation: OperationNode, readSettings: readonly string[]): OperationPort[] {
  return [
    ...operation.inputPorts.map(port => ({
      id: port.portID,
      kind: "data" as const,
      takesOne: port.disallowMultiInputs === true,
      readsFile: false,
    })),
    ...readSettings.map(key => ({
      id: settingPort(key),
      kind: "setting" as const,
      takesOne: true,
      readsFile: key === fileSetting,
    })),
    ...versionParametersOf(operation.settings).map(({ name }) => ({
      id: parameterPort(name),
      kind: "parameter" as const,
      takesOne: true,
      readsFile: false,
    })),
    { id: codePort, kind: "code" as const, takesOne: false, readsFile: true },
  ];
}
