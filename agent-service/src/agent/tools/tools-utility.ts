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

import type { IndexedTuple, OperatorExecutionSummary, Tuple, WebOutputMode } from "../../types/execution";
import type { Read, WorkflowContent } from "../../types/workflow";

// The single definition of "this operator failed": some fatal error carries
// message text. Fatal errors can arrive with empty message text, which do
// not count, matching the previous `error` field's truthiness semantics.
export function getOperatorErrorText(opInfo: OperatorExecutionSummary): string {
  return opInfo.errorMessages
    .map(e => e.message)
    .filter(Boolean)
    .join("; ");
}

// tupleColumns and tupleToRecord are mirrored by the frontend in
// workspace/service/agent/agent.service.ts; keep both copies in sync.

// The column names of a tuple, in schema order.
export function tupleColumns(tuple: Tuple): string[] {
  return tuple.schema.attributes.map(a => a.attributeName);
}

// Project a tuple's positional fields back into a column->value record.
export function tupleToRecord(tuple: Tuple): Record<string, unknown> {
  const record: Record<string, unknown> = {};
  tuple.schema.attributes.forEach((a, i) => {
    record[a.attributeName] = tuple.fields[i];
  });
  return record;
}

// A chart that could not be drawn is a short page that says why, under a title such as "Bar chart is not available."
// (render_error in the operators' Python).
const chartNotDrawn = /<h1>[^<]*not available[^<]*<\/h1>/i;
const notDrawnPageLength = 2000;

/** What the model is given of a chart's page: the words of one that says why it could not be drawn, else nothing. */
function visualizationPayload(content: unknown): string {
  if (typeof content === "string" && content.length <= notDrawnPageLength && chartNotDrawn.test(content)) {
    const words = content
      .replace(/<[^>]*>/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    return `<chart not drawn: ${words}>`;
  }
  return "<skipped: visualization content>";
}

// Keep visualization payloads in stored results for frontend rendering, but do not
// send their potentially large HTML/JSON bodies to the LLM in a tool result. A chart
// that could not be drawn is the exception: what it says is what the model must fix.
export function redactVisualizationPayloads(
  sampleTuples: ReadonlyArray<IndexedTuple>,
  resultMode: WebOutputMode
): ReadonlyArray<IndexedTuple> {
  if (resultMode.type !== "SetSnapshotMode") return sampleTuples;

  return sampleTuples.map(([rowIndex, tuple]) => {
    const fields = tuple.schema.attributes.map((attribute, index) =>
      attribute.attributeName === "html-content" || attribute.attributeName === "json-content"
        ? visualizationPayload(tuple.fields[index])
        : tuple.fields[index]
    );
    return [rowIndex, { schema: tuple.schema, fields }] as const;
  });
}

// Sampled tuples arrive paired with their original row indices.
export function formatSampleTuplesAsTsv(sampleTuples: ReadonlyArray<IndexedTuple>): string {
  if (!sampleTuples || sampleTuples.length === 0) return "";

  const headers = tupleColumns(sampleTuples[0][1]);
  if (headers.length === 0) return "";

  const headerLine = "\t" + headers.join("\t");
  const formattedRows: string[] = [];
  let prevIndex = -1;

  for (const [rowIndex, tuple] of sampleTuples) {
    if (prevIndex >= 0 && rowIndex > prevIndex + 1) {
      const dots = headers.map(() => "...").join("\t");
      formattedRows.push(`...\t${dots}`);
    }
    prevIndex = rowIndex;

    const record = tupleToRecord(tuple);
    const cells = headers.map(h => {
      const val = record[h];
      if (val === null) return "NaN";
      if (val === undefined) return "";
      if (typeof val === "number" || typeof val === "boolean") return String(val);
      if (typeof val === "string") {
        if (val === "NULL") return "NaN";
        return val.replace(/\t/g, "\\t").replace(/\n/g, "\\n");
      }
      return JSON.stringify(val);
    });
    formattedRows.push(`${rowIndex}\t${cells.join("\t")}`);
  }

  return [headerLine, ...formattedRows].join("\n");
}

// Warnings are the console messages the engine tags with a "WARNING: " title
// prefix; derive them rather than carrying a separate field on the summary.
export function getOperatorWarnings(opInfo: OperatorExecutionSummary): string[] {
  return (opInfo.consoleMessages ?? []).filter(m => m.title.startsWith("WARNING: ")).map(m => m.title);
}

/**
 * The sampled records of an operator's result as the agent reads them: TSV, with visualization payloads redacted.
 * With a `charLimit`, the TSV keeps its head and tail within that many characters. Empty for a result without
 * records.
 */
export function formatOperatorRecords(opInfo: OperatorExecutionSummary, charLimit?: number): string {
  const resultSummary = opInfo.resultSummary;
  if (!resultSummary) return "";
  const tsv = formatSampleTuplesAsTsv(
    redactVisualizationPayloads(resultSummary.sampleTuples, resultSummary.resultMode)
  );
  return charLimit === undefined ? tsv : truncateTsv(tsv, charLimit);
}

/**
 * An operator's kept result as the agent reads it again (get_operator_result): the shape of its output table, its
 * warnings, then its sampled records.
 */
export function formatOperatorOutput(opInfo: OperatorExecutionSummary, charLimit?: number): string {
  const resultSummary = opInfo.resultSummary;
  if (!resultSummary) {
    return "(no result data)";
  }

  const columns = resultSummary.sampleTuples.length > 0 ? tupleColumns(resultSummary.sampleTuples[0][1]).length : 0;
  // Output shape only: an execution's answer gives the shape of every operator it was for, so an upstream
  // operator's output shape (this operator's input) is in a tool result already, and get_workflow lists every
  // input schema.
  const shapeLine = `Output table shape: (${resultSummary.totalTuplesCount}, ${columns})`;

  return [shapeLine, ...getOperatorWarnings(opInfo), formatOperatorRecords(opInfo, charLimit)]
    .filter(Boolean)
    .join("\n");
}

/** How many of a table's columns a line names: a wide table's others are counted. */
const mostColumnsNamed = 24;

/**
 * An operator's result in one line, as an execution's answer lists each operator it was for: how many rows and
 * columns its output table has, and the columns' names, then its warnings.
 */
export function formatOperatorShape(operatorId: string, opInfo: OperatorExecutionSummary): string {
  const resultSummary = opInfo.resultSummary;
  const plural = (many: number, one: string) => `${many} ${one}${many === 1 ? "" : "s"}`;
  const warnings = getOperatorWarnings(opInfo).map(warning => `  ${warning}`);
  if (!resultSummary) {
    // An operation whose result is not kept is only counted: its records are not at hand.
    const counted =
      opInfo.outputTuples === undefined ? "no output table" : `${plural(opInfo.outputTuples, "row")}, not kept`;
    return [`- ${operatorId}: ${counted}`, ...warnings].join("\n");
  }
  const columns = resultSummary.sampleTuples.length > 0 ? tupleColumns(resultSummary.sampleTuples[0][1]) : [];
  const named =
    columns.length > mostColumnsNamed
      ? [...columns.slice(0, mostColumnsNamed), `and ${columns.length - mostColumnsNamed} more`]
      : columns;
  return [
    `- ${operatorId}: ${plural(resultSummary.totalTuplesCount, "row")}` +
      (columns.length > 0 ? `, ${plural(columns.length, "column")} (${named.join(", ")})` : ""),
    ...warnings,
  ].join("\n");
}

// Keep a TSV within `charLimit` characters by dropping rows from its middle: the
// header line plus as many leading and trailing rows as fit in half the budget each.
function truncateTsv(tsv: string, charLimit: number): string {
  if (tsv.length <= charLimit) {
    return tsv;
  }

  const allLines = tsv.split("\n");
  const headerLine = allLines[0];
  const dataRows = allLines.slice(1);

  const reservedSize = headerLine.length + 1;

  const halfLimit = Math.floor((charLimit - reservedSize) / 2);

  let frontSize = 0;
  const frontRows: string[] = [];
  for (const row of dataRows) {
    const rowLen = row.length + 1;
    if (frontSize + rowLen > halfLimit && frontRows.length > 0) break;
    frontRows.push(row);
    frontSize += rowLen;
  }

  let backSize = 0;
  const backRows: string[] = [];
  for (let i = dataRows.length - 1; i >= frontRows.length; i--) {
    const rowLen = dataRows[i].length + 1;
    if (backSize + rowLen > halfLimit && backRows.length > 0) break;
    backRows.unshift(dataRows[i]);
    backSize += rowLen;
  }

  const keptRows = [...frontRows, ...backRows];
  return [headerLine, ...keptRows].join("\n");
}

export function createErrorResult(error: string): string {
  return `[ERROR] ${error}`;
}

/** Whether a tool's result says that the call failed: its words, whatever it carries beside them, start so. */
export function isErrorResult(output: unknown): boolean {
  return (typeof output === "string" || isRichToolResult(output)) && toolResultText(output).startsWith("[ERROR]");
}

/**
 * A tool's result that a chat shows as more than text, such as the datasets a search found, drawn as cards: `text` is
 * what the model reads, and the rest is what the app draws from.
 */
export interface RichToolResult {
  text: string;
  [key: string]: unknown;
}

export function isRichToolResult(output: unknown): output is RichToolResult {
  return typeof output === "object" && output !== null && typeof (output as RichToolResult).text === "string";
}

/** What the model reads of a tool's result. */
export function toolResultText(output: unknown): string {
  if (typeof output === "string") return output;
  if (isRichToolResult(output)) return output.text;
  return output === undefined ? "" : JSON.stringify(output);
}

/**
 * How a tool whose result is more than text gives it to the model: its words alone (a tool's `toModelOutput`). What
 * the app draws from, such as the cards' data, is in the result the chat is told, and is not the model's to read.
 */
export function wordsForModel({ output }: { output: unknown }): { type: "text"; value: string } {
  return { type: "text", value: toolResultText(output) };
}

/**
 * What a read reads, as the agent reads it and writes it back: a result by its id; a version of a kept result by its
 * id, with which result and version it is; a version by its rid and vno, with the file read of it; or a file of an
 * external resource's code, by the resource's rid, with its name and the revision the file is read at.
 */
export function formatRead(content: WorkflowContent, read: Read): string {
  const file = read.file === undefined ? "" : `, file ${read.file}`;
  const kept = content.resultVersions.find(each => each.id === read.resource);
  if (kept) return `${kept.id} (version ${kept.vno} of kept result ${kept.rid})`;
  const version = content.versions.find(each => each.id === read.resource);
  if (version) return `rid ${version.rid} vno ${version.vno}${file}`;
  const external = content.externalResources.find(each => each.id === read.resource);
  if (external) {
    return (
      `rid ${external.rid} (${external.name}, revision ${external.revision})${file}` +
      (read.symbol ? `, symbol ${read.symbol}` : "")
    );
  }
  return read.resource;
}
