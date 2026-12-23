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

// Changing a workflow with a batch (WorkflowEdit in api/catalog/kinds/workflow.tsp), checked against the workflow as a
// whole before anything changes: the operations it writes, new ones and ones that are there, with what each reads, and
// what it deletes. Checking it makes the workflow as the batch leaves it, in a copy, which its room then takes as one
// change. A batch that is wrong changes nothing and is refused with every mistake it has, so that an agent mends it in
// one more call. One that leaves an operation without something it needs is taken, as a person's change is: what the
// operation lacks is its problem, which the answer tells. The batch is checked in steps (edit-operations.ts,
// edit-reads.ts), each on the copy as the steps before it left it. What it names in the catalog was looked up before
// (edit-catalog.ts), so nothing is waited for in between.

import type { WorkflowEdit } from "@/lib/contract/gen/types.gen";
import { placeNodes } from "@/lib/resource-graph/places";
import type { WorkflowContent } from "@/lib/workflow/model";
import type { OperatorSchema } from "@/lib/workflow/operator-schema";
import { newlyBroken } from "@/lib/workflow/rules";
import type { Batch } from "./edit-batch";
import type { LookedUp } from "./edit-catalog";
import { checkDeleted, deleteNodes, takeOperations, writeSettings } from "./edit-operations";
import { takeOffUnread, writeReads } from "./edit-reads";
import { Refusal } from "./http";

/** A batch that has no mistake. */
export interface PlannedEdit {
  /** The workflow as the batch leaves it, with what it puts there in its place. */
  content: WorkflowContent;
  /** The id on the workflow of each operation it writes, by the id it names it by. */
  written: ReadonlyMap<string, string>;
  /** The operations it does not write that lost something they read, as it deleted that, by their ids. */
  bereft: string[];
  /** The resources it takes off the workflow, as nothing reads them any more, by their ids. */
  takenOff: ReadonlySet<string>;
}

/**
 * Checks a batch against a workflow, and changes nothing of it.
 *
 * @throws Refusal naming every mistake of the batch, where it has any
 */
export function planEdit(
  before: WorkflowContent,
  { operations: written = [], delete: deleting = [] }: WorkflowEdit,
  schemas: ReadonlyMap<string, OperatorSchema>,
  lookedUp: LookedUp
): PlannedEdit {
  const batch: Batch = {
    before,
    next: structuredClone(before),
    written,
    deleting: new Set(deleting),
    schemas,
    lookedUp,
    operations: new Map(),
    added: new Set(),
    mistakes: [],
  };
  checkDeleted(batch);
  takeOperations(batch);
  writeSettings(batch);
  const bereft = deleteNodes(batch);
  writeReads(batch);
  const takenOff = takeOffUnread(batch);
  const { next, operations, added, mistakes } = batch;
  // Whatever else the room would refuse the change for: a port that reads more than it takes, or a cycle.
  mistakes.push(...newlyBroken(before, next).map(rule => rule.words));
  if (mistakes.length > 0) throw new Refusal(400, refusalOf(mistakes));
  const ids = new Map([...operations].map(([id, operation]) => [id, operation.id]));
  const alsoWritten = new Set(ids.values());
  return {
    content: placeNodes(next, added),
    written: ids,
    bereft: bereft.filter(id => !alsoWritten.has(id)),
    takenOff,
  };
}

/** Why a batch with mistakes is refused, as whoever sent it reads it. */
function refusalOf(mistakes: string[]): string {
  const [many, them] = mistakes.length === 1 ? ["1 mistake", "it"] : [`${mistakes.length} mistakes`, "them"];
  const lines = mistakes.map(mistake => `- ${mistake}`).join("\n");
  return `Nothing was changed: the batch has ${many}.\n${lines}\nFix ${them} and send the whole batch again.`;
}
