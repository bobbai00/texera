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
import { SquareTerminalIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { EmptyState } from "@/components/feedback/empty-state";
import { ErrorAlert } from "@/components/feedback/error-alert";
import { FloatingPanel } from "@/components/floating/floating-panel";
import { useFloatingPanel } from "@/components/floating/use-floating-panel";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  activeStates,
  earlierWords,
  type ExecutionClient,
  type ExecutionSnapshot,
  type OperatorResult,
  type ResultPage,
} from "@/lib/execution/client";
import { formatRows, formatTime } from "@/lib/format";
import { keptResultPage } from "../api";
import type { RecordedExecution } from "../recorded";

/** A choice of the result to show: the operator's whose result it is. */
export interface ResultChoice {
  operatorId: string;
}

export interface ExecutionPanelProps {
  /** The connection the results are asked through. */
  client: ExecutionClient | undefined;
  /**
   * The execution shown. Among its results may be ones an earlier execution kept, which still hold for the workflow
   * as it is: each says which execution it is read from, and the panel says of it that it is an earlier one's.
   */
  snapshot: ExecutionSnapshot;
  /**
   * The last execution the user started, as it is recorded, when the snapshot is of that one, because no unit shows
   * an execution: the panel says so, and reads its results from where it keeps them.
   */
  recorded?: RecordedExecution;
  /** The name of each operator on the canvas, by its id. */
  operatorNames: Record<string, string>;
  /** The operator selected on the canvas, whose result is shown while none is chosen. */
  operatorId?: string;
  /**
   * The result to show, as the user chose it last, in the panel or elsewhere, as on the canvas. Each choice is a new
   * one, though it names the operator chosen before, and brings the panel back on the result.
   */
  chosen?: ResultChoice;
  /** The user chose, in the panel, the result of an operator to show. */
  onChoose: (operatorId: string) => void;
}

const pageSize = 20;

/**
 * What an execution has to show: each operator's result, what the operators printed, and why it failed. It floats
 * over the canvas, docked to its bottom edge, and an execution that starts shows it again if it was minimized, as a
 * result chosen does, on the result.
 */
export function ExecutionPanel({
  client,
  snapshot,
  recorded,
  operatorNames,
  operatorId,
  chosen,
  onChoose,
}: ExecutionPanelProps) {
  const { state, results, errors, console: printed } = snapshot;
  const panel = useFloatingPanel({ id: "workflow-execution", dock: "bottom", size: { width: 720, height: 300 } });
  const active = activeStates.has(state);
  const { setMinimized } = panel;
  useEffect(() => {
    if (active) setMinimized(false);
  }, [active, setMinimized]);
  const failed = errors.length > 0;
  // An execution that fails opens on why, and one that does not on its result.
  const [tab, setTab] = useState(failed ? "errors" : "result");
  const [wasFailed, setWasFailed] = useState(failed);
  if (failed !== wasFailed) {
    setWasFailed(failed);
    setTab(failed ? "errors" : "result");
  }
  // Each result chosen is shown, on its tab, and the panel comes back for it if it was minimized. A panel drawn anew,
  // as when a version shown in place of the workflow is closed, takes the choice it finds as one answered already.
  const [answered, setAnswered] = useState(chosen);
  if (chosen !== answered) {
    setAnswered(chosen);
    setTab("result");
    setMinimized(false);
  }
  const withResult = Object.keys(results);
  // The operator whose result was chosen, or the one selected on the canvas, or else the first with a result.
  const shown = [chosen?.operatorId, operatorId].find(id => id !== undefined && id in results) ?? withResult.at(0);
  // The execution the result shown is read from, where that is not the one shown: an earlier one, which keeps it.
  const earlier = shown === undefined ? undefined : results[shown].earlier;
  const kept = earlier?.executionId ?? recorded?.id;
  // A result an execution keeps is read from the result service, and one of an execution on a unit from the unit.
  const readPage: PageReader | undefined =
    kept !== undefined
      ? (id, pageIndex) => keptResultPage(kept, id, pageIndex, pageSize)
      : client && ((id, pageIndex) => client.page(id, pageIndex, pageSize));
  const lines = Object.entries(printed).flatMap(([id, messages]) => messages.map(message => ({ id, ...message })));
  const name = (id: string) => operatorNames[id] ?? id;

  if (state === "Uninitialized" && withResult.length === 0 && errors.length === 0) return null;

  return (
    <FloatingPanel
      panel={panel}
      title="Execution"
      icon={SquareTerminalIcon}
      status={<span role="status">{state}</span>}>
      <Tabs
        value={tab}
        onValueChange={setTab}
        className="h-full gap-0">
        <div className="flex items-center gap-3 border-b px-3 py-1.5">
          <TabsList>
            <TabsTrigger value="result">Result</TabsTrigger>
            <TabsTrigger value="console">Console{lines.length > 0 && ` (${lines.length})`}</TabsTrigger>
            <TabsTrigger value="errors">Errors{errors.length > 0 && ` (${errors.length})`}</TabsTrigger>
          </TabsList>
          {earlier ? (
            // The result shown is not this execution's: an earlier one kept it, and it still holds.
            <p className="min-w-0 truncate text-xs text-muted-foreground">{earlierWords({ earlier })}</p>
          ) : (
            recorded && (
              // Which execution this is, since no unit shows it.
              <p className="min-w-0 truncate text-xs text-muted-foreground">
                Your last execution · ended {formatTime(recorded.endedAt)}
              </p>
            )
          )}
          {shown && (
            <Select
              value={shown}
              onValueChange={onChoose}>
              <SelectTrigger
                aria-label="Result of"
                className="ml-auto max-w-64">
                <SelectValue />
              </SelectTrigger>
              <SelectContent
                position="popper"
                align="end">
                {withResult.map(id => (
                  <SelectItem
                    key={id}
                    value={id}>
                    {name(id)}
                    {results[id].earlier && <span className="text-muted-foreground"> · earlier</span>}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
        </div>
        <TabsContent
          value="result"
          className="min-h-0 overflow-auto">
          {shown && readPage ? (
            <OperatorResultView
              // Another operator's result, a newer one of the same operator, or the same operator's as an execution
              // keeps it in place of the unit's, starts on its first page.
              key={`${kept ?? "unit"}/${shown}/${results[shown].revision}`}
              readPage={readPage}
              // The pages an execution keeps are tried again as any call to a service is, and a unit's are not.
              retried={kept !== undefined}
              executionId={kept ?? snapshot.executionId}
              operatorId={shown}
              result={results[shown]}
            />
          ) : (
            // Nothing is said of a recorded execution's results while they are being read.
            recorded?.kept !== "reading" && <EmptyState title={noResult(state, recorded)} />
          )}
        </TabsContent>
        <TabsContent
          value="console"
          className="min-h-0 overflow-auto p-3">
          {lines.length === 0 ? (
            <EmptyState title="Nothing was printed" />
          ) : (
            <ol
              aria-label="Console"
              className="space-y-1 font-mono text-sm">
              {lines.map((line, index) => (
                <li key={index}>
                  <span className="text-muted-foreground">{name(line.id)}:</span> {line.title || line.message}
                </li>
              ))}
            </ol>
          )}
        </TabsContent>
        <TabsContent
          value="errors"
          className="min-h-0 space-y-2 overflow-auto p-3">
          {errors.length === 0 ? (
            <EmptyState title="No errors" />
          ) : (
            errors.map((error, index) => (
              <ErrorAlert
                key={index}
                error={error.operatorId ? `${name(error.operatorId)}: ${error.message}` : error.message}
              />
            ))
          )}
        </TabsContent>
      </Tabs>
    </FloatingPanel>
  );
}

/**
 * Why there is no result to show. A recorded execution keeps a result for a time, and until a later execution keeps
 * one of the same operator: after that it keeps none.
 */
function noResult(state: ExecutionSnapshot["state"], recorded: RecordedExecution | undefined): string {
  if (recorded) return recorded.kept === "unreadable" ? "Its results could not be read" : "None of its results is kept";
  return state === "Completed" ? "No operator kept a result" : "No result yet";
}

/** Reads one page of an operator's result, pages counting from 1. */
type PageReader = (operatorId: string, pageIndex: number) => Promise<ResultPage>;

/** One operator's result: a visualization as the page it is, or a table, a page of rows at a time. */
function OperatorResultView({
  readPage,
  retried,
  executionId,
  operatorId,
  result,
}: {
  readPage: PageReader;
  /** Whether a page that could not be read is asked for again, by the app's rule for its calls. */
  retried: boolean;
  /** The execution whose result it is: the recorded one, or the one its unit names, while it names one. */
  executionId: number | undefined;
  operatorId: string;
  result: OperatorResult;
}) {
  const [pageIndex, setPageIndex] = useState(1);
  const totalRows = result.kind === "table" ? result.totalRows : 0;
  const pageCount = Math.max(1, Math.ceil(totalRows / pageSize));
  const { data: page, error } = useQuery({
    // A page is of one execution's result: each execution counts the revisions of its results from 1 again. None is
    // read while the unit names no execution, as a socket that opens is told the results before the execution they
    // are of.
    queryKey: ["executionResult", executionId, operatorId, result.revision, pageIndex],
    queryFn: () => readPage(operatorId, pageIndex),
    enabled: result.kind === "table" && executionId !== undefined,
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
      <div className="sticky bottom-0 flex items-center justify-end gap-2 border-t bg-background px-3 py-1.5 text-sm text-muted-foreground">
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
