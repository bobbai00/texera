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

// The operations of a batch (edit.ts): what it deletes, which operations it writes, new ones and ones that are there,
// and their names and settings. A step that finds a mistake says it and goes on, so that a batch's refusal names every
// mistake it has.

import type { WrittenOperation } from "@/lib/contract/gen/types.gen";
import { resultsMadeBy } from "@/lib/resource-graph/places";
import { placesOf, resourceKind } from "@/lib/workflow/model";
import { newOperation } from "@/lib/workflow/operator-schema";
import { udfParametersProperty } from "@/lib/workflow/resources";
import { type Batch, mistaken } from "./edit-batch";
import { holdsValue, readSettingsOf, wrongSettings } from "./settings";

/** What a batch deletes is an operation or a resource of the workflow; a result goes with the operation that makes it. */
export function checkDeleted(batch: Batch): void {
  const { next, deleting } = batch;
  for (const id of deleting) {
    if (next.operations.some(operation => operation.id === id)) continue;
    const kind = resourceKind(next, id);
    if (kind === undefined) mistaken(batch, id, "cannot be deleted: the workflow has nothing of this id.");
    if (kind === "result") {
      const maker = next.results.find(result => result.id === id)?.operation;
      mistaken(batch, id, `is a result, which goes with the operation that makes it: delete ${maker} to remove it.`);
    }
  }
}

/**
 * The operation that each entry of a batch writes: one the workflow has, which an entry without an operator type names
 * by its id, or a new one, which an entry with an operator type names by a name that nothing on the workflow has.
 */
export function takeOperations(batch: Batch): void {
  const { next, written, deleting, operations } = batch;
  const onWorkflow = new Set(Object.keys(placesOf(next)));
  const seen = new Set<string>();
  for (const each of written) {
    const { id, operatorType } = each;
    if (seen.has(id)) {
      mistaken(batch, id, "is written twice. Write each operation once.");
      continue;
    }
    seen.add(id);
    const there = next.operations.find(operation => operation.id === id);
    if (operatorType !== undefined) {
      if (!onWorkflow.has(id)) addOperation(batch, each, operatorType);
      else if (there) {
        mistaken(
          batch,
          id,
          "is an operation of the workflow, and an entry with an operatorType adds a new one. Leave out operatorType " +
            "to change it, or give the new one a name that nothing on the workflow has, such as new1."
        );
      } else
        mistaken(batch, id, "is on the workflow. Give a new operation a name that nothing there has, such as new1.");
    } else if (deleting.has(id)) {
      mistaken(batch, id, "is both written and deleted. Write what takes its place as a new operation.");
    } else if (there) operations.set(id, there);
    else if (onWorkflow.has(id)) mistaken(batch, id, "is a resource of the workflow, and a batch writes operations.");
    else mistaken(batch, id, "is no operation of the workflow, and a new one needs its operatorType.");
  }
}

/** Puts a new operation of a type on the workflow, with its results, under an id of its own (its place: placeNodes). */
function addOperation(batch: Batch, { id, name }: WrittenOperation, operatorType: string): void {
  const { next, schemas, operations, added } = batch;
  const schema = schemas.get(operatorType);
  if (!schema) {
    const why = `has the operator type ${operatorType}, which does not exist. list_operator_types names those that do.`;
    mistaken(batch, id, why);
    return;
  }
  const operation = newOperation(schema);
  // Without a name of its own it goes by its type's, as one that is added on the canvas does.
  if (name?.trim()) operation.name = name.trim();
  const results = resultsMadeBy(operation);
  next.operations.push(operation);
  next.results.push(...results);
  operations.set(id, operation);
  for (const node of [operation, ...results]) added.add(node.id);
}

/**
 * The names and the settings of a batch's operations. A new one has its type's defaults, and one that is there what it
 * has, with what the batch gives over them: a setting given as null is cleared.
 */
export function writeSettings(batch: Batch): void {
  const { written, schemas, operations } = batch;
  for (const { id, name, settings: given } of written) {
    const operation = operations.get(id);
    if (!operation) continue;
    if (name?.trim()) operation.name = name.trim();
    if (!given) continue;
    const schema = schemas.get(operation.operatorType);
    // A setting that a version is read into, given empty, holds nothing either.
    const readInto = schema ? readSettingsOf(schema) : [];
    const settings = Object.fromEntries(
      Object.entries({ ...operation.settings, ...withParameterValues(given) }).filter(
        ([key, value]) => value !== null && (holdsValue(value) || !readInto.includes(key))
      )
    );
    if (schema) for (const why of wrongSettings(schema, settings)) mistaken(batch, id, why);
    operation.settings = settings;
  }
}

/** Settings with a value for each parameter of a UDF: one given without any holds the empty text, as in the app. */
function withParameterValues(settings: Record<string, unknown>): Record<string, unknown> {
  const parameters: unknown = settings[udfParametersProperty];
  if (!Array.isArray(parameters)) return settings;
  const valued = parameters.map((parameter: unknown) =>
    typeof parameter === "object" && parameter !== null
      ? { ...parameter, value: (parameter as { value?: unknown }).value ?? "" }
      : parameter
  );
  return { ...settings, [udfParametersProperty]: valued };
}

/**
 * Takes what a batch deletes off the workflow, with what it makes and every read of it or into it.
 *
 * @returns the operations that stay and lost something they read, by their ids
 */
export function deleteNodes({ next, deleting }: Batch): string[] {
  const gone = new Set(deleting);
  for (const { id, operation } of next.results) {
    // A result goes with its operation, and only so: one that the batch deletes by itself is a mistake (checkDeleted).
    if (deleting.has(operation)) gone.add(id);
    else gone.delete(id);
  }
  const stays = (node: { id: string }) => !gone.has(node.id);
  const bereft = next.reads.filter(read => gone.has(read.resource) && !gone.has(read.operation));
  next.reads = next.reads.filter(read => !gone.has(read.resource) && !gone.has(read.operation));
  next.operations = next.operations.filter(stays);
  next.results = next.results.filter(stays);
  next.versions = next.versions.filter(stays);
  next.resultVersions = next.resultVersions.filter(stays);
  next.externalResources = next.externalResources.filter(stays);
  return [...new Set(bereft.map(read => read.operation))];
}
