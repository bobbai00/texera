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

import Ajv, { type ValidateFunction } from "ajv";
import type { OperatorJsonSchema } from "../../api/backend-api";
import type { OperationNode, Port } from "../../types/workflow";
import type { WorkflowSystemMetadata } from "./workflow-system-metadata";

// Fills a type's defaults into the settings of a new operation, as the app's newOperator does. Each schema is compiled
// once: Ajv keeps every schema it compiles for as long as it lives.
const ajv = new Ajv({ useDefaults: true, strict: false });
const fillers = new WeakMap<OperatorJsonSchema, ValidateFunction>();

function fillerOf(schema: OperatorJsonSchema): ValidateFunction {
  let filler = fillers.get(schema);
  if (!filler) {
    // Without its $id, so that a schema read again, as another object of the same id, is compiled as well.
    const { $id: _id, ...unnamed } = schema;
    filler = ajv.compile(unnamed);
    fillers.set(schema, filler);
  }
  return filler;
}

/**
 * A new operation of an operator type, as the app makes one (operator-schema.ts): the type's version, its settings
 * at their defaults, and the ports the type has. A setting that a read fills in is left out, so that no path is
 * written in the settings. It is placed where it is put on the workflow.
 *
 * @throws when the operator type is not one the metadata has
 */
export function newOperation(
  metadataStore: WorkflowSystemMetadata,
  operatorType: string,
  id: string,
  name?: string
): OperationNode {
  const schema = metadataStore.getSchema(operatorType);
  const additionalMetadata = metadataStore.getAdditionalMetadata(operatorType);
  if (!schema || !additionalMetadata) throw new Error(`There is no operator type ${operatorType}.`);

  const settings: Record<string, unknown> = {};
  fillerOf(schema)(settings);
  for (const key of metadataStore.getReadSettings(operatorType)) delete settings[key];

  const port = (side: "input" | "output", index: number, displayName?: string, single = false): Port => ({
    portID: `${side}-${index}`,
    displayName: displayName ?? "",
    disallowMultiInputs: single,
    isDynamicPort: false,
  });
  return {
    id,
    operatorType,
    operatorVersion: metadataStore.getOperatorVersion(operatorType) ?? "",
    name: name ?? additionalMetadata.userFriendlyName,
    settings,
    inputPorts: additionalMetadata.inputPorts.map((info, index) =>
      port("input", index, info.displayName, info.disallowMultiLinks === true)
    ),
    outputPorts: additionalMetadata.outputPorts.map((info, index) => port("output", index, info.displayName)),
    position: { x: 0, y: 0 },
  };
}
