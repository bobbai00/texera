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

// A result as a card shows it, whatever it is read from: a visualization as the page it is, or a table, a page of rows
// at a time.

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { ErrorAlert } from "@/components/feedback/error-alert";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { OperatorResult, ResultPage } from "@/lib/execution/client";
import { formatRows } from "@/lib/format";

/** How many rows a page of a table holds. */
export const pageSize = 20;

/** Reads one page of a result, pages counting from 1. */
export type PageReader = (pageIndex: number) => Promise<ResultPage>;

/** One result: a visualization as the page it is, or a table, a page of rows at a time. */
export function ResultPages({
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
