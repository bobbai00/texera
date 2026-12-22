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

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { ErrorAlert } from "@/components/feedback/error-alert";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import {
  earlierWords,
  type ExecutionClient,
  type ExecutionSnapshot,
  type OperatorResult,
  type ResultPage,
  resultOf,
} from "@/lib/execution/client";
import { formatRows, formatTime } from "@/lib/format";
import { keptResultPage } from "../api";
import type { RecordedExecution } from "../recorded";

export interface ResultViewProps {
  /** The connection the results are asked through. */
  client: ExecutionClient | undefined;
  /**
   * The execution shown. Among its results may be ones an earlier execution kept, which still hold for the workflow
   * as it is: each says which execution it is read from, and the view says of it that it is an earlier one's.
   */
  snapshot: ExecutionSnapshot;
  /**
   * The last execution the user started, as it is recorded, when the snapshot is of that one, because no unit shows
   * an execution: the view says so, and reads its results from where it keeps them.
   */
  recorded?: RecordedExecution;
  /** The operator whose result it is. */
  operatorId: string;
  /** Which of the operator's outputs, by its index. */
  port: number;
}

const pageSize = 20;

/**
 * What the execution shown kept of one operator's output, for whatever shows it where the operator is, as the card a
 * result's chip opens on the canvas: a visualization as the page it is, or a table, a page of rows at a time. Above
 * it, it says which execution the result is of, where that is not one under way on a unit: an earlier one, which
 * kept it, or the user's last. It fills the room it is given, and is nothing while the execution has no result of
 * the operator.
 */
export function ResultView({ client, snapshot, recorded, operatorId, port }: ResultViewProps) {
  const result = resultOf(snapshot.results, operatorId, port);
  if (!result) return null;
  // The execution the result is read from, where that is not the one shown: an earlier one, which keeps it.
  const { earlier } = result;
  const kept = earlier?.executionId ?? recorded?.id;
  const executionId = kept ?? snapshot.executionId;
  // A result an execution keeps is read from the result service, and one of an execution on a unit from the unit.
  const readPage: PageReader | undefined =
    kept !== undefined
      ? pageIndex => keptResultPage(kept, operatorId, port, pageIndex, pageSize)
      : client && (pageIndex => client.page(operatorId, port, pageIndex, pageSize));
  const of = earlier
    ? earlierWords({ earlier })
    : recorded && `Your last execution · ended ${formatTime(recorded.endedAt)}`;
  return (
    <div className="flex size-full flex-col">
      {of && <p className="truncate border-b px-3 py-1 text-xs text-muted-foreground">{of}</p>}
      <div className="min-h-0 flex-1 overflow-auto">
        {readPage && (
          <ResultPages
            // A newer result of the operator, or the same one as an execution keeps it in place of the unit's, starts
            // on its first page.
            key={`${kept ?? "unit"}/${result.revision}`}
            readPage={readPage}
            // The pages an execution keeps are tried again as any call to a service is, and a unit's are not.
            retried={kept !== undefined}
            // A page is of one execution's result: each execution counts the revisions of its results from 1 again.
            // None is read while the unit names no execution, as a socket that opens is told the results before the
            // execution they are of.
            pagesKey={
              executionId === undefined
                ? undefined
                : ["executionResult", executionId, operatorId, port, result.revision]
            }
            result={result}
          />
        )}
      </div>
    </div>
  );
}

/** Reads one page of a result, pages counting from 1. */
type PageReader = (pageIndex: number) => Promise<ResultPage>;

/** One result: a visualization as the page it is, or a table, a page of rows at a time. */
function ResultPages({
  readPage,
  retried,
  pagesKey,
  result,
}: {
  readPage: PageReader;
  /** Whether a page that could not be read is asked for again, by the app's rule for its calls. */
  retried: boolean;
  /** What the pages are of, as the cache keeps them, each by its index after it: none is read without it. */
  pagesKey: readonly unknown[] | undefined;
  result: OperatorResult;
}) {
  const [pageIndex, setPageIndex] = useState(1);
  const totalRows = result.kind === "table" ? result.totalRows : 0;
  const pageCount = Math.max(1, Math.ceil(totalRows / pageSize));
  const { data: page, error } = useQuery({
    queryKey: [...(pagesKey ?? []), pageIndex],
    queryFn: () => readPage(pageIndex),
    enabled: result.kind === "table" && pagesKey !== undefined,
    // The page on screen stays until the next one is there.
    placeholderData: keepPreviousData,
    staleTime: Infinity,
    ...(retried ? {} : { retry: false }),
  });

  if (result.kind === "visualization") {
    return (
      // What an operator made is shown apart from the app: it may run its own scripts, and nothing of the app's.
      <iframe
        title="Visualization"
        sandbox="allow-scripts"
        srcDoc={result.html}
        className="size-full"
      />
    );
  }
  if (error) return <ErrorAlert error={error} />;
  if (!page) return null;
  return (
    <>
      <Table>
        <TableHeader>
          <TableRow>
            {page.columns.map(column => (
              <TableHead key={column.attributeName}>
                {column.attributeName} <span className="font-normal text-muted-foreground">{column.attributeType}</span>
              </TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {page.rows.map((row, index) => (
            <TableRow key={index}>
              {page.columns.map(column => (
                <TableCell key={column.attributeName}>{cellText(row[column.attributeName])}</TableCell>
              ))}
            </TableRow>
          ))}
        </TableBody>
      </Table>
      <div className="sticky bottom-0 flex items-center justify-end gap-2 border-t bg-popover px-3 py-1.5 text-sm text-muted-foreground">
        <span>
          {formatRows(totalRows)} · page {pageIndex} of {pageCount}
        </span>
        <Button
          variant="outline"
          size="sm"
          disabled={pageIndex <= 1}
          onClick={() => setPageIndex(pageIndex - 1)}>
          Previous
        </Button>
        <Button
          variant="outline"
          size="sm"
          disabled={pageIndex >= pageCount}
          onClick={() => setPageIndex(pageIndex + 1)}>
          Next
        </Button>
      </div>
    </>
  );
}

/** A cell as text: text as it is, and a number, a boolean or anything else as JSON writes it. */
function cellText(value: unknown): string {
  if (value === null || value === undefined) return "";
  return typeof value === "string" ? value : JSON.stringify(value);
}
