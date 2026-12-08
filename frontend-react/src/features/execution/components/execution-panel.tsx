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

import { SquareTerminalIcon } from "lucide-react";
import { useState } from "react";
import { EmptyState } from "@/components/feedback/empty-state";
import { ErrorAlert } from "@/components/feedback/error-alert";
import { FloatingPanel } from "@/components/floating/floating-panel";
import { useFloatingPanel } from "@/components/floating/use-floating-panel";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { ExecutionSnapshot } from "@/lib/execution/client";
import { formatTime } from "@/lib/format";
import type { RecordedExecution } from "../recorded";

export interface ExecutionPanelProps {
  /** The execution shown. */
  snapshot: ExecutionSnapshot;
  /**
   * The last execution the user started, as it is recorded, when the snapshot is of that one, because no unit shows
   * an execution: the panel says so.
   */
  recorded?: RecordedExecution;
  /** The name of each operator on the canvas, by its id. */
  operatorNames: Record<string, string>;
}

/**
 * What an execution says of itself as a whole: how it stands, what its operators printed, and why it failed. What
 * each operator kept is not here: it is shown where the operator is, on the canvas. The panel floats over the canvas,
 * docked to its bottom edge, and is minimized, to a button that says how the execution stands, until the user shows
 * it. An execution that fails shows it, on why, however the user left it, until they minimize it or the execution is
 * no longer the one shown: then it is as they left it again.
 */
export function ExecutionPanel({ snapshot, recorded, operatorNames }: ExecutionPanelProps) {
  const { state, errors, console: printed } = snapshot;
  const panel = useFloatingPanel({
    id: "workflow-execution-output",
    dock: "bottom",
    size: { width: 640, height: 260 },
    startsMinimized: true,
  });
  const failed = errors.length > 0;
  // An execution that fails opens on why, and one that does not on what was printed.
  const [tab, setTab] = useState(failed ? "errors" : "console");
  // Whether a failure is showing the panel, which the user did not ask to see.
  const [raised, setRaised] = useState(failed);
  const [wasFailed, setWasFailed] = useState(failed);
  if (failed !== wasFailed) {
    setWasFailed(failed);
    setTab(failed ? "errors" : "console");
    setRaised(failed);
  }
  const lines = Object.entries(printed).flatMap(([id, messages]) => messages.map(message => ({ id, ...message })));
  const name = (id: string) => operatorNames[id] ?? id;

  if (state === "Uninitialized" && lines.length === 0 && !failed) return null;

  return (
    <FloatingPanel
      panel={{
        ...panel,
        minimized: panel.minimized && !raised,
        // Minimizing or showing it is the user's word from then on: a failure no longer holds it open.
        setMinimized: minimized => {
          setRaised(false);
          panel.setMinimized(minimized);
        },
      }}
      title="Execution"
      icon={SquareTerminalIcon}
      status={<span role="status">{state}</span>}>
      <Tabs
        value={tab}
        onValueChange={setTab}
        className="h-full gap-0">
        <div className="flex items-center gap-3 border-b px-3 py-1.5">
          <TabsList>
            <TabsTrigger value="console">Console{lines.length > 0 && ` (${lines.length})`}</TabsTrigger>
            <TabsTrigger value="errors">Errors{errors.length > 0 && ` (${errors.length})`}</TabsTrigger>
          </TabsList>
          {recorded && <p className="min-w-0 truncate text-xs text-muted-foreground">{recordedWords(recorded)}</p>}
        </div>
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
 * What the panel says of the user's last execution, which no unit shows: that it is that one, when it ended, and why
 * the canvas shows no result of it, where it shows none: it keeps a result for a time, and until a later execution
 * keeps one of the same operator, and the service that keeps them may not answer. Nothing is said of its results while
 * they are being read.
 */
function recordedWords({ endedAt, kept, results }: RecordedExecution): string {
  const which = `Your last execution · ended ${formatTime(endedAt)}`;
  if (kept === "unreadable") return `${which} · its results could not be read`;
  return kept === "read" && Object.keys(results).length === 0 ? `${which} · none of its results is kept` : which;
}
