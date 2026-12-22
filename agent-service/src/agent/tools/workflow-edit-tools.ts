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

// The tool with which the agent changes the workflow: `edit_workflow`, which takes a batch. A batch writes operations,
// new ones and changes to ones that are there, with what each reads, and deletes operations, versions and external
// resources, all in one call. It is checked as a whole before anything changes (workflow-edit-batch.ts), so a batch
// with a mistake changes nothing; it is made as one change, which the people who have the workflow open see at once
// and which is saved as one version; and what it wrote is then executed once.

import { z } from "zod";
import { tool } from "ai";
import type { WorkflowState } from "../workflow-state";
import { autoLayoutWorkflow, placeNodes } from "../util/auto-layout";
import type { ExternalResource, Version } from "../../api/v1/gen";
import { ChangeRefused } from "../../api/room-api";
import { TOOL_NAME_GET_OPERATOR_SCHEMA, TOOL_NAME_LIST_OPERATOR_TYPES } from "./operator-tools";
import { createErrorResult, wordsForModel, type RichToolResult } from "./tools-utility";
import type { ExecutionOutcome } from "./workflow-execution-tools";
import type { Approved } from "../approvals";
import type { WorkflowSystemMetadata } from "../util/workflow-system-metadata";
import { planBatch, type EditArguments } from "./workflow-edit-batch";

export const TOOL_NAME_EDIT_WORKFLOW = "edit_workflow";

/** What a change to the workflow was saved as: the workflow, and the number of the version it has since. */
export interface SavedWorkflow {
  id: number;
  version: number;
}

export interface ToolContext {
  metadataStore: WorkflowSystemMetadata;
  /**
   * Whether the nodes a batch adds are put on the canvas by themselves, the others staying where they are, as on a
   * workflow that people have open and arranged. Otherwise the whole workflow is laid out anew whenever a batch
   * changes what reads what.
   */
  placeOnlyNew?: boolean;
  /**
   * Executes the workflow after a batch, for the operations it wrote, approved by whoever approved the batch. When it
   * is set, a batch that writes operations is followed by that one execution, and answers with what it gave.
   */
  executeWritten?: (
    operationIds: string[],
    options: { abortSignal?: AbortSignal; approverUid?: number }
  ) => Promise<ExecutionOutcome>;
  /**
   * Makes a change where the workflow is kept besides the agent's own copy of it, such as its room, where the people
   * who have it open see it at once. It is asked before what the batch wrote is executed, with the operations the
   * batch wrote, and it throws when the change is refused there, having undone it in the copy: a ChangeRefused when
   * the change would break a rule of the workflow's graph.
   *
   * @returns what the change was saved as, where the workflow is saved as it is changed
   */
  commitChange?: (operationIds: string[]) => Promise<SavedWorkflow | undefined>;
  /**
   * Version `vno` of the dataset or the model `rid`, as the person the agent works for may read it: a batch reads only
   * a version they may read. It throws, in words, when there is none they may read.
   */
  version: (rid: number, vno: number) => Promise<Version>;
  /**
   * The external resource `rid`, as the person the agent works for may read it: what an operation's code is read
   * from. It throws, in words, when there is none they may read. Without it no code is read into an operation.
   */
  externalResource?: (rid: number) => Promise<ExternalResource>;
  /**
   * Asks the person whether a checked batch may be made, where they approve what the agent changes: what is asked,
   * and a line for each operation the batch adds, changes or deletes. Without it every checked batch is made. Whoever
   * approves a batch approves the execution that follows it, which is part of the same call.
   *
   * @returns who approved it, or nothing where it is declined
   */
  approve?: (question: string, details: string[]) => Promise<Approved | undefined>;
}

const writtenRead = z.object({
  result: z
    .string()
    .optional()
    .describe(
      "For a data port: the result to read, by its id, or by the id of the operation that makes it, of the workflow " +
        "or of this batch, for its first result; or a version of a kept result the workflow has, by its id."
    ),
  outputPort: z
    .string()
    .optional()
    .describe("With an operation's id as result: its output port whose result is read, such as output-1."),
  rid: z
    .number()
    .int()
    .optional()
    .describe(
      "For a setting or a parameter: the rid of the dataset or the model whose version is read. For code: the rid " +
        "of the external resource."
    ),
  vno: z
    .number()
    .int()
    .optional()
    .describe("For a setting or a parameter: the version's number, its vno, as the version lists give it."),
  file: z
    .string()
    .optional()
    .describe(
      "For setting:fileName: the file of the version, as describe_resource lists that version's files. For code: " +
        "the file of the external resource's code, such as src/fit.py."
    ),
  symbol: z.string().optional().describe("For code: the function or class in that file whose work the operation does."),
});

const readsWords = (code: boolean) =>
  "What the operation reads, by port. A port given here reads these in place of what it read, and an empty list " +
  "reads nothing there; a port left out keeps its reads. A data port, `input-0`, `input-1` and so on, reads " +
  'results: {"input-0": [{"result": "new1"}]}, and versions of kept results the workflow has, by the ids ' +
  "`get_workflow` lists them by. `setting:fileName` reads the file of a dataset's or a model's " +
  'version that the operation loads: {"setting:fileName": [{"rid": 12, "vno": 3, "file": "sales.csv"}]}. ' +
  '`setting:datasetVersionPath` reads a whole version: [{"rid": 12, "vno": 3}]. `parameter:<name>` reads a version ' +
  'into a UDF\'s parameter that takes one: [{"rid": 7, "vno": 1}]; a batch that gives a UDF such a parameter reads ' +
  "a version into it. A port reads each thing once." +
  (code
    ? ' `code` reads the files of an external resource\'s code whose work the operation does: [{"rid": 40, "file": ' +
      '"src/fit.py", "symbol": "fit"}].'
    : "");

const writtenOperation = (code: boolean) =>
  z.object({
    id: z
      .string()
      .describe(
        "The operation's id. An operation the workflow has is written by its id, without operatorType. A new " +
          "operation is named in this batch by a name that nothing on the workflow has, such as new1: other " +
          "operations of the batch read it by that name, and the answer gives the id it then has on the workflow."
      ),
    operatorType: z
      .string()
      .optional()
      .describe(
        `Its operator type, as ${TOOL_NAME_LIST_OPERATOR_TYPES} names it, such as CSVFileScan: an entry with one ` +
          "adds a new operation. Leave it out to change an operation the workflow has, which keeps its type."
      ),
    name: z
      .string()
      .optional()
      .describe(
        "What the operation does, in at most five words: its name on the canvas. Give one for a new operation."
      ),
    settings: z
      .record(z.unknown())
      .optional()
      .describe(
        `Its settings, as ${TOOL_NAME_GET_OPERATOR_SCHEMA} describes them. For an operation that is there, only the ` +
          "ones to change: the others stay as they are. Never a path: a version, or a file of one, is read into a " +
          "port of the operation instead."
      ),
    reads: z.record(z.array(writtenRead)).optional().describe(readsWords(code)),
  });

export function createEditWorkflowTool(workflowState: WorkflowState, context: ToolContext) {
  const { metadataStore } = context;
  const code = context.externalResource !== undefined;

  return tool({
    description:
      "Change the workflow, with one batch: operations to write, new ones and changes to ones that are there, each " +
      "with what it reads, and what to delete. Write everything that belongs together in one call, such as a whole " +
      "pipeline from the file it loads to its chart. The batch is checked as a whole and made as one change. A " +
      "batch with a mistake changes nothing, and the answer names each mistake. Call " +
      `${TOOL_NAME_GET_OPERATOR_SCHEMA} first for the settings of the types you write.\n\n` +
      "A version of a dataset or of a model is named by its rid and its vno, which the resource tools give, and is " +
      "read into a port of the operation. Never write a path into a setting or a parameter.\n\n" +
      "Examples:\n" +
      "1. Build a pipeline:\n" +
      '   { "operations": [\n' +
      '     { "id": "new1", "operatorType": "CSVFileScan", "name": "Load fruit sales", ' +
      '"reads": { "setting:fileName": [{ "rid": 12, "vno": 3, "file": "sales.csv" }] } },\n' +
      '     { "id": "new2", "operatorType": "Filter", "name": "Keep 2024", ' +
      '"reads": { "input-0": [{ "result": "new1" }] }, "settings": { "predicates": [...] } } ] }\n' +
      "2. Change one operation and delete another:\n" +
      '   { "operations": [{ "id": "Filter-operator-…", "settings": { "predicates": [...] } }], ' +
      '"delete": ["Aggregate-operator-…"] }\n\n' +
      "An operation's results go with it, and so do the reads of them. A version or an external resource that an " +
      "operation read before the batch, and that nothing reads after it, is taken off the workflow." +
      (context.executeWritten
        ? "\n\nThe workflow is then executed once, up to the first result of the batch's last operation, one that no " +
          "other operation of the batch reads from, directly or through others. The answer ends with what that " +
          "execution gave: the rows of each operation it executed, and the columns and records of that result, or " +
          "the error."
        : ""),
    inputSchema: z.object({
      operations: z
        .array(writtenOperation(code))
        .optional()
        .describe("The operations to write: new ones, and changes to ones that are there."),
      delete: z
        .array(z.string())
        .optional()
        .describe(
          "The ids of what to delete: operations, with their results and the reads of them, and versions and " +
            "external resources, with the reads of them."
        ),
    }),
    toModelOutput: wordsForModel,
    execute: async (args: EditArguments, options?: { abortSignal?: AbortSignal }): Promise<RichToolResult | string> => {
      if ((args.operations ?? []).length === 0 && (args.delete ?? []).length === 0) {
        return createErrorResult("The batch is empty: give operations to write, things to delete, or both.");
      }

      const checked = await planBatch(workflowState.getWorkflowContent(), args, context);
      if ("mistakes" in checked) {
        const { mistakes } = checked;
        return createErrorResult(
          `Nothing was changed: the batch has ${mistakes.length} mistake${mistakes.length === 1 ? "" : "s"}.\n` +
            `${mistakes.join("\n")}\nFix ${mistakes.length === 1 ? "it" : "them"} and send the whole batch again.`
        );
      }
      const { planned } = checked;

      let approved: Approved | undefined = {};
      if (context.approve) {
        const { asked, adding } = planned;
        const question =
          adding === asked.length
            ? `Add ${adding} operation${adding === 1 ? "" : "s"} to the workflow?`
            : `Make ${asked.length} change${asked.length === 1 ? "" : "s"} to the workflow?`;
        approved = await context.approve(question, asked);
        if (!approved) {
          return createErrorResult(
            "Nothing was changed: the person declined this batch. Ask them what they would like instead."
          );
        }
      }

      // On a workflow people have open, only what the batch adds is placed: theirs stays where they put it. Elsewhere
      // the workflow is laid out anew when the batch changed what reads what.
      if (context.placeOnlyNew) placeNodes(planned.content, planned.added);
      else if (planned.reshaped) autoLayoutWorkflow(planned.content);
      workflowState.changeWorkflowContent(planned.content);

      let saved: SavedWorkflow | undefined;
      try {
        saved = await context.commitChange?.(planned.written);
      } catch (error) {
        // The change was refused where the workflow is kept, and undone in the agent's copy.
        if (error instanceof ChangeRefused) {
          return createErrorResult(
            `The workflow was not changed: the change breaks a rule of the workflow. ${error.message} Fix the ` +
              "batch, send it again, and tell the person if what they asked cannot be built that way."
          );
        }
        return createErrorResult(
          `The workflow was not changed: ${error instanceof Error ? error.message : String(error)}`
        );
      }

      const made = `Changed the workflow:\n${planned.lines.join("\n")}`;
      // The change stands whatever its execution gives: a failed or stopped execution follows the change's own words
      // and never takes their place. It is part of this call so that its result stays in the conversation, where the
      // agent reports numbers from.
      let outcome: ExecutionOutcome | undefined;
      if (context.executeWritten && planned.written.length > 0) {
        try {
          outcome = await context.executeWritten(planned.written, {
            abortSignal: options?.abortSignal,
            ...(approved.by !== undefined && { approverUid: approved.by }),
          });
        } catch (error) {
          const why = error instanceof Error ? error.message : String(error);
          outcome = { text: createErrorResult(`Execution did not finish: ${why}`) };
        }
      }

      return {
        text: outcome ? `${made}\n\n${outcome.text}` : made,
        operations: planned.written,
        ...(saved && { workflow: saved }),
        ...(outcome?.executionId !== undefined && { execution: { id: outcome.executionId } }),
      };
    },
  });
}
