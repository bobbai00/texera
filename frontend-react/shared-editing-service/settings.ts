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

// The settings of an operation as an agent writes them (WrittenOperation in api/catalog/kinds/workflow.tsp): what its
// operator type asks for, without what is read into it instead, and what is wrong with those a batch gives.

import type { JsonSchema, OperatorSchema } from "@/lib/workflow/operator-schema";
import { parameterPort, settingPort } from "@/lib/workflow/model";
import { hiddenKeys, resolve, versionSettings } from "@/lib/workflow/property-schema";
import { keptParameters, udfParametersProperty } from "@/lib/workflow/resources";
import { settingProblems } from "@/lib/workflow/validation";

/** Whether a setting or a parameter holds a value of its own: neither none nor empty text, as the compiler reads it. */
export const holdsValue = (value: unknown): boolean => value !== undefined && value !== null && value !== "";

/** The settings of an operator type that a version, or a file of one, is read into. */
export const readSettingsOf = ({ jsonSchema }: OperatorSchema): string[] =>
  versionSettings.filter(key => key in (jsonSchema.properties ?? {}));

/** What a setting's schema says to the app's form alone: where the setting stands, and how it is filled in. */
const formKeywords = new Set([
  "propertyOrder",
  "props",
  "templateOptions",
  "options",
  "widget",
  "autofill",
  "autofillAttributeOnPort",
  "attributeTypeRules",
  "enable-presets",
  "dependOn",
  "noLoopVariable",
]);

/** The settings an operation of a type is given: each by its key with its JSON schema, and those it cannot do without. */
export interface WrittenSettings {
  settings: Record<string, JsonSchema>;
  required: string[];
}

/** The settings of an operator type that are written: not those that a version is read into, nor those nobody sees. */
export function writtenSettings(schema: OperatorSchema): WrittenSettings {
  const { jsonSchema } = schema;
  const isWritten = (key: string) => !hiddenKeys.has(key) && !readSettingsOf(schema).includes(key);
  return {
    settings: Object.fromEntries(
      Object.entries(jsonSchema.properties ?? {})
        .filter(([key]) => isWritten(key))
        .map(([key, property]) => [key, inlined(property, jsonSchema) as JsonSchema])
    ),
    required: (jsonSchema.required ?? []).filter(isWritten),
  };
}

/** A part of a schema with the definitions it refers to in their places, and without what is the form's. */
function inlined(part: unknown, root: JsonSchema): unknown {
  if (Array.isArray(part)) return part.map(each => inlined(each, root));
  if (typeof part !== "object" || part === null) return part;
  return Object.fromEntries(
    Object.entries(resolve(part as JsonSchema, root))
      .filter(([keyword]) => !formKeywords.has(keyword))
      .map(([keyword, value]) => [keyword, inlined(value, root)])
  );
}

/**
 * What is wrong with the settings of an operation, one line each: what its type does not take, and a value where a
 * version is read instead, which the compiler would refuse. A setting that is missing is not wrong: the operation is
 * not complete without it, which is its problem (workflowProblems).
 */
export function wrongSettings(schema: OperatorSchema, settings: Record<string, unknown>): string[] {
  const readInto = readSettingsOf(schema);
  const notTaken = Object.entries(settingProblems(schema.jsonSchema, settings)).filter(([place]) => {
    const [key] = place.split(".");
    return key in settings && !readInto.includes(key);
  });
  const wrong: string[] = [];
  if (notTaken.length > 0) {
    const said = notTaken.map(([place, why]) => `${place} ${why}`).join("; ");
    wrong.push(
      `has settings that ${schema.operatorType} does not take: ${said}. get_operator_schemas gives its settings.`
    );
  }
  for (const key of readInto.filter(each => holdsValue(settings[each]))) {
    wrong.push(`gives ${key} a value. It is read into ${settingPort(key)} instead: leave ${key} out of the settings.`);
  }
  for (const { attribute, inputType, value } of keptParameters(settings[udfParametersProperty])) {
    if (inputType === undefined || !holdsValue(value)) continue;
    const name = attribute.attributeName;
    wrong.push(
      `gives the parameter ${name} a value. A version is read into ${parameterPort(name)} instead: leave its value ` +
        'empty ("").'
    );
  }
  return wrong;
}
