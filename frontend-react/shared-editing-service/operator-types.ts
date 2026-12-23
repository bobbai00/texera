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

// What an operation can be (api/catalog/kinds/workflow.tsp): every operator type with what it does, and the settings
// and the ports of the types asked for. They are the deployment's, and nobody's own.
//
//   GET /operator-types                           -> OperatorTypeList
//   GET /operator-schemas?operatorTypes=<type>    -> OperatorTypeSchemaList, each type asked for by a parameter

import type { OperatorTypeList, OperatorTypeSchema, OperatorTypeSchemaList } from "@/lib/contract/gen/types.gen";
import { settingPort } from "@/lib/workflow/model";
import type { OperatorSchema } from "@/lib/workflow/operator-schema";
import { fileSetting } from "@/lib/workflow/resources";
import { type ApiContext, type ApiRequest, Refusal } from "./http";
import { readSettingsOf, writtenSettings } from "./settings";

const typesPath = "/operator-types";
const schemasPath = "/operator-schemas";

/** The most types whose settings one request reads: those of all of them are more than an agent can use. */
const mostTypes = 20;

/** Whether a request is one for the operator types. */
export function isOperatorTypeRequest(path: string): boolean {
  return path === typesPath || path === schemasPath;
}

/** Answers a request for the operator types. */
export async function answerOperatorTypeRequest(
  { method, path, query }: ApiRequest,
  { backend }: ApiContext
): Promise<OperatorTypeList | OperatorTypeSchemaList> {
  if (method !== "GET") throw new Refusal(405, `${method} is not done here.`);
  const schemas = await backend.operatorTypes();
  if (path === typesPath) {
    const items = [...schemas.values()].map(({ operatorType, additionalMetadata }) => ({
      operatorType,
      name: additionalMetadata.userFriendlyName,
      description: descriptionOf(additionalMetadata),
    }));
    return { items: items.toSorted((one, other) => one.operatorType.localeCompare(other.operatorType)) };
  }
  const asked = [...new Set(new URLSearchParams(query).getAll("operatorTypes"))];
  if (asked.length === 0 || asked.length > mostTypes) {
    throw new Refusal(400, `Name the operator types whose settings to read, from 1 to ${mostTypes}.`);
  }
  const unknown = asked.filter(type => !schemas.has(type));
  if (unknown.length > 0) {
    throw new Refusal(
      404,
      `No such operator types: ${unknown.join(", ")}. list_operator_types names the types that exist.`
    );
  }
  return { items: asked.map(type => typeSchemaOf(schemas.get(type)!)) };
}

/** What an operation of a type does, in one line. */
const descriptionOf = ({ operatorDescription, userFriendlyName }: OperatorSchema["additionalMetadata"]) =>
  (operatorDescription ?? userFriendlyName).replace(/\s+/g, " ").trim();

function typeSchemaOf(schema: OperatorSchema): OperatorTypeSchema {
  const { operatorType, additionalMetadata } = schema;
  return {
    operatorType,
    description: descriptionOf(additionalMetadata),
    ...writtenSettings(schema),
    ports: portsOf(schema),
  };
}

/** The ports of an operator type that reads go into, each with what it reads. */
function portsOf(schema: OperatorSchema): Record<string, string> {
  const ports: Record<string, string> = {};
  schema.additionalMetadata.inputPorts.forEach(({ displayName, disallowMultiLinks }, index) => {
    const called = displayName ? ` (${displayName})` : "";
    ports[`input-${index}`] = `reads ${disallowMultiLinks ? "one result" : "results"}${called}`;
  });
  for (const key of readSettingsOf(schema)) {
    ports[settingPort(key)] =
      key === fileSetting(schema)
        ? "reads the file it loads: a file of a version of a dataset or a model, by rid, vno and file"
        : "reads a whole version of a dataset, by rid and vno";
  }
  return ports;
}
