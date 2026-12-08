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

// The tool with which the agent changes the workflow: `edit_workflow`, which takes a batch. A batch writes operators,
// new ones and changes to ones that are there, and deletes operators, all in one call. It is checked as a whole
// before anything changes, so a batch with a mistake changes nothing; it is made as one change, which the people who
// have the workflow open see at once and which is saved as one version; and what it wrote is then executed once.

import { z } from "zod";
import { tool } from "ai";
import { WorkflowState } from "../workflow-state";
import { autoLayoutWorkflow, placeOperators } from "../util/auto-layout";
import { WorkflowUtilService } from "../util/workflow-utils";
import type { ExternalResource } from "../../api/v1/gen";
import type { DerivedFrom, OperatorLink, OperatorPredicate } from "../../types/workflow";
import { TOOL_NAME_GET_OPERATOR_SCHEMA, TOOL_NAME_LIST_OPERATOR_TYPES } from "./operator-tools";
import { createErrorResult, formatDerivedFromNote, wordsForModel, type RichToolResult } from "./tools-utility";
import type { ExecutionOutcome } from "./workflow-execution-tools";
import {
  type WorkflowSystemMetadata,
  formatValidationErrors,
  formatCompactSchemaForError,
} from "../util/workflow-system-metadata";

export const TOOL_NAME_EDIT_WORKFLOW = "edit_workflow";

/** What a change to the workflow was saved as: the workflow, and the number of the version it has since. */
export interface SavedWorkflow {
  id: number;
  version: number;
}

export interface ToolContext {
  metadataStore: WorkflowSystemMetadata;
  /**
   * Whether the operators a batch adds are put on the canvas by themselves, the others staying where they are, as on
   * a workflow that people have open and arranged. Otherwise the whole workflow is laid out anew whenever a batch
   * adds an operator or changes what one reads from.
   */
  placeOnlyNew?: boolean;
  /**
   * Executes the workflow for the operators a batch wrote: those, and the ones that read from them. When it is set,
   * a batch that writes operators is followed by that one execution, and answers with what it gave.
   */
  executeWritten?: (operatorIds: string[], options: { abortSignal?: AbortSignal }) => Promise<ExecutionOutcome>;
  /**
   * Makes a change where the workflow is kept besides the agent's own copy of it, such as its room, where the
   * people who have it open see it at once. It is asked before what the batch wrote is executed, with the operators
   * the batch wrote, and it throws when the change is refused there, having undone it in the copy.
   *
   * @returns what the change was saved as, where the workflow is saved as it is changed
   */
  commitChange?: (operatorIds: string[]) => Promise<SavedWorkflow | undefined>;
  /**
   * The external resource `rid`, as the person the agent works for may read it: what the places an operator was
   * derived from name. It throws, in words, when there is none they may read. Without it the tool takes no
   * `derivedFrom`.
   */
  externalResource?: (rid: number) => Promise<ExternalResource>;
  /**
   * Asks the person whether a checked batch may be made, where they approve what the agent changes: what is asked,
   * and a line for each operator the batch adds, changes or deletes. Without it every checked batch is made.
   *
   * @returns whether to make it
   */
  approve?: (question: string, details: string[]) => Promise<boolean>;
}

/** A place an operator was derived from, as the model names it. */
interface DerivedFromArgument {
  resource: number;
  path: string;
  symbol?: string;
}

/** An operator of a batch, as the model writes it. */
interface WrittenOperator {
  operatorId: string;
  operatorType?: string;
  properties?: Record<string, any>;
  inputs?: Record<string, string[]>;
  summary?: string;
  derivedFrom?: DerivedFromArgument[];
}

interface EditArguments {
  operators?: WrittenOperator[];
  delete?: string[];
}

/** An operator of a batch once it is checked: what the batch does to it, ready to be done. */
interface Planned {
  /** The operator as the workflow has it, for one that is there. */
  existing?: OperatorPredicate;
  /** The operator as it is added, for one that is not. */
  added?: OperatorPredicate;
  /** The links into it, in place of those it has, where the batch gives its inputs. */
  links?: Omit<OperatorLink, "linkID">[];
  /** The places it is recorded as derived from, in place of those it has, where the batch gives them. */
  derivedFrom?: DerivedFrom[];
}

const derivedFromArgument = z.object({
  resource: z.number().int().describe("The rid of the external resource."),
  path: z.string().trim().min(1).describe("The file's path from the resource's root, such as `src/analysis.py`."),
  symbol: z.string().optional().describe("The function or class in that file whose work the operator does."),
});

const writtenOperator = z.object({
  operatorId: z
    .string()
    .describe(
      "The operator's id. One the workflow does not have yet adds an operator: `op` and a number that is not taken, " +
        "such as op1. One the workflow has changes that operator."
    ),
  operatorType: z
    .string()
    .optional()
    .describe(
      `The operator's type, as ${TOOL_NAME_LIST_OPERATOR_TYPES} names it, such as CSVFileScan. Needed for a new ` +
        "operator. An operator that is there keeps its type."
    ),
  properties: z
    .record(z.any())
    .optional()
    .describe(
      `The operator's properties, as ${TOOL_NAME_GET_OPERATOR_SCHEMA} describes them. For an operator that is ` +
        "there, only the ones to change: the others stay as they are."
    ),
  inputs: z
    .record(z.array(z.string()))
    .optional()
    .describe(
      "The operators it reads from, by input port, counted from 0: " +
        '{"0": ["op1"]} reads op1, and {"0": ["op1"], "1": ["op2"]} reads one on each of two ports. An operator of ' +
        "this batch may be named, wherever it is in the list. For an operator that is there, it takes the place of " +
        "every input the operator has. An operator that loads a file has none."
    ),
  summary: z
    .string()
    .optional()
    .describe("What the operator does, in at most five words: its name on the canvas. Give one for a new operator."),
});

const count = (many: number, one: string) => `${many} ${one}${many === 1 ? "" : "s"}`;

/**
 * What is written on an operator for the places it was derived from: each with the name and the revision of its
 * external resource, as the person the agent works for may read it.
 *
 * @param resources the resources read so far, each asked for once however many operators of a batch name it
 * @returns the places as they are written, or why they cannot be, in words
 */
async function derivedFromOf(
  places: DerivedFromArgument[],
  externalResource: (rid: number) => Promise<ExternalResource>,
  resources: Map<number, ExternalResource>
): Promise<{ derivedFrom: DerivedFrom[] } | { refused: string }> {
  for (const rid of new Set(places.map(place => place.resource))) {
    if (resources.has(rid)) continue;
    try {
      resources.set(rid, await externalResource(rid));
    } catch (error: any) {
      return {
        refused:
          `derivedFrom names the resource ${rid}, which could not be read as an external resource: ` +
          `${error?.message || String(error)} Each resource is the rid of an external resource, as adding it gave back.`,
      };
    }
  }
  return {
    derivedFrom: places.map(({ resource, path, symbol }) => {
      const { name, revision } = resources.get(resource)!;
      const named = symbol?.trim();
      return { rid: resource, name, revision, path, ...(named && { symbol: named }) };
    }),
  };
}

export function createEditWorkflowTool(workflowState: WorkflowState, context: ToolContext) {
  const { metadataStore } = context;
  const workflowUtil = new WorkflowUtilService(metadataStore, workflowState);

  /** Why the properties of a batch's operator cannot be those of an operator of its type, if they cannot. */
  const propertyMistake = (operatorType: string, properties: Record<string, any>): string | undefined => {
    const validation = metadataStore.validateOperatorProperties(operatorType, properties);
    if (validation.isValid) return undefined;
    const schema = metadataStore.getCompactSchema(operatorType);
    return (
      `invalid properties for "${operatorType}": ${formatValidationErrors(validation)}.` +
      (schema ? ` Expected: ${formatCompactSchemaForError(schema)}.` : "")
    );
  };

  /**
   * Checks a batch against the workflow as it is, and changes nothing.
   *
   * @returns what the batch does to each operator it writes, in the batch's order, or its mistakes, each by its
   *          operator: every one of them, so that the model fixes them in one more call
   */
  const check = async (
    written: WrittenOperator[],
    deleting: ReadonlySet<string>
  ): Promise<{ planned: Map<string, Planned> } | { mistakes: string[] }> => {
    const mistakes: string[] = [];
    const mistaken = (operatorId: string, why: string) => mistakes.push(`- ${operatorId}: ${why}`);
    const planned = new Map<string, Planned>();

    for (const operatorId of deleting) {
      if (!workflowState.getOperator(operatorId)) mistaken(operatorId, "cannot be deleted: there is no such operator.");
    }

    for (const each of written) {
      const { operatorId } = each;
      if (planned.has(operatorId)) {
        mistaken(operatorId, "is written twice in this batch. Write each operator once.");
        continue;
      }
      const existing = workflowState.getOperator(operatorId);
      planned.set(operatorId, { existing });
      if (deleting.has(operatorId)) {
        mistaken(operatorId, "is both written and deleted in this batch. Give a replacement an id of its own.");
      } else if (existing) {
        if (each.operatorType !== undefined && each.operatorType !== existing.operatorType) {
          mistaken(
            operatorId,
            `is a ${existing.operatorType}, and an operator keeps its type. Delete it and write a new operator instead.`
          );
        } else if (each.properties) {
          const mistake = propertyMistake(existing.operatorType, {
            ...existing.operatorProperties,
            ...each.properties,
          });
          if (mistake) mistaken(operatorId, mistake);
        }
      } else if (!/^op\d+$/.test(operatorId)) {
        mistaken(operatorId, 'is not in the workflow, and a new operator\'s id is "op" and a number, such as op3.');
      } else if (each.operatorType === undefined) {
        mistaken(operatorId, "is not in the workflow, and a new operator needs an operatorType.");
      } else if (!metadataStore.getSchema(each.operatorType)) {
        mistaken(
          operatorId,
          `unknown operator type "${each.operatorType}". ${TOOL_NAME_LIST_OPERATOR_TYPES} names the types that exist.`
        );
      } else {
        // A new operator has its type's defaults, and over them the properties the batch gives: checked as it
        // will be, so that one written without a property its type requires is a mistake of the batch.
        const operator = workflowUtil.getNewOperatorPredicate(each.operatorType, each.summary);
        const operatorProperties = { ...operator.operatorProperties, ...each.properties };
        const mistake = propertyMistake(each.operatorType, operatorProperties);
        if (mistake) mistaken(operatorId, mistake);
        planned.get(operatorId)!.added = { ...operator, operatorID: operatorId, operatorProperties };
      }
    }

    // What an operator reads from is checked against the workflow as the batch leaves it: an operator the batch
    // adds can be read from, and one it deletes cannot.
    const after = (operatorId: string): OperatorPredicate | undefined => {
      const inBatch = planned.get(operatorId);
      if (inBatch) return inBatch.added ?? inBatch.existing;
      return deleting.has(operatorId) ? undefined : workflowState.getOperator(operatorId);
    };
    for (const { operatorId, inputs } of written) {
      const operator = after(operatorId);
      if (!inputs || !operator || deleting.has(operatorId)) continue;
      const links: Omit<OperatorLink, "linkID">[] = [];
      for (const [port, sources] of Object.entries(inputs)) {
        if (!/^\d+$/.test(port)) {
          mistaken(operatorId, `"${port}" is not an input port. Input ports are numbered from 0.`);
          continue;
        }
        const target = operator.inputPorts[parseInt(port, 10)];
        if (!target) {
          mistaken(
            operatorId,
            `has no input port ${port}: a ${operator.operatorType} has ${count(operator.inputPorts.length, "input port")}.`
          );
          continue;
        }
        for (const sourceId of sources) {
          const source = after(sourceId);
          if (sourceId === operatorId) mistaken(operatorId, "cannot read from itself.");
          else if (!source) {
            mistaken(
              operatorId,
              deleting.has(sourceId)
                ? `reads from ${sourceId}, which this batch deletes.`
                : `reads from ${sourceId}, which is neither in the workflow nor in this batch.`
            );
          } else {
            links.push({
              source: { operatorID: sourceId, portID: source.outputPorts[0]?.portID ?? "output-0" },
              target: { operatorID: operatorId, portID: target.portID },
            });
          }
        }
      }
      planned.get(operatorId)!.links = links;
    }

    // Looked up before anything changes: a place that cannot be recorded leaves the workflow as it was.
    const resources = new Map<number, ExternalResource>();
    for (const { operatorId, derivedFrom } of written) {
      const into = planned.get(operatorId)!;
      // A new operator derived from nothing has no places to record; one that is there has its places cleared.
      if (!context.externalResource || !derivedFrom || (into.added && derivedFrom.length === 0)) continue;
      const lineage = await derivedFromOf(derivedFrom, context.externalResource, resources);
      if ("refused" in lineage) mistaken(operatorId, lineage.refused);
      else into.derivedFrom = lineage.derivedFrom;
    }

    return mistakes.length > 0 ? { mistakes } : { planned };
  };

  /** The operators a batch adds, each after the ones of them it reads from, otherwise in the batch's order. */
  const inputsFirst = (planned: Map<string, Planned>): string[] => {
    const ordered: string[] = [];
    const visiting = new Set<string>();
    const place = (operatorId: string): void => {
      const each = planned.get(operatorId);
      if (!each?.added || ordered.includes(operatorId) || visiting.has(operatorId)) return;
      visiting.add(operatorId);
      for (const link of each.links ?? []) place(link.source.operatorID);
      visiting.delete(operatorId);
      ordered.push(operatorId);
    };
    for (const operatorId of planned.keys()) place(operatorId);
    return ordered;
  };

  /** An operator as a person knows it: the name it has on the canvas, with its type where that says more. */
  const called = (operator: OperatorPredicate): string => {
    const type: string | undefined = metadataStore.getAdditionalMetadata(operator.operatorType)?.userFriendlyName;
    const name = operator.customDisplayName?.trim();
    return name && type && name !== type ? `${name} (${type})` : name || type || operator.operatorType;
  };

  /**
   * What a checked batch is, for the person who is asked whether it may be made.
   *
   * @returns the question, and a line for each operator the batch adds, changes or deletes
   */
  const asked = (
    written: WrittenOperator[],
    planned: Map<string, Planned>,
    deleting: ReadonlySet<string>
  ): [string, string[]] => {
    const added = written.filter(each => planned.get(each.operatorId)!.added);
    const lines = [
      ...written.map(({ operatorId, summary }) => {
        const { existing, added: isNew } = planned.get(operatorId)!;
        if (isNew) return `Add ${called(isNew)}`;
        return `Change ${called({ ...existing!, ...(summary && { customDisplayName: summary }) })}`;
      }),
      ...[...deleting].map(operatorId => `Delete ${called(workflowState.getOperator(operatorId)!)}`),
    ];
    const question =
      added.length === lines.length
        ? `Add ${count(added.length, "operator")} to the workflow?`
        : `Make ${count(lines.length, "change")} to the workflow?`;
    return [question, lines];
  };

  /**
   * Makes a checked batch in the agent's copy of the workflow.
   *
   * @returns what was done, a line for each operator, as the model reads it
   */
  const make = (written: WrittenOperator[], planned: Map<string, Planned>, deleting: ReadonlySet<string>): string[] => {
    const lines: string[] = [];

    for (const operatorId of deleting) {
      // What read from an operator that is deleted reads from nothing in its place, unless the batch says what.
      const bereft = workflowState
        .getAllLinks()
        .filter(link => link.source.operatorID === operatorId)
        .map(link => link.target.operatorID)
        .filter(target => !deleting.has(target) && !planned.get(target)?.links);
      workflowState.deleteOperator(operatorId);
      lines.push(
        `- ${operatorId}: deleted` +
          (bereft.length > 0 ? `. ${[...new Set(bereft)].join(", ")} read from it, and now lack that input` : "")
      );
    }

    const added = inputsFirst(planned);
    for (const operatorId of added) {
      const { added: operator, derivedFrom } = planned.get(operatorId)!;
      workflowState.addOperator(derivedFrom ? { ...operator!, derivedFrom } : operator!);
    }

    for (const { operatorId, properties, summary } of written) {
      const { existing, added: isNew, links, derivedFrom } = planned.get(operatorId)!;
      if (existing) {
        if (properties) workflowState.updateOperatorProperties(operatorId, properties);
        if (summary) workflowState.updateOperatorDisplayName(operatorId, summary);
        if (derivedFrom) workflowState.updateOperatorDerivedFrom(operatorId, derivedFrom);
      }
      if (links) {
        for (const link of workflowState.getLinksConnectedToOperator(operatorId)) {
          if (link.target.operatorID === operatorId) workflowState.deleteLink(link.linkID);
        }
        for (const link of links) workflowState.addLink({ linkID: workflowState.generateLinkId(), ...link });
      }
      const operator = workflowState.getOperator(operatorId)!;
      const reads = links && [...new Set(links.map(link => link.source.operatorID))];
      lines.push(
        `- ${operatorId} (${operator.operatorType}): ` +
          (isNew
            ? `added, ${count(operator.inputPorts.length, "input port")}, ${count(operator.outputPorts.length, "output port")}`
            : "changed") +
          (reads ? `, reads ${reads.join(", ") || "from nothing"}` : "") +
          (derivedFrom ? `\n  ${formatDerivedFromNote(derivedFrom)}` : "")
      );
    }

    // On a workflow people have open, only the new operators are placed: theirs stay where they put them. Elsewhere
    // the workflow is laid out anew when the batch changed its shape.
    if (context.placeOnlyNew) placeOperators(workflowState, added);
    else if (added.length > 0 || written.some(each => planned.get(each.operatorId)!.links)) {
      autoLayoutWorkflow(workflowState);
    }

    return lines;
  };

  const operator = context.externalResource
    ? writtenOperator.extend({
        derivedFrom: z
          .array(derivedFromArgument)
          .optional()
          .describe(
            "The places of an external resource's code, such as a repository's, whose work the operator does: each " +
              "by the resource's rid, the file's path in it, and the function or class. Leave it out for an " +
              "operator derived from no such code. Given for an operator that is there, it takes the place of the " +
              "places it has, and an empty list clears them."
          ),
      })
    : writtenOperator;

  return tool({
    description:
      "Change the workflow, with one batch: operators to write, new ones and changes to ones that are there, and " +
      "operators to delete. Write everything that belongs together in one call, such as a whole pipeline from the " +
      "file it loads to its chart. The batch is checked as a whole and made as one change. A batch with a mistake " +
      `changes nothing, and the answer names each mistake by its operator. Call ${TOOL_NAME_GET_OPERATOR_SCHEMA} ` +
      "first for the properties of the types you write.\n\n" +
      "Examples:\n" +
      "1. Build a pipeline:\n" +
      '   { "operators": [\n' +
      '     { "operatorId": "op1", "operatorType": "CSVFileScan", "summary": "Load fruit sales", ' +
      '"properties": { "fileName": "/dataset/…/sales.csv" } },\n' +
      '     { "operatorId": "op2", "operatorType": "Filter", "summary": "Keep 2024", "inputs": { "0": ["op1"] }, ' +
      '"properties": { "predicates": [...] } } ] }\n' +
      "2. Change one operator and delete another:\n" +
      '   { "operators": [{ "operatorId": "op2", "properties": { "predicates": [...] } }], "delete": ["op5"] }' +
      (context.executeWritten
        ? "\n\nThe operators the batch wrote, and the ones that read from them, are then executed, once. The answer " +
          "ends with what that execution gave: each operator's rows and columns and the records of the last ones, " +
          "or the error."
        : ""),
    inputSchema: z.object({
      operators: z
        .array(operator)
        .optional()
        .describe("The operators to write: new ones, and changes to ones that are there."),
      delete: z
        .array(z.string())
        .optional()
        .describe("The ids of the operators to delete, with the links to and from them."),
    }),
    toModelOutput: wordsForModel,
    execute: async (args: EditArguments, options?: { abortSignal?: AbortSignal }): Promise<RichToolResult | string> => {
      const written = args.operators ?? [];
      const deleting = new Set(args.delete ?? []);
      if (written.length === 0 && deleting.size === 0) {
        return createErrorResult("The batch is empty: give operators to write, operators to delete, or both.");
      }

      const checked = await check(written, deleting);
      if ("mistakes" in checked) {
        return createErrorResult(
          `Nothing was changed: the batch has ${count(checked.mistakes.length, "mistake")}.\n` +
            `${checked.mistakes.join("\n")}\nFix ${checked.mistakes.length === 1 ? "it" : "them"} and send the whole batch again.`
        );
      }

      if (context.approve && !(await context.approve(...asked(written, checked.planned, deleting)))) {
        return createErrorResult(
          "Nothing was changed: the person declined this batch. Ask them what they would like instead."
        );
      }

      const before = workflowState.getWorkflowContent();
      let lines: string[];
      try {
        lines = make(written, checked.planned, deleting);
      } catch (error: any) {
        workflowState.setWorkflowContent(before);
        return createErrorResult(`Nothing was changed: ${error?.message || String(error)}`);
      }

      const writtenIds = written.map(each => each.operatorId);
      let saved: SavedWorkflow | undefined;
      try {
        saved = await context.commitChange?.(writtenIds);
      } catch (error: any) {
        // The change was refused where the workflow is kept, and undone in the agent's copy.
        return createErrorResult(`The workflow was not changed: ${error?.message || String(error)}`);
      }

      const made = `Changed the workflow:\n${lines.join("\n")}`;
      // The change stands whatever its execution gives: a failed or stopped execution follows the change's own
      // words and never takes their place. It is part of this call so that its result stays in the conversation,
      // where the agent reports numbers from.
      let outcome: ExecutionOutcome | undefined;
      if (context.executeWritten && writtenIds.length > 0) {
        try {
          outcome = await context.executeWritten(writtenIds, { abortSignal: options?.abortSignal });
        } catch (error: any) {
          outcome = { text: createErrorResult(`Execution did not finish: ${error?.message || String(error)}`) };
        }
      }

      const text = outcome ? `${made}\n\n${outcome.text}` : made;
      if (!saved && outcome?.executionId === undefined) return text;
      return {
        text,
        ...(saved && { workflow: saved }),
        ...(outcome?.executionId !== undefined && { execution: { id: outcome.executionId } }),
      };
    },
  });
}
