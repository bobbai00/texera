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

// A batch of changes to a workflow as it is checked (edit.ts): each step reads what the steps before it left here, and
// leaves what it did.

import type { WrittenOperation } from "@/lib/contract/gen/types.gen";
import type { OperationNode, WorkflowContent } from "@/lib/workflow/model";
import type { OperatorSchema } from "@/lib/workflow/operator-schema";
import type { LookedUp } from "./edit-catalog";

export interface Batch {
  /** The workflow before it. */
  readonly before: WorkflowContent;
  /** The workflow as the batch leaves it so far: a copy, which the steps change. */
  readonly next: WorkflowContent;
  readonly written: readonly WrittenOperation[];
  readonly deleting: ReadonlySet<string>;
  readonly schemas: ReadonlyMap<string, OperatorSchema>;
  readonly lookedUp: LookedUp;
  /** The operations it writes, as they are in `next`, by the ids it names them by. */
  readonly operations: Map<string, OperationNode>;
  /** The nodes it puts on the workflow, by their ids. */
  readonly added: Set<string>;
  /** What is wrong with it, each by what in the batch it is of. */
  readonly mistakes: string[];
}

/** Says what is wrong with an operation a batch writes, or with something it deletes, by the id it has there. */
export function mistaken({ mistakes }: Batch, id: string, why: string): void {
  mistakes.push(`${id} ${why}`);
}
