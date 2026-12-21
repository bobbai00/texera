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

// Whether an operation can be executed as it is: its settings fit its type's schema, with what is read into them,
// every input port reads a result, and every column it names arrives at it. The canvas marks the operations that
// cannot, and an execution is not started while there is one.

import Ajv, { type ValidateFunction } from "ajv";
import type { PortSchemas } from "./compilation";
import { kindOfPort, type OperationNode, portSetting, type WorkflowContent } from "./model";
import type { JsonSchema, OperatorSchema } from "./operator-schema";
import { missingColumn } from "./property-schema";
import { keptParameters } from "./resources";
import { udfParametersProperty } from "./udf-parameters";

// The schemas carry keywords of Texera's own, which a strict validator would refuse.
const ajv = new Ajv({ strict: false });
const validators = new WeakMap<JsonSchema, ValidateFunction>();

/** Why each operation that cannot be executed cannot, by its id. Disabled ones are not executed, so not checked. */
export function operatorProblems(
  content: WorkflowContent,
  schemas: Map<string, OperatorSchema>
): Record<string, string> {
  const problems: Record<string, string> = {};
  for (const operation of content.operations) {
    if (operation.disabled) continue;
    const schema = schemas.get(operation.operatorType);
    if (!schema) {
      problems[operation.id] = `This server has no operator type ${operation.operatorType}.`;
      continue;
    }
    const read = new Set(content.reads.filter(each => each.operation === operation.id).map(each => each.port));
    const problem = propertyProblem(schema.jsonSchema, withReads(operation, read));
    if (problem) problems[operation.id] = problem;
    else if (operation.inputPorts.some(port => !read.has(port.portID))) {
      problems[operation.id] = "An input reads nothing.";
    }
  }
  return problems;
}

/**
 * An operation's settings as the compiler fills them from what is read into them: each setting and parameter a
 * version is read into holds something, which is all a schema asks of it here.
 */
function withReads(operation: OperationNode, read: Set<string>): Record<string, unknown> {
  const settings = { ...operation.settings };
  for (const port of read) {
    const key = portSetting(port);
    if (key === undefined) continue;
    if (kindOfPort(operation, port) === "setting") settings[key] = port;
    else {
      settings[udfParametersProperty] = keptParameters(settings[udfParametersProperty]).map(parameter =>
        parameter.attribute.attributeName === key ? { ...parameter, value: port } : parameter
      );
    }
  }
  return settings;
}

/**
 * The operations that name a column their input does not have, such as one that was renamed in the operation
 * before. The compiling service does not say so; the execution would fail on it.
 */
export function columnProblems(
  content: WorkflowContent,
  schemas: Map<string, OperatorSchema>,
  inputSchemas: PortSchemas
): Record<string, string> {
  const problems: Record<string, string> = {};
  for (const operation of content.operations) {
    const schema = schemas.get(operation.operatorType)?.jsonSchema;
    if (!schema || operation.disabled) continue;
    const column = missingColumn(schema, schema, operation.settings, inputSchemas[operation.id] ?? []);
    if (column !== undefined) problems[operation.id] = `The input has no column "${column}".`;
  }
  return problems;
}

/** What is wrong with the first property that does not fit the schema, named as the form names it. */
function propertyProblem(schema: JsonSchema, properties: Record<string, unknown>): string | undefined {
  let validate = validators.get(schema);
  if (!validate) {
    validate = ajv.compile(schema);
    validators.set(schema, validate);
  }
  if (validate(properties)) return undefined;
  const [error] = validate.errors ?? [];
  const missing =
    error.keyword === "required" ? (error.params as { missingProperty: string }).missingProperty : undefined;
  const key = missing ?? error.instancePath.split("/")[1] ?? "";
  const title = schema.properties?.[key]?.title ?? key;
  if (missing) return `${title} is not set.`;
  return title ? `${title} ${error.message ?? "is not valid"}.` : "Some settings are not valid.";
}
