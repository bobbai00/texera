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

// How a value of a workflow reads in a short line, as in what a version changed: in the words a person would use, by
// its field of the form where it has one. A list of conditions reads as it is written, a delimiter that cannot be seen
// by its name, and a password is never shown (valueText).

import { delimiterPresets } from "./delimiter";
import type { JsonSchema } from "./operator-schema";
import { delimiterMode, fieldKind, type PropertyField, resolve, visibleFields } from "./property-schema";

/** The field a value is read by: its key and its schema, which say what kind of value it is. */
type ValueField = Pick<PropertyField, "key" | "schema">;

/** No field: a value read by it reads as any other. */
const anyValue: ValueField = { key: "", schema: {} };

/**
 * A value as it reads in a short line, read by its field where it has one: text as it is, a number as it is written, a
 * switch as yes or no, the items of a list one after another, and the values of a group side by side; "not set" for no
 * value, and a password as set or not set. A long one is shortened.
 */
export function valueText(value: unknown, field: ValueField = anyValue, root: JsonSchema = {}): string {
  if (fieldKind(field) === "password") return isEmpty(value) ? "not set" : "set";
  return shortened(words(value, field, root)) || "not set";
}

/**
 * A value that changed, as it read before and as it reads after, each as valueText reads it. Two that read alike, as
 * an empty list and a list of one empty row do, read as JSON writes them, so that what changed shows; a password
 * reads as set or not set all the same.
 */
export function changeTexts(
  before: unknown,
  after: unknown,
  field: ValueField = anyValue,
  root: JsonSchema = {}
): [string, string] {
  const texts: [string, string] = [valueText(before, field, root), valueText(after, field, root)];
  if (texts[0] !== texts[1] || fieldKind(field) === "password") return texts;
  return [writtenText(before), writtenText(after)];
}

/** A value in words, read as its field's schema says where it says something. "" when the value says nothing. */
function words(value: unknown, field: ValueField, root: JsonSchema): string {
  if (isEmpty(value)) return "";
  if (Array.isArray(value)) {
    const item = { key: field.key, schema: resolve(field.schema.items ?? {}, root) };
    return value
      .map(each => words(each, item, root))
      .filter(Boolean)
      .join(", ");
  }
  if (typeof value === "object") {
    const group = value as Record<string, unknown>;
    // The values side by side, as the form shows them where the schema says, as "medal = Gold".
    const fields = field.schema.properties
      ? visibleFields(field.schema, root, group)
      : Object.keys(group).map(key => ({ key, schema: {} }));
    return fields
      .map(each => words(group[each.key], each, root))
      .filter(Boolean)
      .join(" ");
  }
  if (typeof value === "boolean") return value ? "yes" : "no";
  if (typeof value !== "string" && typeof value !== "number") return "";
  const text = String(value);
  switch (fieldKind(field)) {
    // A password in a group or a list says nothing; one on its own reads as set or not set (valueText).
    case "password":
      return "";
    case "delimiter":
      // Some delimiters, such as a tab, cannot be seen as they are: those read by their names.
      return delimiterPresets[delimiterMode(field.schema)].find(preset => preset.value === text)?.label ?? text;
    default:
      return text;
  }
}

/** A value as JSON writes it, in a short line: "not set" for no value. */
function writtenText(value: unknown): string {
  return value === undefined ? "not set" : shortened(JSON.stringify(value));
}

function isEmpty(value: unknown): boolean {
  return value === undefined || value === null || value === "";
}

/** A text cut short to fit a short line. */
function shortened(text: string): string {
  return text.length > 60 ? `${text.slice(0, 59)}…` : text;
}
