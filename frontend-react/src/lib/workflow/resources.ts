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

// The ports of an operation that read resources other than results (design/workflow-graph.md, rule 4): a setting that
// names a file of a version or a version, as a scan's file does, a UDF parameter that takes a version, and the code,
// which is read from the external resources it was made from. A setting is such a port because of the kind of setting
// it is (property-schema.ts), and a parameter because the UDF's code says it takes a version (udf-parameters.ts). The
// compiler fills each from what is read into it, and refuses one that holds a path of its own.

import { codeLanguage } from "./code";
import { codePort, type OperationNode, parameterPort, settingPort } from "./model";
import type { OperatorSchema } from "./operator-schema";
import { fieldKind, fieldLabel, visibleFields } from "./property-schema";
import { type UdfParameter, udfParametersProperty } from "./udf-parameters";

/** A port of an operation that reads something other than a result. */
export interface ResourcePort {
  /** The port, as a read names it: `setting:fileName`, `parameter:<name>`, `code`. */
  port: string;
  /** What a person calls it: the setting's label, the parameter's name, or "Code". */
  label: string;
  /** What it reads: a file of a version, a whole version, or the external resources the code came from. */
  reads: "file" | "version" | "external-resource";
}

/**
 * The ports of an operation that read versions or external resources, in the order of its settings: each setting
 * that names a file or a version, each of its UDF's parameters that takes a version, and its code, for an operation
 * written as code.
 */
export function resourcePortsOf(operation: OperationNode, schema: OperatorSchema): ResourcePort[] {
  const root = schema.jsonSchema;
  const ports: ResourcePort[] = [];
  for (const field of visibleFields(root, root, operation.settings)) {
    const kind = fieldKind(field);
    if (kind === "datasetFile" || kind === "datasetVersion") {
      ports.push({
        port: settingPort(field.key),
        label: fieldLabel(field),
        reads: kind === "datasetFile" ? "file" : "version",
      });
    }
  }
  for (const parameter of keptParameters(operation.settings[udfParametersProperty])) {
    if (!parameter.inputType) continue;
    const name = parameter.attribute.attributeName;
    ports.push({ port: parameterPort(name), label: name, reads: "version" });
  }
  if (codeLanguage(operation.operatorType)) ports.push({ port: codePort, label: "Code", reads: "external-resource" });
  return ports;
}

/**
 * Whether a setting of an operation is read from the graph rather than set in its form: a setting that names a file
 * or a version, which a read fills.
 */
export function readSetting(field: Parameters<typeof fieldKind>[0]): boolean {
  const kind = fieldKind(field);
  return kind === "datasetFile" || kind === "datasetVersion";
}

/**
 * The setting of an operator type that names the file it reads, as a scan's does: the first of its settings that a new
 * operation of the type shows. None for a type that reads no file.
 */
export function fileSetting(schema: OperatorSchema): string | undefined {
  const root = schema.jsonSchema;
  return visibleFields(root, root, {}).find(field => fieldKind(field) === "datasetFile")?.key;
}

/**
 * The input types of a parameter that take a version of a resource, as the backend's contract has them
 * (common/workflow-operator/src/main/resources/udf/ui-parameter-types.json).
 */
const resourceInputTypes = new Set<unknown>(["dataset", "model"]);

/**
 * A UDF's parameters as they are kept, those kept as parameters are: each by its name, with a value of text, and
 * taking a version of a resource only where its input type names a kind of resource exactly, as the backend reads it
 * (UiUdfParameterContract): another input type takes none.
 */
export function keptParameters(parameters: unknown): UdfParameter[] {
  return (Array.isArray(parameters) ? (parameters as unknown[]) : []).flatMap(parameter => {
    const { attribute, value, inputType } = (parameter ?? {}) as Partial<UdfParameter>;
    if (typeof attribute?.attributeName !== "string" || attribute.attributeName === "" || typeof value !== "string") {
      return [];
    }
    return [{ attribute, value, ...(resourceInputTypes.has(inputType) && { inputType }) }];
  });
}
