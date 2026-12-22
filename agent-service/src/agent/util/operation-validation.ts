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

// Whether an operation can be executed as it is: its settings are those of its type, each data port reads what it
// takes, and each setting and parameter that a version is read into reads one and holds no value of its own, which the
// compiler would refuse. Problems are named by the setting or the port they are of.

import type { OperationNode, Validation, WorkflowContent } from "../../types/workflow";
import { isExecuted, makerOf, readFrom, readsInto } from "./workflow-graph";
import { fileSetting, parameterPort, settingPort, versionParametersOf, type VersionParameter } from "./operation-ports";
import {
  formatCompactSchemaForError,
  formatValidationErrors,
  type CompactOperatorSchema,
  type WorkflowSystemMetadata,
} from "./workflow-system-metadata";

/** Whether a setting or a parameter holds a value of its own: neither none nor empty text, as the compiler reads it. */
export const holdsValue = (value: unknown): boolean => value !== undefined && value !== null && value !== "";

/**
 * The settings and the parameters of an operation that hold a value where a version is read into them instead, each
 * by its port, with why.
 */
export function heldValues(settings: Record<string, unknown>, readSettings: readonly string[]): Record<string, string> {
  const held: Record<string, string> = {};
  for (const key of readSettings.filter(key => holdsValue(settings[key]))) {
    held[key] =
      `holds a value of its own. A ${key === fileSetting ? "file of a version" : "version"} is read into ` +
      `${settingPort(key)} instead: leave ${key} out of the settings.`;
  }
  for (const { name } of versionParametersOf(settings).filter((each: VersionParameter) => holdsValue(each.value))) {
    held[name] =
      `holds a value of its own. A version is read into ${parameterPort(name)} instead: leave the parameter's ` +
      'value empty ("").';
  }
  return held;
}

/**
 * The settings of an operation as its type's schema checks them, with the settings a version is read into left out
 * of the check: the compiler fills those in.
 */
export function settingProblems(
  metadataStore: WorkflowSystemMetadata,
  operatorType: string,
  settings: Record<string, unknown>
): Record<string, string> {
  const validation = metadataStore.validateOperatorProperties(operatorType, settings);
  if (validation.isValid) return {};
  const filled = new Set(metadataStore.getReadSettings(operatorType));
  return Object.fromEntries(Object.entries(validation.messages).filter(([key]) => !filled.has(key)));
}

/** The settings of an operator type that are written, as its compact schema gives them: those a version is read into left out. */
export function writtenSettings(
  metadataStore: WorkflowSystemMetadata,
  operatorType: string
): CompactOperatorSchema | null {
  const schema = metadataStore.getCompactSchema(operatorType);
  if (!schema) return null;
  const filled = new Set(metadataStore.getReadSettings(operatorType));
  return {
    required: schema.required.filter(key => !filled.has(key)),
    properties: Object.fromEntries(Object.entries(schema.properties).filter(([key]) => !filled.has(key))),
  };
}

/** Why the settings of an operation cannot be those of its type, in words, with the settings the type expects. */
export function invalidSettings(
  metadataStore: WorkflowSystemMetadata,
  operatorType: string,
  problems: Record<string, string>
): string {
  const expected = writtenSettings(metadataStore, operatorType);
  return (
    `invalid settings for "${operatorType}": ${formatValidationErrors({ isValid: false, messages: problems })}.` +
    (expected ? ` Expected: ${formatCompactSchemaForError(expected)}.` : "")
  );
}

/**
 * Why a data port reads nothing that an execution gives: nothing is read into it, or only the results of disabled
 * operations, which an execution leaves out. The agent cannot enable an operation; the person can.
 */
function nothingRead(content: WorkflowContent, operationId: string, port: string): string {
  // Called only where no read into the port is executed, so whatever makes what it reads is disabled.
  const disabled = readFrom(content, operationId, port);
  if (disabled.length === 0) return "reads no result. Read the result it is to take into it.";
  return (
    `reads only results of disabled operations, which an execution leaves out: ${disabled.join(", ")}. Read ` +
    `another result into it, or ask the person to enable ${disabled.length === 1 ? "it" : "them"}.`
  );
}

/**
 * The ports of an operation that read less or more than they take, each with why.
 *
 * @param neededSettings the settings of its type that a version is read into and that the type requires
 */
function portProblems(
  content: WorkflowContent,
  operation: OperationNode,
  neededSettings: readonly string[]
): Record<string, string> {
  const problems: Record<string, string> = {};
  // A result of a disabled operation is read as nothing: the compiler leaves out the operation and what it gives.
  const executed = new Set(content.operations.filter(isExecuted).map(each => each.id));
  const count = (port: string) =>
    readsInto(content, operation.id, port).filter(read => {
      const maker = makerOf(content, read.resource);
      return maker === undefined || executed.has(maker);
    }).length;
  for (const port of operation.inputPorts) {
    const reads = count(port.portID);
    if (reads === 0) problems[port.portID] = nothingRead(content, operation.id, port.portID);
    else if (port.disallowMultiInputs === true && reads > 1) {
      problems[port.portID] = `takes one result, and reads ${reads}.`;
    }
  }
  for (const key of neededSettings) {
    if (count(settingPort(key)) === 0) {
      problems[settingPort(key)] =
        key === fileSetting
          ? "reads no file. Read a file of a dataset's or a model's version into it."
          : "reads no version. Read a version of a dataset into it.";
    }
  }
  for (const { name, inputType } of versionParametersOf(operation.settings)) {
    if (count(parameterPort(name)) === 0) {
      problems[parameterPort(name)] = `reads no version. Read a version of a ${inputType} into it.`;
    }
  }
  return problems;
}

/** What stops an operation from being executed as it is, by the setting or the port each problem is of. */
export function validateOperation(
  content: WorkflowContent,
  operation: OperationNode,
  metadataStore: WorkflowSystemMetadata
): Validation {
  const readSettings = metadataStore.getReadSettings(operation.operatorType);
  const required = new Set(metadataStore.getSchema(operation.operatorType)?.required ?? []);
  const messages = {
    ...settingProblems(metadataStore, operation.operatorType, operation.settings),
    ...heldValues(operation.settings, readSettings),
    ...portProblems(
      content,
      operation,
      readSettings.filter(key => required.has(key))
    ),
  };
  return Object.keys(messages).length === 0 ? { isValid: true } : { isValid: false, messages };
}
